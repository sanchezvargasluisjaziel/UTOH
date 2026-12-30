import { Redis } from 'ioredis';

/**
 * Cliente de Redis. Un error de conexión no debe tumbar el proceso: ioredis reintenta solo y
 * quien quiera registrarlo pasa alError (el error de ioredis no lleva la contraseña). Un comando sin
 * respuesta se rinde a los 5 s: si Redis se cuelga con la conexión abierta, la petición falla y no espera más.
 */
export function crearRedis(url: string, alError?: (error: Error) => void, opciones: { esperaComandoMs?: number } = {}): Redis {
  const redis = new Redis(url, { maxRetriesPerRequest: 2, commandTimeout: opciones.esperaComandoMs ?? 5_000 });
  redis.on('error', (error: Error) => alError?.(error));
  return redis;
}
