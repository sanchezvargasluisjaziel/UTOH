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
}

export type DatosSesion = Pick<Sesion, 'usuarioId' | 'rol' | 'empresaId' | 'estado'>;
export type CambiosSesion = Partial<Pick<Sesion, 'estado' | 'confirmadoMfaHasta' | 'confirmadoMfaEn'>>;

/** Reloj en milisegundos; las pruebas inyectan uno propio. */
export type RelojMs = () => number;

export const INACTIVIDAD_MS = 30 * 60_000;
export const MAXIMO_ABSOLUTO_MS = 8 * 60 * 60_000;

const PREFIJO_SESION = 'utoh:sesion:';
const PREFIJO_USUARIO = 'utoh:sesiones_usuario:';

const ESTADOS: readonly EstadoSesion[] = ['falta_totp', 'inscribir_totp', 'cambiar_contrasena', 'completa'];
const ROLES: readonly RolUsuario[] = ['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa'];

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
  await guardar(redis, hashToken(token), { ...datos, creadaEn: ahora, ultimaEn: ahora, confirmadoMfaHasta: null, confirmadoMfaEn: null });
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

/** Rota el token: borra el viejo y crea uno nuevo con los cambios. Conserva la hora de creación. */
export async function avanzarSesion(redis: Redis, tokenViejo: string, cambios: CambiosSesion, reloj: RelojMs = Date.now): Promise<string> {
  const hashViejo = hashToken(tokenViejo);
  const s = await leerCruda(redis, hashViejo);
  const ahora = reloj();
  if (!s || vencida(s, ahora)) throw new Error('Sesión inexistente o vencida');
  const token = generarToken();
  const nueva: Sesion = { ...s, ...cambios, ultimaEn: ahora };
  const hashNuevo = hashToken(token);
  const clave = claveUsuario(s.usuarioId);
  await redis
    .multi()
    .del(claveSesion(hashViejo))
    .srem(clave, hashViejo)
    .hset(claveSesion(hashNuevo), aCampos(nueva))
    .expire(claveSesion(hashNuevo), ttlSegundos(nueva))
    .sadd(clave, hashNuevo)
    .expire(clave, TTL_SET_SEGUNDOS)
    .exec();
  return token;
}

export async function cerrarSesion(redis: Redis, token: string): Promise<void> {
  const hash = hashToken(token);
  const s = await leerCruda(redis, hash);
  await eliminar(redis, hash, s?.usuarioId ?? null);
}

/** Borra todas las sesiones del usuario (cambio de contraseña, restablecimiento, baja de empresa). */
export async function cerrarSesionesDeUsuario(redis: Redis, usuarioId: string): Promise<void> {
  const clave = claveUsuario(usuarioId);
  const hashes = await redis.smembers(clave);
  const m = redis.multi();
  for (const h of hashes) m.del(claveSesion(h));
  m.del(clave);
  await m.exec();
}
