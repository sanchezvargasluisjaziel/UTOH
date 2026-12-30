import { sql, type Transaction } from 'kysely';
import type { BD } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { bitacora, etiquetaApartado, type ActorBitacora } from '../comun.js';
import { admiteDecimales, conflicto, fmtCO2, fmtNum, invalido, MAX_CANTIDAD, centesimasArriba, round5 } from '../importaciones/validacion.js';
import type { CuerpoAsignacion, CuerpoCambioCuota, CuerpoCuota, RespuestaAsignacion, RespuestaCuota } from './esquemas.js';

export const MENSAJE_SIN_CUOTA = 'No se encontró la cuota.';
const MENSAJE_BAJA_EMPRESA_O_SUSTANCIA = 'La empresa o la sustancia están dadas de baja. Reactívelas primero.';
const MENSAJE_CUOTA_EN_BAJA = 'Ya existe una cuota dada de baja para esa empresa, sustancia y año. Reactívela en lugar de crear otra.';
const MENSAJE_CUOTA_REPETIDA = 'Ya existe una cuota para esa empresa, sustancia y año.';

// ─── Lectura de cuotas ──────────────────────────────────────────────────────────────────────

interface FilaCuota {
  id: string;
  empresa_id: string;
  empresa_nombre: string;
  sustancia_id: string;
  sustancia_nombre: string;
  anio: number;
  limite_tm: number;
  limite_tco2: number | null;
  activo: boolean;
  usado_tm: number;
  pendiente_tm: number;
  disponible_tm: number;
  usado_tco2: number | null;
  pendiente_tco2: number | null;
  disponible_tco2: number | null;
}

// Numéricos como float8; el saldo sale de utoh.saldo_cuota (misma fórmula que getQuotaBalance).
const COLUMNAS_CUOTA = sql`c.id, c.empresa_id, e.nombre as empresa_nombre, c.sustancia_id, s.nombre as sustancia_nombre, c.anio,
  c.limite_tm::float8 as limite_tm, c.limite_tco2::float8 as limite_tco2, c.activo,
  sa.usado_tm::float8 as usado_tm, sa.pendiente_tm::float8 as pendiente_tm, sa.disponible_tm::float8 as disponible_tm,
  sa.usado_tco2::float8 as usado_tco2, sa.pendiente_tco2::float8 as pendiente_tco2, sa.disponible_tco2::float8 as disponible_tco2`;
const DESDE_CUOTA = sql`utoh.cuotas c join utoh.empresas e on e.id = c.empresa_id join utoh.sustancias s on s.id = c.sustancia_id
  cross join lateral utoh.saldo_cuota(c.empresa_id, c.sustancia_id, c.anio) sa`;

function cuotaASalida(f: FilaCuota): RespuestaCuota {
  return {
    id: f.id,
    empresaId: f.empresa_id,
    empresaNombre: f.empresa_nombre,
    sustanciaId: f.sustancia_id,
    sustanciaNombre: f.sustancia_nombre,
    anio: f.anio,
    limiteTm: f.limite_tm,
    limiteTco2: f.limite_tco2,
    activo: f.activo,
    saldo: {
      usadoTm: f.usado_tm,
      pendienteTm: f.pendiente_tm,
      disponibleTm: f.disponible_tm,
      usadoTco2: f.usado_tco2,
      pendienteTco2: f.pendiente_tco2,
      disponibleTco2: f.disponible_tco2,
    },
  };
}

async function cuotaPorId(trx: Transaction<BD>, id: string): Promise<RespuestaCuota> {
  const { rows } = await sql<FilaCuota>`select ${COLUMNAS_CUOTA} from ${DESDE_CUOTA} where c.id = ${id}::uuid`.execute(trx);
  return cuotaASalida(rows[0] as FilaCuota);
}

export interface FiltroCuotas {
  empresa?: string | undefined;
  anio?: number | undefined;
  limite: number;
  desplazamiento: number;
}

