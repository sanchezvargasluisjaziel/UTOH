import { randomInt } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { expect } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { dbComo } from './ayuda.js';

const CTX: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const REVERTIR = new Error('revertir');

// Cada prueba corre en una transacción que siempre se revierte.
export async function enTx(fn: (trx: Transaction<BD>) => Promise<void>): Promise<void> {
  try {
    await conContexto(dbComo('dueno'), CTX, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

// Espera que la consulta falle con el código de Postgres dado, sin abortar la transacción.
export async function falla(trx: Transaction<BD>, codigo: string, consulta: ReturnType<typeof sql>, nombre?: string, mensaje?: string): Promise<void> {
  await sql`savepoint antes`.execute(trx);
  let error: { code?: string; constraint?: string; message?: string } | undefined;
  try {
    await consulta.execute(trx);
  } catch (e) {
    error = e as { code?: string; constraint?: string; message?: string };
  }
  await sql`rollback to savepoint antes`.execute(trx);
  expect(error, 'se esperaba un error').toBeDefined();
  expect(error?.code).toBe(codigo);
  if (nombre) expect(error?.constraint).toBe(nombre);
  if (mensaje) expect(error?.message).toContain(mensaje);
}

// Base aleatoria por proceso: dos archivos de prueba no generan las mismas secuencias de RTN ni de
// folios (los que confirman datos chocarían con los que otros revierten). Cabe en los 6 dígitos.
let contador = randomInt(0, 900_000);
export function siguiente(): number {
  contador += 1;
  return contador;
}

export async function empresa(trx: Transaction<BD>, nombre: string): Promise<string> {
  const rtn = `0801-2001-${String(siguiente()).padStart(6, '0')}`;
  const { rows } = await sql<{ id: string }>`insert into utoh.empresas (nombre, rtn, estado) values (${nombre}, ${rtn}, 'activa') returning id`.execute(trx);
  return rows[0]?.id as string;
}

export async function sustancia(trx: Transaction<BD>, apartado: string, nombre: string, pcg: number | null = null): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into utoh.sustancias (apartado, nombre, fraccion, pcg) values (${apartado}, ${nombre}, '2903.39.10.00', ${pcg}) returning id`.execute(trx);
  return rows[0]?.id as string;
}

export async function usuario(trx: Transaction<BD>, rol = 'jefe'): Promise<string> {
  // El personal lleva segundo factor obligatorio (CHECK usuarios_mfa_personal).
  const { rows } = await sql<{ id: string }>`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa)
    values (${`u${siguiente()}`}, 'h', ${rol}, ${rol !== 'empresa'}) returning id`.execute(trx);
  return rows[0]?.id as string;
}

// Folios inventados: solo sirven con el contexto sistema de enTx (la base no revisa el folio con
// sistema, 0020) y en transacciones que se revierten. Con otro contexto, el folio debe pedirse a
// siguiente_numero en la misma transacción.
export function folioImp(apartado = '1', anio = 2026): string {
  return `SOL-IMP-${anio}-M${apartado}-${String(siguiente()).padStart(6, '0')}`;
}

export function folioReg(anio = 2026): string {
  return `SOL-REG-${anio}-${String(siguiente()).padStart(6, '0')}`;
}

interface DatosImportacion {
  empresaId: string;
  sustanciaId: string;
  apartado?: string;
  cantidad?: number | string;
  fechaOrden?: string;
  fechaLlegada?: string | null;
  folio?: string;
  sinCuota?: boolean;
}

// Cuota (apartado 1) con el límite máximo para esa empresa, sustancia y año, si aún no hay una.
// Las pruebas que miden la cuota crean la suya antes y esta no la toca.
export async function cuotaAmplia(trx: Transaction<BD>, empresaId: string, sustanciaId: string, anio: number): Promise<void> {
  await sql`insert into utoh.anios_fiscales (anio) values (${anio}) on conflict do nothing`.execute(trx);
  await sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${empresaId}, ${sustanciaId}, ${anio}, 10000000)
    on conflict (empresa_id, sustancia_id, anio) do nothing`.execute(trx);
}

// Inserta una importación pendiente de apartado 1 o 2 (sin datos de equipo). En el apartado 1
// asegura una cuota amplia (la base exige cuota), salvo con sinCuota.
export async function importacion(trx: Transaction<BD>, d: DatosImportacion): Promise<string> {
  const apartado = d.apartado ?? '1';
  if (apartado === '1' && !d.sinCuota) {
    const { rows: anio } = await sql<{ a: number }>`select utoh.anio_fiscal(${d.fechaOrden ?? '2026-06-15'}::date) as a`.execute(trx);
    await cuotaAmplia(trx, d.empresaId, d.sustanciaId, anio[0]?.a as number);
  }
  const { rows } = await sql<{ id: string }>`insert into utoh.importaciones
    (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, fecha_llegada)
    values (${d.folio ?? folioImp(apartado)}, ${d.empresaId}, ${apartado}, ${d.sustanciaId}, '2903.39.10.00',
      ${d.cantidad ?? 10}, ${d.fechaOrden ?? '2026-06-15'}, ${d.fechaLlegada ?? null}) returning id`.execute(trx);
  return rows[0]?.id as string;
}

// Aprueba una importación pendiente con folio UTOH y código únicos.
export async function aprobar(trx: Transaction<BD>, id: string, pcg: number | null = null, tco2: number | null = null): Promise<void> {
  const n = siguiente();
  await sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), folio_utoh = ${`UTOH-${n}`},
    codigo_autorizacion = ${`COD-${n}`}, pcg_aplicado = ${pcg}, tco2 = ${tco2} where id = ${id}`.execute(trx);
}

export async function estadoDe(trx: Transaction<BD>, id: string, estado: 'rechazada' | 'cancelada'): Promise<void> {
  await sql`update utoh.importaciones set estado = ${estado}, resuelta_en = now() where id = ${id}`.execute(trx);
}

export async function anular(trx: Transaction<BD>, id: string, por: string): Promise<void> {
  await sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), anulada_por = ${por}, motivo_anulacion = 'error de captura' where id = ${id}`.execute(trx);
}
