import type { FastifyRequest } from 'fastify';
import { ErrorNegocio } from './errores.js';

// GET y HEAD no cambian estado. OPTIONS es el preflight de CORS y lo responde @fastify/cors.
const METODOS_SIN_REVISION = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defensa CSRF junto con SameSite=Strict: toda petición que cambia estado debe traer un Origin
 * de la lista. Si falta o no coincide, 403.
 */
export function crearRevisionOrigen(permitidos: readonly string[]): (req: FastifyRequest) => Promise<void> {
  const lista = new Set(permitidos);
  return (req) => {
    if (METODOS_SIN_REVISION.has(req.method)) return Promise.resolve();
    const origen = req.headers.origin;
    if (typeof origen !== 'string' || !lista.has(origen)) {
      return Promise.reject(new ErrorNegocio('Origen no permitido.', 403));
    }
    return Promise.resolve();
  };
}
