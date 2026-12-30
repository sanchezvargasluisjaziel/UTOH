import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { RolUsuario } from '../db/tipos.js';

export type EstadoSesion = 'falta_totp' | 'inscribir_totp' | 'cambiar_contrasena' | 'completa';

export interface Sesion {
  usuarioId: string;
  rol: RolUsuario;
  empresaId: string | null;
  estado: EstadoSesion;
  creadaEn: number;
  ultimaEn: number;
  confirmadoMfaHasta: number | null;
  confirmadoMfaEn: number | null;
  /** Huella del estado de la credencial al crear o rotar la sesión (rutas de /auth). */
  huella: string | null;
  /** Secreto TOTP en inscripción, ya cifrado, hasta que se active con un código correcto. */
  totpPendiente: string | null;
}

export type DatosSesion = Pick<Sesion, 'usuarioId' | 'rol' | 'empresaId' | 'estado'> & Partial<Pick<Sesion, 'huella'>>;
export type CambiosSesion = Partial<Pick<Sesion, 'estado' | 'confirmadoMfaHasta' | 'confirmadoMfaEn' | 'huella' | 'totpPendiente'>>;

/** Reloj en milisegundos; las pruebas inyectan uno propio. */
export type RelojMs = () => number;

export const INACTIVIDAD_MS = 30 * 60_000;
export const MAXIMO_ABSOLUTO_MS = 8 * 60 * 60_000;

const PREFIJO_SESION = 'utoh:sesion:';
const PREFIJO_USUARIO = 'utoh:sesiones_usuario:';

const ESTADOS: readonly EstadoSesion[] = ['falta_totp', 'inscribir_totp', 'cambiar_contrasena', 'completa'];
const ROLES: readonly RolUsuario[] = ['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa'];

/**
 * Huella del estado de la credencial: cambia si cambia la contraseña (un restablecimiento o un
 * cambio propio) o si el usuario se da de baja. Se guarda en la sesión y ruta() la compara con
 * la base en cada petición autenticada.
 */
