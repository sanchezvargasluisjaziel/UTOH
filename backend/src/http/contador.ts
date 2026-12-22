import type { Redis } from 'ioredis';

/**
 * Cuenta en una ventana fija: incrementa, pone la caducidad con el primero y devuelve el conteo y
 * los ms que le quedan a la ventana (para Retry-After). Si la llave quedó sin caducidad, se la pone.
 * ARGV: ventana en s.
 */
const SCRIPT_CONTAR = `
local n = redis.call('INCR', KEYS[1])
local ventana = tonumber(ARGV[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ventana) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ventana)
  ttl = ventana * 1000
end
return {n, ttl}
`;

export interface Conteo {
  n: number;
  /** Segundos que faltan para que la ventana se reinicie (al menos 1). */
  restanteS: number;
}

export async function contar(redis: Redis, llave: string, ventanaS: number): Promise<Conteo> {
  const [n, ttl] = (await redis.eval(SCRIPT_CONTAR, 1, llave, ventanaS)) as [number, number];
  return { n: Number(n), restanteS: Math.max(1, Math.ceil(Number(ttl) / 1000)) };
}
