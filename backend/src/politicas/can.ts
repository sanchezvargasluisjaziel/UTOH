import { sql, type Transaction } from 'kysely';
import type { Apartado, BD, RolUsuario } from '../db/tipos.js';

export type Capacidad =
  | 'decide'
  | 'review'
  | 'viewRequests'
  | 'viewModule'
  | 'editCatalog'
  | 'editQuotas'
  | 'editCompanies'
  | 'editYears'
  | 'viewAudit'
  | 'export'
  | 'techTools'
  | 'requestImport'
  | 'annul';

export interface UsuarioPermisos {
  rol: RolUsuario;
  /** Solo cuenta para empresas: los apartados con solicitud de registro aprobada. */
  apartadosAprobados?: readonly Apartado[];
}

const TODAS: ReadonlySet<string> = new Set<Capacidad>([
  'decide', 'review', 'viewRequests', 'viewModule', 'editCatalog', 'editQuotas', 'editCompanies',
  'editYears', 'viewAudit', 'export', 'techTools', 'requestImport', 'annul',
]);
const JEFE_NEGADAS: ReadonlySet<Capacidad> = new Set<Capacidad>(['review', 'techTools', 'requestImport']);
const ADMIN_POR_APARTADO: ReadonlySet<Capacidad> = new Set<Capacidad>(['viewRequests', 'review', 'viewModule', 'editCatalog', 'editQuotas', 'viewAudit', 'export']);
const ADMIN_SIN_APARTADO: ReadonlySet<Capacidad> = new Set<Capacidad>(['viewRequests', 'review', 'viewAudit', 'export']);
const ING: ReadonlySet<Capacidad> = new Set<Capacidad>(['viewModule', 'viewAudit', 'export', 'techTools']);
const APARTADO_DE_ADMIN: ReadonlyMap<RolUsuario, Apartado> = new Map<RolUsuario, Apartado>([['admin1', '1'], ['admin2', '2'], ['admin3', '3']]);

/** Traducción literal de window.can (js/core/permissions.js). */
export function can(usuario: UsuarioPermisos, capacidad: Capacidad, apartado?: Apartado | null): boolean {
  if (!TODAS.has(capacidad)) return false;
  const { rol } = usuario;
  if (rol === 'jefe') return !JEFE_NEGADAS.has(capacidad);
  const propio = APARTADO_DE_ADMIN.get(rol);
  if (propio !== undefined) {
    if (!ADMIN_POR_APARTADO.has(capacidad)) return false;
    if (apartado === undefined || apartado === null) return ADMIN_SIN_APARTADO.has(capacidad);
    return apartado === propio;
  }
  if (rol === 'ing') return ING.has(capacidad);
  if (rol === 'empresa') {
    if (capacidad !== 'viewModule' && capacidad !== 'requestImport') return false;
    if (apartado === undefined || apartado === null) return false;
    return (usuario.apartadosAprobados ?? []).includes(apartado);
  }
  return false;
}

/** Apartados con solicitud de registro aprobada de la empresa, ordenados y sin repetir. */
export async function apartadosAprobados(trx: Transaction<BD>, empresaId: string): Promise<Apartado[]> {
  const { rows } = await sql<{ apartado: Apartado }>`select distinct apartado from utoh.solicitudes_registro
    where empresa_id = ${empresaId}::uuid and estado = 'aprobada' order by apartado`.execute(trx);
  return rows.map((r) => r.apartado);
}