/** Lo que la seguridad por fila deje ver a quien llama (admin2 y admin3 no ven cuotas). */
export async function listarCuotas(trx: Transaction<BD>, f: FiltroCuotas): Promise<RespuestaCuota[]> {
  const porEmpresa = f.empresa ? sql`and c.empresa_id = ${f.empresa}::uuid` : sql``;
  const porAnio = f.anio === undefined ? sql`` : sql`and c.anio = ${f.anio}`;
  const { rows } = await sql<FilaCuota>`select ${COLUMNAS_CUOTA} from ${DESDE_CUOTA}
    where true ${porEmpresa} ${porAnio}
    order by e.nombre, s.nombre, c.anio desc, c.id limit ${f.limite} offset ${f.desplazamiento}`.execute(trx);
  return rows.map(cuotaASalida);
}

// ─── Validación de cuotas (validateQuotaData, validators.js:169-185) ────────────────────────

/** Number(...) del frontend: una cadena vacía o con texto no es número. */
function aNumero(v: number | string): number {
  return typeof v === 'string' ? (v.trim() === '' ? Number.NaN : Number(v)) : v;
}

interface DatosLimites {
  empresaId: string;
  sustanciaId: string;
  anio: number;
  limiteTm: number | string;
  limiteTco2?: number | string | null | undefined;
}

interface Limites {
  tm: number;
  tco2: number | null;
}

interface FilaSaldoCuota {
  usado_tm: number;
  pendiente_tm: number;
  usado_tco2: number | null;
  pendiente_tco2: number | null;
}

/** Los mensajes de validateQuotaData sobre el límite, en su orden, con lo ya aprobado y pendiente. */
const MAX_LIMITE_TCO2 = 9_999_999_999.99;

async function validarLimites(trx: Transaction<BD>, d: DatosLimites): Promise<Limites> {
  const tm = aNumero(d.limiteTm);
  if (!Number.isFinite(tm)) throw invalido('Capture una cuota numérica en toneladas.');
  if (tm < 0) throw invalido('La cuota no puede ser negativa.');
  if (tm > MAX_CANTIDAD) throw invalido(`La cuota no puede exceder ${MAX_CANTIDAD.toLocaleString('en-US')} TM.`);
  if (!admiteDecimales(tm, 2)) throw invalido('La cuota admite máximo 2 decimales.');
  let tco2: number | null = null;
  if (d.limiteTco2 !== null && d.limiteTco2 !== undefined) {
    tco2 = aNumero(d.limiteTco2);
    if (!Number.isFinite(tco2) || tco2 < 0) throw invalido('La cuota en TCO₂eq debe ser un número mayor o igual a cero.');
    // La columna es numeric(14,2): más arriba la base desbordaría.
    if (tco2 > MAX_LIMITE_TCO2) throw invalido(`La cuota en TCO₂eq no puede exceder ${MAX_LIMITE_TCO2.toLocaleString('en-US', { minimumFractionDigits: 2 })}.`);
    if (!admiteDecimales(tco2, 2)) throw invalido('La cuota en TCO₂eq admite máximo 2 decimales.');
  }
  const { rows } = await sql<FilaSaldoCuota>`select usado_tm::float8 as usado_tm, pendiente_tm::float8 as pendiente_tm,
    usado_tco2::float8 as usado_tco2, pendiente_tco2::float8 as pendiente_tco2
    from utoh.saldo_cuota(${d.empresaId}::uuid, ${d.sustanciaId}::uuid, ${d.anio}::int)`.execute(trx);
  const bal = rows[0] as FilaSaldoCuota;
  const comprometidoTm = round5(bal.usado_tm + bal.pendiente_tm);
  if (tm < comprometidoTm - 1e-9) {
    throw conflicto(`La cuota (${fmtNum(tm)} TM) no puede ser menor a lo ya importado o solicitado (${fmtNum(comprometidoTm)} TM).`);
  }
  if (tco2 !== null && bal.usado_tco2 !== null) {
    const comprometidoCo2 = centesimasArriba(bal.usado_tco2 + (bal.pendiente_tco2 ?? 0));
    if (tco2 < comprometidoCo2 - 1e-9) {
      throw conflicto(`La cuota en TCO₂eq no puede ser menor a lo ya importado o solicitado (${fmtCO2(comprometidoCo2)}).`);
    }
  }
  // Sin límite propio, el de TCO₂eq es toneladas × PCG vigente. Lo aprobado conserva el PCG con el que se
  // aprobó, así que si el PCG bajó puede no alcanzar: la base lo rechaza (validar_cuota_cambio) y aquí se
  // explica. Se calcula en la base para comparar con los mismos decimales.
  if (tco2 === null && bal.usado_tco2 !== null) {
    const { rows: autos } = await sql<{ pcg: number; limite: number; comprometido: number }>`
      select s.pcg::float8 as pcg, (${String(tm)}::numeric * s.pcg)::float8 as limite, (b.usado_tco2 + b.pendiente_tco2)::float8 as comprometido
      from utoh.sustancias s, utoh.saldo_cuota(${d.empresaId}::uuid, ${d.sustanciaId}::uuid, ${d.anio}::int) b
      where s.id = ${d.sustanciaId}::uuid and ${String(tm)}::numeric * s.pcg < b.usado_tco2 + b.pendiente_tco2`.execute(trx);
    const a = autos[0];
    if (a) {
      throw conflicto(`Con el PCG actual (${a.pcg}), ${fmtNum(tm)} TM equivalen a ${fmtCO2(a.limite)}, menos de lo ya importado o solicitado (${fmtCO2(centesimasArriba(a.comprometido))}). Suba más la cuota o capture el límite en TCO₂eq.`);
    }
  }
  return { tm, tco2 };
}

