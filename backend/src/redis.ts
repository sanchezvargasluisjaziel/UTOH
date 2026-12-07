import { Redis } from 'ioredis';

/**
 * Cliente de Redis. Un error de conexión no debe tumbar el proceso: ioredis reintenta solo y
 * quien quiera registrarlo pasa alError (el error de ioredis no lleva la contraseña).
 */
export function crearRedis(url: string, alError?: (error: Error) => void): Redis {
  const redis = new Redis(url, { maxRetriesPerRequest: 2 });
  redis.on('error', (error: Error) => alError?.(error));
  return redis;
}
