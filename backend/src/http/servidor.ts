import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { ConfigApi } from '../config/index.js';
import type { Cifrador } from '../cripto/cifrado.js';
import type { BD } from '../db/tipos.js';
import type { Firmador } from '../firma/firmador.js';
import { registrarRutasAuth } from '../auth/rutas.js';
import { registrarRutasConsultas } from '../modulos/consultas/rutas.js';
import { registrarRutasCatalogo } from '../modulos/catalogo/rutas.js';
import { registrarRutasCuotas } from '../modulos/cuotas/rutas.js';
import { registrarRutasEmpresas } from '../modulos/empresas/rutas.js';
import { registrarRutasHerramientas } from '../modulos/herramientas/rutas.js';
import { registrarRutasImportaciones } from '../modulos/importaciones/rutas.js';
import { registrarRutasRegistro } from '../modulos/registro/rutas.js';
import { registrarRutasVerificacion } from '../modulos/verificacion/rutas.js';
import { registrarFrontend } from './frontend.js';
import { vigilarRechazos } from './eventos.js';
import { ErrorNegocio, mapearErrorPg, MENSAJE_DATOS_INVALIDOS, MENSAJE_INTERNO, REINTENTAR_POR_OMISION_S } from './errores.js';
import { construirOpenApi } from './openapi.js';
import { crearRevisionOrigen } from './origen.js';
import { obtenerRutas, PREFIJO_API, ruta } from './ruta.js';

export interface DepsServidor {
  config: ConfigApi;
  db: Kysely<BD>;
  redis: Redis;
  cifrador: Cifrador;
  firmador: Firmador;
  reloj?: () => Date;
  /** Destino del registro (por defecto la salida estándar; en pruebas se silencia salvo que se pase uno). */
  flujoLog?: Writable;
  /** Rutas adicionales que se registran antes de que arranque el servidor (las usan las pruebas). */
  registrarRutasExtra?: (app: FastifyInstance) => void;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: DepsServidor;
  }
}

const LIMITE_CUERPO = 100 * 1024;
/**
 * Tiempo máximo para recibir una petición completa. 60 s deja subir un adjunto de 5 MB con unos
 * 0.7 Mbps de subida (una conexión móvil lenta) y corta a quien manda el cuerpo gota a gota.
 */
const TIEMPO_PETICION_MS = 60_000;
/** Funciones del navegador que la aplicación no usa: se niegan en todas las respuestas. */
const PERMISSIONS_POLICY = 'geolocation=(), microphone=(), camera=(), payment=()';

const CAMPOS_REDACTADOS = ['contrasena', 'contrasenaActual', 'contrasenaNueva', 'codigoTotp', 'cookie', 'set-cookie', 'authorization', 'token', 'temporal'];

function rutasRedaccion(): string[] {
  const rutas: string[] = [];
  for (const campo of CAMPOS_REDACTADOS) {
    const acceso = campo.includes('-') ? `["${campo}"]` : `.${campo}`;
    rutas.push(campo.includes('-') ? `["${campo}"]` : campo, `*${acceso}`);
    rutas.push(`req.headers${acceso}`, `res.headers${acceso}`, `headers${acceso}`, `body${acceso}`, `req.body${acceso}`);
  }
  return rutas;
}

/**
 * Lo mismo que registra Fastify de cada petición, sin la consulta de las rutas de documentos: el nombre
 * de un archivo puede llevar datos personales.
 */
function peticionParaRegistro(req: FastifyRequest): Record<string, unknown> {
  return {
    method: req.method,
    url: /adjuntos/i.test(req.url) ? req.url.split('?')[0] : req.url,
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket.remotePort,
  };
}

// De un error de Postgres solo se registra lo que identifica la falla, nunca detail (lleva los valores
// de la fila, por ejemplo un RTN o un correo), where ni la consulta interna.
const CAMPOS_ERROR = ['code', 'constraint', 'routine', 'table', 'column', 'schema', 'severity', 'statusCode'] as const;

interface ErrorSerializado {
  [campo: string]: unknown;
  type: string;
  message: string;
  stack: string;
}

/** Serializador de err para el registro: tipo, mensaje, traza y los campos de CAMPOS_ERROR; también de su causa. */
export function serializarError(error: Error, profundidad = 0): ErrorSerializado {
  const salida: ErrorSerializado = {
    type: error.constructor.name,
    message: typeof error.message === 'string' ? error.message : String(error.message),
    stack: typeof error.stack === 'string' ? error.stack : '',
  };
  for (const campo of CAMPOS_ERROR) {
    const valor = Object.getOwnPropertyDescriptor(error, campo)?.value as unknown;
    if (valor !== undefined) Object.defineProperty(salida, campo, { value: valor, enumerable: true });
  }
  const causa = error.cause;
  if (causa !== undefined && profundidad < 3) {
    salida.cause = typeof causa === 'object' && causa !== null ? serializarError(causa as Error, profundidad + 1) : causa;
  }
  return salida;
}