/** Límite de TCO₂eq para la bitácora; sin uno propio se calcula solo (toneladas × PCG). */
const textoLimiteCo2 = (v: number | null): string => (v === null ? 'automático' : fmtCO2(v));

interface Nombres {
  empresa: string;
  empresaActiva: boolean;
  sustancia: string;
  sustanciaActiva: boolean;
}

// ─── Alta y cambio de cuotas (saveQuotaToDB, db.js:7-49) ────────────────────────────────────

/** Alta de una cuota del apartado 1. */
export async function crearCuota(trx: Transaction<BD>, actor: ActorBitacora, c: CuerpoCuota, idPeticion: string): Promise<RespuestaCuota> {
  const { rows: empresas } = await sql<{ nombre: string; activo: boolean }>`select nombre, activo from utoh.empresas where id = ${c.empresaId}::uuid`.execute(trx);
  const empresa = empresas[0];
  if (!empresa) throw invalido('Seleccione una empresa registrada.');
  const { rows: sustancias } = await sql<{ nombre: string; activo: boolean }>`select nombre, activo from utoh.sustancias
    where id = ${c.sustanciaId}::uuid and apartado = '1'`.execute(trx);
  const sustancia = sustancias[0];
  if (!sustancia) throw invalido('Seleccione una sustancia regulada sujeta a cuota.');
  const limites = await validarLimites(trx, c);
  if (!empresa.activo || !sustancia.activo) throw conflicto(MENSAJE_BAJA_EMPRESA_O_SUSTANCIA);
  const { rows: existentes } = await sql<{ activo: boolean }>`select activo from utoh.cuotas
    where empresa_id = ${c.empresaId}::uuid and sustancia_id = ${c.sustanciaId}::uuid and anio = ${c.anio}`.execute(trx);
  if (existentes[0]) throw conflicto(existentes[0].activo ? MENSAJE_CUOTA_REPETIDA : MENSAJE_CUOTA_EN_BAJA);
  // Un año fiscal nuevo se agrega al catálogo, como hace el frontend.
  await sql`insert into utoh.anios_fiscales (anio) values (${c.anio}) on conflict do nothing`.execute(trx);
  const { rows } = await sql<{ id: string }>`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2)
    values (${c.empresaId}::uuid, ${c.sustanciaId}::uuid, ${c.anio}, ${limites.tm}, ${limites.tco2}) returning id`.execute(trx);
  const id = (rows[0] as { id: string }).id;
  await bitacora(trx, actor, 'cuota', c.empresaId, '1',
    `Asignó nueva cuota a ${empresa.nombre}: ${limites.tm} Ton de ${sustancia.nombre} (AF ${c.anio})${limites.tco2 === null ? '' : `; límite de TCO₂eq: ${textoLimiteCo2(limites.tco2)}`}`,
    { anio: String(c.anio), cuota: id }, idPeticion);
  return cuotaPorId(trx, id);
}

