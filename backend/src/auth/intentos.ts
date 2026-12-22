import type { Redis } from 'ioredis';

const PREFIJO = 'utoh:intentos:';
const MAX_FALLOS = 5;
const VENTANA_MS = 15 * 60_000;
const BLOQUEO_BASE_S = 60;
const BLOQUEO_TOPE_S = 3600;
const OLVIDO_NIVEL_MS = 24 * 3600_000;
/** Lo que vive una reserva sin resolverse: si el proceso cae a mitad de un intento, la reserva caduca sola. */
const VIDA_RESERVA_MS = 30_000;
/** Espera que se sugiere cuando todas las plazas de la ventana están ocupadas por intentos en curso. */
const ESPERA_EN_CURSO_MS = 1000;

/**
 * Regla de una clave: cuántos fallos caben en la ventana y cuánto dura el bloqueo (se duplica en cada
 * bloqueo seguido hasta el tope; el nivel se olvida tras 24 h sin fallos).
 */
export interface Regla {
  clave: string;
  max?: number;
  ventanaMs?: number;
  baseS?: number;
  topeS?: number;
}

type ReglaCompleta = Required<Regla>;

const completar = (r: Regla): ReglaCompleta => ({
  clave: r.clave,
  max: r.max ?? MAX_FALLOS,
  ventanaMs: r.ventanaMs ?? VENTANA_MS,
  baseS: r.baseS ?? BLOQUEO_BASE_S,
  topeS: r.topeS ?? BLOQUEO_TOPE_S,
});

// Estado de cada clave en un hash: f = fallos en la ventana, i = inicio de la ventana, n = nivel de
// bloqueo, h = fin del bloqueo vigente, u = último fallo, p = intentos en curso (reservados y sin
// resolver), pt = última vez que cambió p. El reloj llega como argumento (ms); el TTL real de Redis
// solo sirve para limpiar.

/**
 * Reserva un intento en todas las claves a la vez, antes de verificar la contraseña o el código: así,
 * N peticiones simultáneas no evalúan más intentos que los que caben en la ventana. Si alguna clave
 * está bloqueada, o sus fallos más los intentos en curso ya llenan la ventana, no reserva nada y
 * devuelve los ms de espera; si reserva, devuelve 0.
 * ARGV: ahora, ttl, vida de la reserva, espera si está lleno, y por clave: max, ventana.
 */
const SCRIPT_RESERVAR = `
local ahora = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local vida = tonumber(ARGV[3])
local esperaLleno = tonumber(ARGV[4])
local espera = 0
local lleno = false
local p = {}
for k = 1, #KEYS do
  local max = tonumber(ARGV[3 + 2 * k])
  local ventana = tonumber(ARGV[4 + 2 * k])
  local v = redis.call('HMGET', KEYS[k], 'f', 'i', 'h', 'p', 'pt')
  local f = tonumber(v[1]) or 0
  local i = tonumber(v[2]) or 0
  local h = tonumber(v[3]) or 0
  p[k] = tonumber(v[4]) or 0
  if ahora - (tonumber(v[5]) or 0) > vida then p[k] = 0 end
  if h > ahora and h - ahora > espera then espera = h - ahora end
  if f > 0 and ahora - i > ventana then f = 0 end
  if f + p[k] >= max then lleno = true end
end
if espera > 0 then return espera end
if lleno then return esperaLleno end
for k = 1, #KEYS do
  redis.call('HSET', KEYS[k], 'p', p[k] + 1, 'pt', ahora)
  redis.call('PEXPIRE', KEYS[k], ttl)
end
return 0
`;

/**
 * Resuelve como fallo un intento reservado (o uno sin reserva, con registrarFallo): libera la reserva
 * y cuenta el fallo. Al llegar al máximo de la ventana bloquea; los fallos durante un bloqueo no
 * escalan el nivel. Devuelve, por clave, 1 si este fallo empezó un bloqueo.
 * ARGV: ahora, ttl, olvido del nivel, vida de la reserva, y por clave: max, ventana, base s, tope s.
 */
const SCRIPT_FALLO = `
local ahora = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local olvido = tonumber(ARGV[3])
local vida = tonumber(ARGV[4])
local bloqueos = {}
for k = 1, #KEYS do
  local max = tonumber(ARGV[1 + 4 * k])
  local ventana = tonumber(ARGV[2 + 4 * k])
  local base = tonumber(ARGV[3 + 4 * k])
  local tope = tonumber(ARGV[4 + 4 * k])
  local v = redis.call('HMGET', KEYS[k], 'f', 'i', 'n', 'h', 'u', 'p', 'pt')
  local f = tonumber(v[1]) or 0
  local i = tonumber(v[2]) or 0
  local n = tonumber(v[3]) or 0
  local h = tonumber(v[4]) or 0
  local u = tonumber(v[5]) or 0
  local p = tonumber(v[6]) or 0
  if ahora - (tonumber(v[7]) or 0) > vida then p = 0 end
  if p > 0 then p = p - 1 end
  bloqueos[k] = 0
  if h <= ahora then
    if u > 0 and ahora - u > olvido then n = 0 end
    if f == 0 or ahora - i > ventana then f = 0; i = ahora end
    f = f + 1
    if f >= max then
      n = n + 1
      local dur = math.min(base * 2 ^ (n - 1), tope)
      h = ahora + dur * 1000
      f = 0
      bloqueos[k] = 1
    end
    u = ahora
  end
  redis.call('HSET', KEYS[k], 'f', f, 'i', i, 'n', n, 'h', h, 'u', u, 'p', p, 'pt', ahora)
  redis.call('PEXPIRE', KEYS[k], ttl)
end
return bloqueos
`;