export function huellaCredencial(hashContrasenaGuardado: string, activo: boolean): string {
  return createHash('sha256').update(`${hashContrasenaGuardado}|${activo ? '1' : '0'}`).digest('hex');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export const claveSesion = (hash: string): string => `${PREFIJO_SESION}${hash}`;
export const claveUsuario = (usuarioId: string): string => `${PREFIJO_USUARIO}${usuarioId}`;

function generarToken(): string {
  return randomBytes(32).toString('base64url');
}

function aCampos(s: Sesion): Record<string, string> {
  return {
    usuarioId: s.usuarioId,
    rol: s.rol,
    empresaId: s.empresaId ?? '',
    estado: s.estado,
    creadaEn: String(s.creadaEn),
    ultimaEn: String(s.ultimaEn),
    confirmadoMfaHasta: s.confirmadoMfaHasta === null ? '' : String(s.confirmadoMfaHasta),
    confirmadoMfaEn: s.confirmadoMfaEn === null ? '' : String(s.confirmadoMfaEn),
    huella: s.huella ?? '',
    totpPendiente: s.totpPendiente ?? '',
  };
}

function numeroONulo(v: string | undefined): number | null {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function deCampos(c: Record<string, string>): Sesion | null {
  const creadaEn = numeroONulo(c.creadaEn);
  const ultimaEn = numeroONulo(c.ultimaEn);
  const estado = ESTADOS.find((e) => e === c.estado);
  const rol = ROLES.find((r) => r === c.rol);
  if (!c.usuarioId || !rol || !estado || creadaEn === null || ultimaEn === null) return null;
  return {
    usuarioId: c.usuarioId,
    rol,
    empresaId: c.empresaId ? c.empresaId : null,
    estado,
    creadaEn,
    ultimaEn,
    confirmadoMfaHasta: numeroONulo(c.confirmadoMfaHasta),
    confirmadoMfaEn: numeroONulo(c.confirmadoMfaEn),
    huella: c.huella ? c.huella : null,
    totpPendiente: c.totpPendiente ? c.totpPendiente : null,
  };
}

/** Segundos de vida que le quedan: el menor entre la inactividad y el máximo absoluto restantes. */
function ttlSegundos(s: Sesion): number {
  const restante = Math.min(s.ultimaEn + INACTIVIDAD_MS, s.creadaEn + MAXIMO_ABSOLUTO_MS) - s.ultimaEn;
  return Math.max(1, Math.ceil(restante / 1000));
}

function vencida(s: Sesion, ahora: number): boolean {
  return ahora - s.ultimaEn >= INACTIVIDAD_MS || ahora - s.creadaEn >= MAXIMO_ABSOLUTO_MS;
}

// El set por usuario nunca vive más que el máximo absoluto de una sesión: cada alta lo renueva, así
// que los miembros de sesiones ya vencidas desaparecen solos junto con el set.
const TTL_SET_SEGUNDOS = MAXIMO_ABSOLUTO_MS / 1000;

async function guardar(redis: Redis, hash: string, s: Sesion): Promise<void> {
  const clave = claveUsuario(s.usuarioId);
  await redis
    .multi()
    .hset(claveSesion(hash), aCampos(s))
    .expire(claveSesion(hash), ttlSegundos(s))
    .sadd(clave, hash)
    .expire(clave, TTL_SET_SEGUNDOS)
    .exec();
}

/** Crea la sesión y devuelve el token en claro, que solo sirve para la cookie. */
export async function crearSesion(redis: Redis, datos: DatosSesion, reloj: RelojMs = Date.now): Promise<string> {
  const token = generarToken();
  const ahora = reloj();
  await guardar(redis, hashToken(token), {
    ...datos,
    huella: datos.huella ?? null,
    totpPendiente: null,
    creadaEn: ahora,
    ultimaEn: ahora,
    confirmadoMfaHasta: null,
    confirmadoMfaEn: null,
  });
  return token;
}

async function leerCruda(redis: Redis, hash: string): Promise<Sesion | null> {
  const campos = await redis.hgetall(claveSesion(hash));
  return deCampos(campos);
}

async function eliminar(redis: Redis, hash: string, usuarioId: string | null): Promise<void> {
  const m = redis.multi().del(claveSesion(hash));
  if (usuarioId) m.srem(claveUsuario(usuarioId), hash);
  await m.exec();
}

// Renueva solo si la clave sigue existiendo: así una sesión cerrada en paralelo no resucita.
const RENOVAR = `if redis.call('exists', KEYS[1]) == 1 then
  redis.call('hset', KEYS[1], 'ultimaEn', ARGV[1])
  redis.call('expire', KEYS[1], ARGV[2])
  return 1
end
return 0`;

/** Devuelve la sesión y renueva la inactividad, o null si no existe o ya venció. */
export async function leerSesion(redis: Redis, token: string, reloj: RelojMs = Date.now): Promise<Sesion | null> {
  const hash = hashToken(token);
  const s = await leerCruda(redis, hash);
  if (!s) return null;
  const ahora = reloj();
  if (vencida(s, ahora)) {
    await eliminar(redis, hash, s.usuarioId);
    return null;
  }
  const renovada = { ...s, ultimaEn: ahora };
  const ok = await redis.eval(RENOVAR, 1, claveSesion(hash), String(ahora), String(ttlSegundos(renovada)));
  return ok === 1 ? renovada : null;
}

// Rotación atómica: exige que el token viejo exista y siga vigente, y en el mismo paso borra el
// viejo y escribe el nuevo. Así una purga o un cierre concurrentes no dejan sesiones vivas, y dos
// rotaciones del mismo token no pueden tener éxito ambas. Devuelve 0 si el viejo ya no sirve.
// ARGV: 1 ahora, 2 inactividad, 3 máximo absoluto, 4 hash viejo, 5 hash nuevo, 6 prefijo del set
// por usuario, 7 TTL del set, 8... pares campo/valor con los cambios.
const ROTAR = `local c = redis.call('hgetall', KEYS[1])
local h = {}
for i = 1, #c, 2 do h[c[i]] = c[i + 1] end
if not h.usuarioId then return 0 end
local ahora = tonumber(ARGV[1])
local creada = tonumber(h.creadaEn)
local ultima = tonumber(h.ultimaEn)
local conjunto = ARGV[6] .. h.usuarioId
redis.call('del', KEYS[1])
redis.call('srem', conjunto, ARGV[4])
if (ahora - ultima >= tonumber(ARGV[2])) or (ahora - creada >= tonumber(ARGV[3])) then return 0 end
for i = 8, #ARGV, 2 do h[ARGV[i]] = ARGV[i + 1] end
h.ultimaEn = ARGV[1]
local nuevo = {}
for k, v in pairs(h) do nuevo[#nuevo + 1] = k; nuevo[#nuevo + 1] = v end
local ttl = math.max(1, math.ceil((math.min(ahora + tonumber(ARGV[2]), creada + tonumber(ARGV[3])) - ahora) / 1000))
redis.call('hset', KEYS[2], unpack(nuevo))
redis.call('expire', KEYS[2], ttl)
redis.call('sadd', conjunto, ARGV[5])
redis.call('expire', conjunto, tonumber(ARGV[7]))
return 1`;

/** Rota el token: borra el viejo y crea uno nuevo con los cambios. Conserva la hora de creación. */
export async function avanzarSesion(redis: Redis, tokenViejo: string, cambios: CambiosSesion, reloj: RelojMs = Date.now): Promise<string> {
  const token = generarToken();
  const hashViejo = hashToken(tokenViejo);
  const hashNuevo = hashToken(token);
  const pares: string[] = [];
  if (cambios.estado !== undefined) pares.push('estado', cambios.estado);
  if (cambios.confirmadoMfaHasta !== undefined) pares.push('confirmadoMfaHasta', cambios.confirmadoMfaHasta === null ? '' : String(cambios.confirmadoMfaHasta));
  if (cambios.confirmadoMfaEn !== undefined) pares.push('confirmadoMfaEn', cambios.confirmadoMfaEn === null ? '' : String(cambios.confirmadoMfaEn));
  if (cambios.huella !== undefined) pares.push('huella', cambios.huella ?? '');
  if (cambios.totpPendiente !== undefined) pares.push('totpPendiente', cambios.totpPendiente ?? '');
  const ok = await redis.eval(
    ROTAR, 2, claveSesion(hashViejo), claveSesion(hashNuevo),
    String(reloj()), String(INACTIVIDAD_MS), String(MAXIMO_ABSOLUTO_MS), hashViejo, hashNuevo, PREFIJO_USUARIO, String(TTL_SET_SEGUNDOS), ...pares,
  );
  if (ok !== 1) throw new Error('Sesión inexistente o vencida');
  return token;
}

export async function cerrarSesion(redis: Redis, token: string): Promise<void> {
  const hash = hashToken(token);
  const s = await leerCruda(redis, hash);
  await eliminar(redis, hash, s?.usuarioId ?? null);
}

// Purga atómica: lee el set, borra cada sesión y el set en un solo paso, de modo que un alta
// concurrente queda antes (y se borra) o después (y queda registrada en el set).
const PURGAR = `local miembros = redis.call('smembers', KEYS[1])
for _, h in ipairs(miembros) do redis.call('del', ARGV[1] .. h) end
redis.call('del', KEYS[1])
return #miembros`;

/** Borra todas las sesiones del usuario (cambio de contraseña, restablecimiento, baja de empresa). */
export async function cerrarSesionesDeUsuario(redis: Redis, usuarioId: string): Promise<void> {
  await redis.eval(PURGAR, 1, claveUsuario(usuarioId), PREFIJO_SESION);
}

// Igual que la purga, pero conserva una sesión (la que acaba de rotar quien cambió su contraseña).
const PURGAR_OTRAS = `local miembros = redis.call('smembers', KEYS[1])
for _, h in ipairs(miembros) do
  if h ~= ARGV[2] then
    redis.call('del', ARGV[1] .. h)
    redis.call('srem', KEYS[1], h)
  end
end
return #miembros`;

/** Borra todas las sesiones del usuario salvo la del token dado. */
export async function cerrarOtrasSesionesDeUsuario(redis: Redis, usuarioId: string, tokenConservado: string): Promise<void> {
  await redis.eval(PURGAR_OTRAS, 1, claveUsuario(usuarioId), PREFIJO_SESION, hashToken(tokenConservado));
}

const INTENTOS_PURGA = 3;

/**
 * Cierra todas las sesiones del usuario con reintentos. Si Redis sigue fallando, llama a alFallar
 * (una vez, para registrar 'purga_fallida') y no lanza: la acción de base de datos que la motivó
 * ya está confirmada. Con un restablecimiento de contraseña la huella invalida las sesiones viejas
 * aunque la purga falle; con uno de TOTP la huella no cambia y esta purga es lo único que las cierra.
 * Devuelve si se cerraron.
 */
export async function cerrarSesionesConReintento(redis: Redis, usuarioId: string, alFallar: () => void): Promise<boolean> {
  for (let intento = 0; intento < INTENTOS_PURGA; intento++) {
    try {
      await cerrarSesionesDeUsuario(redis, usuarioId);
      return true;
    } catch {
      // se reintenta
    }
  }
  alFallar();
  return false;
}