interface FilaCuotaBloqueada {
  empresa_id: string;
  sustancia_id: string;
  anio: number;
  activo: boolean;
  limite_tm: number;
  limite_tco2: number | null;
}

/**
 * Bloquea la fila de la cuota (select … for update) antes de validar: una aprobación concurrente
 * espera aquí y, como el cambio ve lo ya confirmado, nunca baja el límite de lo aprobado.
 * 404 si no existe o la seguridad por fila no la deja ver. Si el cuerpo omite limiteTco2 se conserva el
 * guardado; con null explícito se borra.
 */
export async function cambiarCuota(trx: Transaction<BD>, actor: ActorBitacora, id: string, c: CuerpoCambioCuota, idPeticion: string): Promise<RespuestaCuota> {
  const { rows: filas } = await sql<FilaCuotaBloqueada>`select empresa_id, sustancia_id, anio, activo, limite_tm::float8 as limite_tm, limite_tco2::float8 as limite_tco2 from utoh.cuotas
    where id = ${id}::uuid for update`.execute(trx);
  const cuota = filas[0];
  if (!cuota) throw new ErrorNegocio(MENSAJE_SIN_CUOTA, 404);
  const { rows: nombres } = await sql<{ empresa: string; empresa_activa: boolean; sustancia: string; sustancia_activa: boolean }>`
    select e.nombre as empresa, e.activo as empresa_activa, s.nombre as sustancia, s.activo as sustancia_activa
    from utoh.empresas e, utoh.sustancias s where e.id = ${cuota.empresa_id}::uuid and s.id = ${cuota.sustancia_id}::uuid`.execute(trx);
  const n = nombres[0] as { empresa: string; empresa_activa: boolean; sustancia: string; sustancia_activa: boolean };
  const datos: Nombres = { empresa: n.empresa, empresaActiva: n.empresa_activa, sustancia: n.sustancia, sustanciaActiva: n.sustancia_activa };
  const limites = await validarLimites(trx, { empresaId: cuota.empresa_id, sustanciaId: cuota.sustancia_id, anio: cuota.anio, limiteTm: c.limiteTm,
    // Omitido conserva el límite guardado; null explícito lo borra.
    limiteTco2: c.limiteTco2 === undefined ? cuota.limite_tco2 : c.limiteTco2 });
  if (!datos.empresaActiva || !datos.sustanciaActiva) throw conflicto(MENSAJE_BAJA_EMPRESA_O_SUSTANCIA);
  if (!cuota.activo) throw conflicto(MENSAJE_CUOTA_EN_BAJA);
  // Guardar la misma cuota no escribe ni deja movimiento.
  if (limites.tm === cuota.limite_tm && limites.tco2 === cuota.limite_tco2) return cuotaPorId(trx, id);
  await sql`update utoh.cuotas set limite_tm = ${limites.tm}, limite_tco2 = ${limites.tco2} where id = ${id}::uuid`.execute(trx);
  const cambioCo2 = limites.tco2 === cuota.limite_tco2 ? '' : `; límite de TCO₂eq: de ${textoLimiteCo2(cuota.limite_tco2)} a ${textoLimiteCo2(limites.tco2)}`;
  await bitacora(trx, actor, 'cuota', cuota.empresa_id, '1',
    `Actualizó cuota de ${datos.empresa} (${datos.sustancia}) a ${limites.tm} Ton en AF ${cuota.anio}${cambioCo2}`,
    { anio: String(cuota.anio), cuota: id }, idPeticion);
  return cuotaPorId(trx, id);
}

// ─── Asignaciones (validateAssignmentData, validators.js:188-205; saveAssignmentToDB, db.js:50-65) ──

interface FilaAsignacion {
  id: string;
  empresa_id: string;
  empresa_nombre: string;
  apartado: '2' | '3';
  sustancia_id: string;
  sustancia_nombre: string;
  activo: boolean;
}

const COLUMNAS_ASIGNACION = sql`a.id, a.empresa_id, e.nombre as empresa_nombre, a.apartado, a.sustancia_id, s.nombre as sustancia_nombre, a.activo`;
const DESDE_ASIGNACION = sql`utoh.asignaciones a join utoh.empresas e on e.id = a.empresa_id join utoh.sustancias s on s.id = a.sustancia_id`;

