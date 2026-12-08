import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PREFIJO_API, ruta } from './ruta.js';

/** Raíz del repositorio: desde aquí se sirven los archivos del frontend. */
export const RAIZ_FRONTEND: string = fileURLToPath(new URL('../../../', import.meta.url));

/** Política de contenido de los archivos del frontend (las respuestas de la API conservan la suya). */
export const CSP_FRONTEND =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const PAGINAS = new Set(['/index.html', '/verificar.html']);
const RECURSOS = /^\/(?:js|css|vendor)\/.+\.(?:js|css|woff2|svg|png)$/;
const CODIFICACIONES_PROHIBIDAS = /%2e|%2f|%5c/i;

/** Lista explícita de rutas públicas: nada fuera de ella se sirve (nunca backend/, .env, docs/, tests/, scripts/). */
export function esRutaFrontendPermitida(rutaSolicitada: string): boolean {
  if (rutaSolicitada.includes('..') || rutaSolicitada.includes('\\') || CODIFICACIONES_PROHIBIDAS.test(rutaSolicitada)) return false;
  if (rutaSolicitada.split('/').some((segmento) => segmento.startsWith('.'))) return false;
  return PAGINAS.has(rutaSolicitada) || RECURSOS.test(rutaSolicitada);
}

export async function registrarFrontend(app: FastifyInstance): Promise<void> {
  await app.register(fastifyStatic, {
    root: RAIZ_FRONTEND,
    prefix: '/',
    index: false,
    dotfiles: 'deny',
    // sendFile entrega el nombre sin diagonal inicial; las peticiones, con ella.
    allowedPath: (nombre) => esRutaFrontendPermitida(nombre.startsWith('/') ? nombre : `/${nombre}`),
  });

  app.get('/', (_req, reply) => reply.sendFile('index.html'));

  app.addHook('onSend', (req, reply, _carga, hecho) => {
    if (!req.url.startsWith(`${PREFIJO_API}/`)) reply.header('content-security-policy', CSP_FRONTEND);
    hecho();
  });

  ruta(app, {
    metodo: 'GET',
    url: '/config/cliente',
    capacidad: 'publica',
    respuesta: z.object({ modo: z.literal('api') }),
    manejar: () => Promise.resolve({ modo: 'api' as const }),
  });
}