/**
 * Resuelve sin fallo un intento reservado: en cada clave libera la reserva, salvo en las que llevan
 * limpiar = 1, que se borran (conteo y nivel a cero).
 * ARGV: ahora, vida de la reserva, y por clave: limpiar (1 o 0).
 */
const SCRIPT_EXITO = `
local ahora = tonumber(ARGV[1])
local vida = tonumber(ARGV[2])
for k = 1, #KEYS do
  if tonumber(ARGV[2 + k]) == 1 then
    redis.call('DEL', KEYS[k])
  elseif redis.call('EXISTS', KEYS[k]) == 1 then
    local v = redis.call('HMGET', KEYS[k], 'p', 'pt')
    local p = tonumber(v[1]) or 0
    if ahora - (tonumber(v[2]) or 0) > vida then p = 0 end
    if p > 0 then p = p - 1 end
    redis.call('HSET', KEYS[k], 'p', p, 'pt', ahora)
  end
end
return 0
`;

export interface Limitador {
  /** Segundos que faltan para poder reintentar; 0 si no hay bloqueo. */
  bloqueadoPor(clave: string): Promise<number>;
  /** Cuenta un fallo sin reserva previa, con la regla base (5 en 15 min, de 60 s a 1 h). */
  registrarFallo(clave: string): Promise<void>;
  limpiar(clave: string): Promise<void>;
  /** Reserva un intento en todas las reglas; devuelve los segundos de espera (0 si reservó). */
  reservar(reglas: readonly Regla[]): Promise<number>;
  /** El intento reservado falló: devuelve las claves en las que este fallo empezó un bloqueo. */
  fallo(reglas: readonly Regla[]): Promise<string[]>;
  /** El intento reservado no falló: libera las reservas y borra las claves de `limpiar`. */
  exito(reglas: readonly Regla[], limpiar?: readonly string[]): Promise<void>;
}

/** Las claves son, por ejemplo, `cuenta_ip:<cuenta>:<hmac de la IP>`, `cuenta:<cuenta>` o `ip:<hmac>`. */
export function crearLimitador(redis: Redis, reloj: () => number = Date.now): Limitador {
  const llave = (clave: string): string => `${PREFIJO}${clave}`;
  // El TTL cubre lo que dura el estado: el olvido del nivel más el bloqueo máximo.
  const ttlDe = (reglas: readonly ReglaCompleta[]): number => OLVIDO_NIVEL_MS + Math.max(...reglas.map((r) => r.topeS)) * 1000;

  const fallo: Limitador['fallo'] = async (reglas) => {
    const rs = reglas.map(completar);
    const bloqueos = (await redis.eval(
      SCRIPT_FALLO, rs.length, ...rs.map((r) => llave(r.clave)),
      reloj(), ttlDe(rs), OLVIDO_NIVEL_MS, VIDA_RESERVA_MS,
      ...rs.flatMap((r) => [r.max, r.ventanaMs, r.baseS, r.topeS]),
    )) as number[];
    return rs.filter((_r, i) => bloqueos.at(i) === 1).map((r) => r.clave);
  };

  return {
    async bloqueadoPor(clave) {
      const h = Number(await redis.hget(llave(clave), 'h'));
      const restante = h - reloj();
      return restante > 0 ? Math.ceil(restante / 1000) : 0;
    },
    async registrarFallo(clave) {
      await fallo([{ clave }]);
    },
    async limpiar(clave) {
      await redis.del(llave(clave));
    },
    async reservar(reglas) {
      const rs = reglas.map(completar);
      const espera = Number(await redis.eval(
        SCRIPT_RESERVAR, rs.length, ...rs.map((r) => llave(r.clave)),
        reloj(), ttlDe(rs), VIDA_RESERVA_MS, ESPERA_EN_CURSO_MS,
        ...rs.flatMap((r) => [r.max, r.ventanaMs]),
      ));
      return espera > 0 ? Math.ceil(espera / 1000) : 0;
    },
    fallo,
    async exito(reglas, limpiar = []) {
      const borrar = new Set(limpiar);
      await redis.eval(
        SCRIPT_EXITO, reglas.length, ...reglas.map((r) => llave(r.clave)),
        reloj(), VIDA_RESERVA_MS, ...reglas.map((r) => (borrar.has(r.clave) ? 1 : 0)),
      );
    },
  };
}

export type Evaluacion = { ok: true } | { ok: false; bloqueos: string[] };

/**
 * Evalúa un intento con la plaza ya reservada (reservar devolvió 0) y lo resuelve: si evaluar
 * devuelve true, libera las reservas y borra las claves de `limpiar`; si devuelve false, cuenta el
 * fallo y devuelve las claves en las que empezó un bloqueo. Si evaluar lanza, libera la reserva sin
 * contar fallo y relanza.
 */
export async function evaluarReservado(
  limitador: Limitador,
  reglas: readonly Regla[],
  evaluar: () => Promise<boolean>,
  limpiar: readonly string[] = [],
): Promise<Evaluacion> {
  let ok: boolean;
  try {
    ok = await evaluar();
  } catch (e) {
    await limitador.exito(reglas).catch(() => undefined);
    throw e;
  }
  if (ok) {
    await limitador.exito(reglas, limpiar);
    return { ok: true };
  }
  return { ok: false, bloqueos: await limitador.fallo(reglas) };
}

