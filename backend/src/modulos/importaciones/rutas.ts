import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import { leerSesion, type Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { NOMBRE_COOKIE_SESION } from '../../http/cookie.js';
import { demasiadas, ErrorNegocio } from '../../http/errores.js';
import { MENSAJE_SESION_INCOMPLETA, MENSAJE_SIN_PERMISO, MENSAJE_SIN_SESION, ruta, type ApartadoRuta } from '../../http/ruta.js';
import { can } from '../../politicas/can.js';
import { bloquearRevision, comprobarRevisionVista, cuerpoRevisar } from '../revision.js';
import {
  agregarAdjunto,
  descargarAdjunto,
  dispositivoAdjunto,
  MAX_BYTES_ADJUNTO,
  MENSAJE_FORMATO,
  MENSAJE_TAMANO,
  MIMES_ADJUNTO,
  type Descarga,
} from './adjuntos.js';
import {
  consultaAdjunto,
  consultaImportaciones,
  cuerpoAnular,
  cuerpoResolver,
  cuerpoSolicitud,
  paramsAdjunto,
  paramsImportacion,
  respuestaAdjunto,
  respuestaImportacion,
  respuestaListaImportaciones,
  respuestaResolucion,
} from './esquemas.js';
import {
  anularImportacion,
  bloquearAnulacion,
  bloquearResolucion,
  cancelarImportacion,
  listarImportaciones,
  resolverImportacion,
  revisarImportacion,
  solicitarImportacion,
  type Lector,
} from './servicio.js';

const MAX_SUBIDAS_POR_EMPRESA = 4;
const MAX_SUBIDAS = 12;
const ESPERA_SUBIDA_S = 5;
const MENSAJE_MUCHAS_SUBIDAS = 'Hay demasiados documentos subiéndose a la vez. Intenta de nuevo en un momento.';

export function registrarRutasImportaciones(app: FastifyInstance): void {
  const { cifrador, firmador } = app.deps;
  const lector = (s: Sesion, log: Lector['log']): Lector => ({ cifrador, rol: s.rol, empresaId: s.empresaId, log });
  const actor = (s: Sesion): { usuarioId: string; empresaId: string | null } => ({ usuarioId: s.usuarioId, empresaId: s.empresaId });

  ruta(app, {
    metodo: 'GET',
    url: '/importaciones',
    capacidad: 'sesion',
    consulta: consultaImportaciones,
    respuesta: respuestaListaImportaciones,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      const apartado: ApartadoRuta | null = req.query.apartado ?? null;
      // La empresa ve solo las suyas, mande lo que mande en ?empresa: el filtro se fija a su
      // empresa y la seguridad por fila lo respalda. El personal necesita viewModule o
      // viewRequests con el apartado del filtro (un admin no pide otro apartado que el suyo).
      if (s.rol !== 'empresa' && !can({ rol: s.rol }, 'viewModule', apartado) && !can({ rol: s.rol }, 'viewRequests', apartado)) {
        throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
      }
      const filtro = s.rol === 'empresa' ? { ...req.query, empresa: s.empresaId ?? undefined } : req.query;
      return listarImportaciones(trx as Transaction<BD>, filtro, lector(s, req.log));
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones',
    capacidad: 'requestImport',
    apartado: (req) => (req.body as { apartado?: ApartadoRuta } | undefined)?.apartado ?? null,
    cuerpo: cuerpoSolicitud,
    respuesta: respuestaImportacion,
    manejar: async (req, trx, reply) => {
      const s = req.sesion as Sesion;
      const importacion = await solicitarImportacion(trx as Transaction<BD>, actor(s), s.rol, req.body, req.id, lector(s, req.log));
      reply.code(201);
      return importacion;
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/cancelar',
    capacidad: 'sesion',
    params: paramsImportacion,
    respuesta: respuestaImportacion,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return cancelarImportacion(trx as Transaction<BD>, actor(s), s.rol, req.params.id, req.id, lector(s, req.log));
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/revisar',
    // Los administradores tienen review; que la solicitud sea de su apartado lo decide la base (404 si no).
    capacidad: 'review',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsImportacion,
    cuerpo: cuerpoRevisar,
    respuesta: respuestaImportacion,
    bloquear: (req, trx) => bloquearRevision(trx, 'importacion', req.params.id, req.body.dictamen, req.body.motivo),
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return revisarImportacion(trx as Transaction<BD>, req.params.id, {
        dictamen: req.body.dictamen,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      }, lector(s, req.log));
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/resolver',
    // Solo el jefe tiene decide; el permiso no depende del apartado.
    capacidad: 'decide',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsImportacion,
    cuerpo: cuerpoResolver,
    respuesta: respuestaResolucion,
    bloquear: async (req, trx) => {
      await bloquearResolucion(trx, req.params.id, req.body.decision, req.body.motivo);
      await comprobarRevisionVista(trx, 'importacion', req.params.id, req.body.revisionVista);
    },
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return resolverImportacion(trx as Transaction<BD>, firmador, {
        id: req.params.id,
        decision: req.body.decision,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      }, lector(s, req.log));
    },
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/anular',
    // Solo el jefe tiene annul; el permiso no depende del apartado.
    capacidad: 'annul',
    apartado: () => null,
    confirmacionTotp: true,
    params: paramsImportacion,
    cuerpo: cuerpoAnular,
    respuesta: respuestaResolucion,
    bloquear: (req, trx) => bloquearAnulacion(trx, req.params.id, req.body.motivo),
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return anularImportacion(trx as Transaction<BD>, firmador, {
        id: req.params.id,
        motivo: req.body.motivo,
        usuarioId: s.usuarioId,
        idPeticion: req.id,
        confirmadoMfaEn: req.confirmadoMfaEn as Date,
      }, lector(s, req.log));
    },
  });

  ruta(app, {
    metodo: 'GET',
    url: '/importaciones/:id/adjuntos/:adjuntoId',
    // Quién puede descargar lo decide la base (utoh.leer_adjunto): para los demás el documento no existe.
    capacidad: 'sesion',
    params: paramsAdjunto,
    respuesta: z.instanceof(Buffer),
    binaria: 'application/octet-stream',
    manejar: (req, trx) => descargarAdjunto(trx as Transaction<BD>, req.params.id, req.params.adjuntoId),
    // Se descifra ya cerrada la transacción, para no ocupar la conexión mientras tanto.
    despues: (_req, resultado, reply) => {
      const { nombre, mime, abrir } = resultado as Descarga;
      const contenido = abrir(cifrador);
      reply
        .header('content-type', mime)
        .header('content-disposition', dispositivoAdjunto(nombre))
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'no-store');
      return Promise.resolve(contenido);
    },
  });

  void app.register((hijo, _opciones, hecho) => {
    registrarSubida(hijo);
    hecho();
  });
}

