import { randomBytes } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { hashContrasena } from '../../auth/contrasenas.js';
import type { BD, RolUsuario } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { bitacora, type ActorBitacora } from '../comun.js';

export const MENSAJE_SIN_PERMISO = 'No tienes permiso para esta acción.';
const MENSAJE_NO_ENCONTRADO = 'No se encontró el usuario.';

const TABLAS = ['bitacora', 'resoluciones', 'bajas'] as const;

// Quién restablece a quién (spec §7). Nadie, desde la API, restablece al jefe.
const PUEDE_RESTABLECER: ReadonlyMap<RolUsuario, readonly RolUsuario[]> = new Map<RolUsuario, readonly RolUsuario[]>([
  ['ing', ['empresa', 'admin1', 'admin2', 'admin3']],
  ['jefe', ['admin1', 'admin2', 'admin3', 'ing']],
]);

export interface Actor extends ActorBitacora {
  rol: RolUsuario;
}

export interface InformeCadenas {
  tablas: { tabla: (typeof TABLAS)[number]; problemas: { n: number | null; id: string | null; problema: 'cabeza' | 'hash_anterior' | 'contenido' }[] }[];
}

/**
 * Verifica las tres cadenas con la función de la base (verificar_cadena exige jefe, ing o sistema).
 * Recorre todas las filas, así que con los años puede pasar de los 10 s del pool: solo en esta
 * transacción el límite sube a 2 min.
 */
export async function verificarCadenas(trx: Transaction<BD>): Promise<InformeCadenas> {
  await sql`set local statement_timeout = '120s'`.execute(trx);
  const tablas: InformeCadenas['tablas'] = [];
  for (const tabla of TABLAS) {
    const { rows } = await sql<{ n: string | null; id: string | null; problema: 'cabeza' | 'hash_anterior' | 'contenido' }>`
      select n::text as n, id, problema from utoh.verificar_cadena(${tabla})`.execute(trx);
    tablas.push({ tabla, problemas: rows.map((f) => ({ n: f.n === null ? null : Number(f.n), id: f.id, problema: f.problema })) });
  }
  return { tablas };
}

/** 16 caracteres base64url (12 bytes aleatorios, sin relleno). */
export function generarTemporal(): string {
  return randomBytes(12).toString('base64url');
}

interface Objetivo {
  id: string;
  usuario: string;
  rol: RolUsuario;
  empresa_id: string | null;
}

/** Aplica la matriz del spec §7 y bloquea la fila del usuario. 403 si no puede, 404 si no existe. */
export async function objetivoPermitido(trx: Transaction<BD>, actor: Actor, id: string): Promise<Objetivo> {
  const permitidos = PUEDE_RESTABLECER.get(actor.rol);
  // Un rol sin facultad ni siquiera ve usuarios ajenos: se rechaza antes de buscar.
  if (permitidos === undefined) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  const { rows } = await sql<Objetivo>`select id, usuario::text as usuario, rol, empresa_id from utoh.usuarios where id = ${id}::uuid for no key update`.execute(trx);
  const objetivo = rows[0];
  if (!objetivo) throw new ErrorNegocio(MENSAJE_NO_ENCONTRADO, 404);
  if (objetivo.id === actor.usuarioId || !permitidos.includes(objetivo.rol)) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  return objetivo;
}

/** Nunca lleva la contraseña temporal. */
const detalleDe = (o: Objetivo): Record<string, string> => ({ usuario: o.usuario, objetivoId: o.id, rol: o.rol });

export async function restablecerContrasena(trx: Transaction<BD>, actor: Actor, id: string, idPeticion: string): Promise<{ temporal: string; usuarioId: string }> {
  const objetivo = await objetivoPermitido(trx, actor, id);
  const temporal = generarTemporal();
  const hash = await hashContrasena(temporal);
  await sql`update utoh.usuarios set hash_contrasena = ${hash}, debe_cambiar_contrasena = true where id = ${objetivo.id}::uuid`.execute(trx);
  await bitacora(trx, actor, 'seguridad', objetivo.empresa_id, null, `Restableció la contraseña de ${objetivo.usuario}`, detalleDe(objetivo), idPeticion);
  return { temporal, usuarioId: objetivo.id };
}

export async function restablecerTotp(trx: Transaction<BD>, actor: Actor, id: string, idPeticion: string): Promise<{ usuarioId: string }> {
  const objetivo = await objetivoPermitido(trx, actor, id);
  // La base repite la matriz (totp_restablecer, 0005).
  await sql`select utoh.totp_restablecer(${objetivo.id}::uuid)`.execute(trx);
  await bitacora(trx, actor, 'seguridad', objetivo.empresa_id, null, `Restableció el segundo factor de ${objetivo.usuario}`, detalleDe(objetivo), idPeticion);
  return { usuarioId: objetivo.id };
}

export interface UsuarioRestablecible {
  id: string;
  usuario: string;
  rol: RolUsuario;
  empresaNombre: string | null;
  activo: boolean;
}

/** Usuarios que el actor puede restablecer (misma matriz que objetivoPermitido). Sin hashes ni secretos. */
export async function listarUsuariosRestablecibles(trx: Transaction<BD>, actor: Actor): Promise<UsuarioRestablecible[]> {
  const permitidos = PUEDE_RESTABLECER.get(actor.rol);
  if (permitidos === undefined) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  const { rows } = await sql<{ id: string; usuario: string; rol: RolUsuario; empresa_nombre: string | null; activo: boolean }>`
    select u.id, u.usuario::text as usuario, u.rol, e.nombre as empresa_nombre, u.activo
    from utoh.usuarios u left join utoh.empresas e on e.id = u.empresa_id
    where u.rol = any(${sql.val([...permitidos])}::text[]) and u.id <> ${actor.usuarioId}::uuid
    order by u.rol, u.usuario`.execute(trx);
  return rows.map((f) => ({ id: f.id, usuario: f.usuario, rol: f.rol, empresaNombre: f.empresa_nombre, activo: f.activo }));
}
