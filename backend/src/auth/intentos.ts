import type { Redis } from 'ioredis';

const PREFIJO = 'utoh:intentos:';
const MAX_FALLOS = 5;
const VENTANA_MS = 15 * 60_000;
const BLOQUEO_BASE_S = 60;
const BLOQUEO_TOPE_S = 3600;
const OLVIDO_NIVEL_MS = 24 * 3600_000;

/**
 * Registra un fallo de forma atómica. Estado en un hash: f = fallos en la ventana, i = inicio
 * de la ventana, n = nivel de bloqueo, h = fin del bloqueo vigente, u = último fallo.
 * El reloj llega como argumento (ms); el TTL real de Redis solo sirve para limpiar.
 * ARGV: ahora, max fallos, ventana, base s, tope s, olvido del nivel, ttl ms.
 */
const SCRIPT_FALLO = `
local ahora = tonumber(ARGV[1])
local max = tonumber(ARGV[2])
local ventana = tonumber(ARGV[3])
local base = tonumber(ARGV[4])
local tope = tonumber(ARGV[5])
local olvido = tonumber(ARGV[6])
local ttl = tonumber(ARGV[7])
local v = redis.call('HMGET', KEYS[1], 'f', 'i', 'n', 'h', 'u')
local f = tonumber(v[1]) or 0
local i = tonumber(v[2]) or 0
local n = tonumber(v[3]) or 0
local h = tonumber(v[4]) or 0
local u = tonumber(v[5]) or 0
if h > ahora then return 0 end
if u > 0 and ahora - u > olvido then n = 0 end
if f == 0 or ahora - i > ventana then f = 0; i = ahora end
f = f + 1
if f >= max then
  n = n + 1
  local dur = math.min(base * 2 ^ (n - 1), tope)
  h = ahora + dur * 1000
  f = 0
end
redis.call('HSET', KEYS[1], 'f', f, 'i', i, 'n', n, 'h', h, 'u', ahora)
redis.call('PEXPIRE', KEYS[1], ttl)
return 1
`;

export interface Limitador {
  /** Segundos que faltan para poder reintentar; 0 si no hay bloqueo. */
  bloqueadoPor(clave: string): Promise<number>;
  registrarFallo(clave: string): Promise<void>;
  limpiar(clave: string): Promise<void>;
}

/** Las claves son `cuenta:<usuario en minúsculas>` o `ip:<hmac>`. */
export function crearLimitador(redis: Redis, reloj: () => number = Date.now): Limitador {
  const llave = (clave: string): string => `${PREFIJO}${clave}`;
  return {
    async bloqueadoPor(clave) {
      const h = Number(await redis.hget(llave(clave), 'h'));
      const restante = h - reloj();
      return restante > 0 ? Math.ceil(restante / 1000) : 0;
    },
    async registrarFallo(clave) {
      // El TTL cubre lo que dura el estado: el olvido del nivel más el bloqueo máximo.
      const ttl = OLVIDO_NIVEL_MS + BLOQUEO_TOPE_S * 1000;
      await redis.eval(
        SCRIPT_FALLO, 1, llave(clave),
        reloj(), MAX_FALLOS, VENTANA_MS, BLOQUEO_BASE_S, BLOQUEO_TOPE_S, OLVIDO_NIVEL_MS, ttl,
      );
    },
    async limpiar(clave) {
      await redis.del(llave(clave));
    },
  };
}