/**
 * La subida de documentos vive en su propio contexto de Fastify: solo aquí el cuerpo puede ser un PDF,
 * JPG o PNG de hasta 5 MB. El resto de la API sigue con JSON de 100 KB. Los ganchos de la API (origen,
 * cookies, cabeceras) y su manejador de errores se heredan.
 */
function registrarSubida(app: FastifyInstance): void {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser([...MIMES_ADJUNTO], { parseAs: 'buffer', bodyLimit: MAX_BYTES_ADJUNTO }, (_req, cuerpo, listo) => {
    listo(null, cuerpo);
  });

  app.setErrorHandler((error, _req, reply) => {
    const estado = (error as { statusCode?: unknown }).statusCode;
    if (estado === 413) return reply.status(413).send({ error: MENSAJE_TAMANO });
    if (estado === 415) return reply.status(415).send({ error: MENSAJE_FORMATO });
    throw error; // lo atiende el manejador general
  });

  // Cada archivo se lee completo en memoria: se limita cuántos se reciben a la vez, por empresa y en total.
  const enCurso = new Map<string, number>();
  let total = 0;

  // Antes de leer el cuerpo: sin una sesión de empresa no se reciben hasta 5 MB. ruta() vuelve a revisar todo.
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const token = new Map(Object.entries(req.cookies)).get(NOMBRE_COOKIE_SESION);
    const { redis, reloj } = app.deps;
    const sesion = token ? await leerSesion(redis, token, reloj ? () => reloj().getTime() : Date.now) : null;
    // Si el cliente cortó mientras se leía la sesión, 'close' ya pasó y nadie liberaría el lugar.
    if (reply.raw.destroyed) throw new ErrorNegocio('Se cortó la conexión.', 400);
    if (!sesion) throw new ErrorNegocio(MENSAJE_SIN_SESION, 401);
    if (sesion.estado !== 'completa') throw new ErrorNegocio(MENSAJE_SESION_INCOMPLETA, 403);
    if (sesion.rol !== 'empresa') throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
    const quien = sesion.empresaId ?? sesion.usuarioId;
    const suyas = enCurso.get(quien) ?? 0;
    // Las plazas se liberan al terminar otra subida: se sugiere reintentar pronto.
    if (suyas >= MAX_SUBIDAS_POR_EMPRESA || total >= MAX_SUBIDAS) throw demasiadas(MENSAJE_MUCHAS_SUBIDAS, ESPERA_SUBIDA_S);
    enCurso.set(quien, suyas + 1);
    total += 1;
    // 'close' llega una vez, también si el cliente corta la conexión de aquí en adelante.
    reply.raw.once('close', () => {
      total -= 1;
      const quedan = (enCurso.get(quien) ?? 1) - 1;
      if (quedan > 0) enCurso.set(quien, quedan);
      else enCurso.delete(quien);
    });
  });

  ruta(app, {
    metodo: 'POST',
    url: '/importaciones/:id/adjuntos',
    capacidad: 'sesion',
    params: paramsImportacion,
    consulta: consultaAdjunto,
    cuerpoBinario: MIMES_ADJUNTO,
    respuesta: respuestaAdjunto,
    manejar: async (req, trx, reply) => {
      const s = req.sesion as Sesion;
      const adjunto = await agregarAdjunto(trx as Transaction<BD>, app.deps.cifrador, { usuarioId: s.usuarioId, empresaId: s.empresaId }, s.rol, {
        importacionId: req.params.id,
        tipo: req.query.tipo,
        nombre: req.query.nombre,
        mime: ((req.headers['content-type'] ?? '').split(';')[0] ?? '').trim().toLowerCase(),
        contenido: (req as unknown as { body: unknown }).body,
      }, req.id);
      reply.code(201);
      return adjunto;
    },
  });
}