function opcionesLog(deps: DepsServidor) {
  const silencioso = deps.flujoLog === undefined && deps.config.entorno === 'pruebas';
  return {
    level: silencioso ? 'silent' : 'info',
    redact: { paths: rutasRedaccion(), censor: '[redactado]' },
    serializers: { req: peticionParaRegistro, err: serializarError },
    ...(deps.flujoLog ? { stream: deps.flujoLog } : {}),
  };
}

// Códigos de fastify para entradas mal formadas o excedidas: nunca se exponen sus textos.
function respuestaDeErrorFastify(estado: number): { estado: number; mensaje: string } {
  if (estado === 413) return { estado, mensaje: 'La petición es demasiado grande.' };
  if (estado === 415) return { estado, mensaje: 'Tipo de contenido no admitido.' };
  return { estado, mensaje: MENSAJE_DATOS_INVALIDOS };
}

export async function crearServidor(deps: DepsServidor): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: LIMITE_CUERPO,
    requestTimeout: TIEMPO_PETICION_MS,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    // Lista de direcciones de proxy, nunca true (ver ConfigApi.confiarProxy).
    trustProxy: deps.config.confiarProxy,
    logger: opcionesLog(deps),
  });
  app.decorate('deps', deps);
  app.decorate('rutasDef', []);

  // Solo application/json: cualquier otro tipo de contenido es 415.
  app.removeContentTypeParser('text/plain');

  app.setErrorHandler((errorOriginal, req, reply) => {
    const error = mapearErrorPg(errorOriginal);
    if (error instanceof ErrorNegocio) {
      // Todo 429 dice cuándo reintentar.
      if (error.estado === 429) reply.header('retry-after', String(error.reintentarEnS ?? REINTENTAR_POR_OMISION_S));
      return reply.status(error.estado).send(error.codigo === undefined ? { error: error.message } : { error: error.message, codigo: error.codigo });
    }
    const estado = (error as { statusCode?: unknown }).statusCode;
    if (typeof estado === 'number' && estado >= 400 && estado < 500) {
      const r = respuestaDeErrorFastify(estado);
      return reply.status(r.estado).send({ error: r.mensaje });
    }
    // La traza solo va al registro, nunca a la respuesta.
    req.log.error({ err: error }, 'Error interno');
    return reply.status(500).send({ error: MENSAJE_INTERNO, idPeticion: req.id });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'No encontrado.' }));

  app.addHook('onSend', (req, reply, _carga, hecho) => {
    reply.header('x-request-id', req.id);
    reply.header('permissions-policy', PERMISSIONS_POLICY);
    // Ninguna respuesta de la API se guarda en caché (datos de empresas, sesión); las rutas que ya
    // fijan su propio Cache-Control (descargas, Excel) lo conservan.
    if (req.url.startsWith(`${PREFIJO_API}/`) && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    hecho();
  });

  await app.register(helmet, {
    contentSecurityPolicy: { useDefaults: false, directives: { 'default-src': ["'none'"], 'frame-ancestors': ["'none'"] } },
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
  });
  await app.register(cors, {
    origin: deps.config.origenesPermitidos,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH'],
    // El frontend puede leer cuánto esperar tras un 429.
    exposedHeaders: ['Retry-After'],
  });
  await app.register(cookie);
  app.addHook('onRequest', crearRevisionOrigen(deps.config.origenesPermitidos));
  vigilarRechazos(app);

  ruta(app, {
    metodo: 'GET',
    url: '/salud',
    capacidad: 'publica',
    respuesta: z.object({ ok: z.boolean() }),
    manejar: () => Promise.resolve({ ok: true }),
  });
  ruta(app, {
    metodo: 'GET',
    url: '/openapi.json',
    capacidad: 'publica',
    respuesta: z.looseObject({}),
    manejar: () => Promise.resolve(construirOpenApi(obtenerRutas(app))),
  });

  registrarRutasAuth(app);
  registrarRutasRegistro(app);
  registrarRutasImportaciones(app);
  registrarRutasCuotas(app);
  registrarRutasCatalogo(app);
  registrarRutasEmpresas(app);
  registrarRutasConsultas(app);
  registrarRutasHerramientas(app);
  registrarRutasVerificacion(app);
  deps.registrarRutasExtra?.(app);
  await registrarFrontend(app);
  return app;
}