function asignacionASalida(f: FilaAsignacion): RespuestaAsignacion {
  return {
    id: f.id,
    empresaId: f.empresa_id,
    empresaNombre: f.empresa_nombre,
    apartado: f.apartado,
    sustanciaId: f.sustancia_id,
    sustanciaNombre: f.sustancia_nombre,
    activo: f.activo,
  };
}

export interface FiltroAsignaciones {
  empresa?: string | undefined;
  apartado?: '1' | '2' | '3' | undefined;
  limite: number;
  desplazamiento: number;
}

/** Lo que la seguridad por fila deje ver a quien llama (cada admin, las de su apartado). */
export async function listarAsignaciones(trx: Transaction<BD>, f: FiltroAsignaciones): Promise<RespuestaAsignacion[]> {
  const porEmpresa = f.empresa ? sql`and a.empresa_id = ${f.empresa}::uuid` : sql``;
  const porApartado = f.apartado ? sql`and a.apartado = ${f.apartado}` : sql``;
  const { rows } = await sql<FilaAsignacion>`select ${COLUMNAS_ASIGNACION} from ${DESDE_ASIGNACION}
    where true ${porEmpresa} ${porApartado}
    order by e.nombre, a.apartado, s.nombre, a.id limit ${f.limite} offset ${f.desplazamiento}`.execute(trx);
  return rows.map(asignacionASalida);
}

/** Alta de una asignación a un apartado sin cuota (2) o de equipos (3). */
export async function crearAsignacion(trx: Transaction<BD>, actor: ActorBitacora, c: CuerpoAsignacion, idPeticion: string): Promise<RespuestaAsignacion> {
  const { rows: empresas } = await sql<{ nombre: string; activo: boolean }>`select nombre, activo from utoh.empresas where id = ${c.empresaId}::uuid`.execute(trx);
  const empresa = empresas[0];
  if (!empresa) throw invalido('Seleccione una empresa registrada.');
  if (c.apartado !== '2' && c.apartado !== '3') throw invalido('Seleccione un apartado sin cuota o de equipos.');
  const { rows: sustancias } = await sql<{ nombre: string; activo: boolean }>`select nombre, activo from utoh.sustancias
    where id = ${c.sustanciaId}::uuid and apartado = ${c.apartado}`.execute(trx);
  const sustancia = sustancias[0];
  if (!sustancia) throw invalido(c.apartado === '3' ? 'Seleccione un equipo del catálogo.' : 'Seleccione una sustancia del catálogo.');
  if (!empresa.activo) throw invalido('La empresa está dada de baja.');
  if (!sustancia.activo) throw invalido(`"${sustancia.nombre}" está dada de baja en el catálogo.`);
  const { rows: existentes } = await sql<{ activo: boolean }>`select activo from utoh.asignaciones
    where empresa_id = ${c.empresaId}::uuid and apartado = ${c.apartado} and sustancia_id = ${c.sustanciaId}::uuid`.execute(trx);
  if (existentes[0]) {
    throw conflicto(existentes[0].activo
      ? `"${empresa.nombre}" ya está asignada a "${sustancia.nombre}" en "${etiquetaApartado(c.apartado)}".`
      : `"${empresa.nombre}" tiene esa asignación dada de baja. Reactívela en lugar de crear otra.`);
  }
  const { rows } = await sql<{ id: string }>`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id)
    values (${c.empresaId}::uuid, ${c.apartado}, ${c.sustanciaId}::uuid) returning id`.execute(trx);
  const id = (rows[0] as { id: string }).id;
  await bitacora(trx, actor, 'asignacion', c.empresaId, c.apartado,
    `Asignó a ${empresa.nombre} en "${etiquetaApartado(c.apartado)}": ${sustancia.nombre}`,
    { apartado: c.apartado, asignacion: id }, idPeticion);
  const { rows: salida } = await sql<FilaAsignacion>`select ${COLUMNAS_ASIGNACION} from ${DESDE_ASIGNACION} where a.id = ${id}::uuid`.execute(trx);
  return asignacionASalida(salida[0] as FilaAsignacion);
}
