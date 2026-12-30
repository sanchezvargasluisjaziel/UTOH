import { sql, type Transaction } from 'kysely';
import type { BD } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { bitacora, etiquetaApartado, type ActorBitacora } from '../comun.js';
import { admiteDecimales, conflicto, invalido } from '../importaciones/validacion.js';
import type { CuerpoCambioSustancia, CuerpoSustancia, RespuestaSustancia } from './esquemas.js';

export const MENSAJE_SIN_SUSTANCIA = 'No se encontró la sustancia.';

type Apartado = '1' | '2' | '3';

// ─── Lectura ────────────────────────────────────────────────────────────────────────────────

interface FilaSustancia {
  id: string;
  apartado: Apartado;
  fraccion: string;
  nombre: string;
  pcg: number | null;
  pcg_confirmado: boolean;
  pcg_nota: string | null;
  refrigerante: string | null;
  tipo: 'equipo' | 'parte' | null;
  activo: boolean;
}

const COLUMNAS = sql`id, apartado, fraccion, nombre, pcg::float8 as pcg, pcg_confirmado, pcg_nota, refrigerante, tipo, activo`;

function aSalida(f: FilaSustancia): RespuestaSustancia {
  return {
    id: f.id,
    apartado: f.apartado,
    fraccion: f.fraccion,
    nombre: f.nombre,
    pcg: f.pcg,
    pcgConfirmado: f.pcg_confirmado,
    pcgNota: f.pcg_nota,
    refrigerante: f.refrigerante,
    tipo: f.tipo,
    activo: f.activo,
  };
}

async function sustanciaPorId(trx: Transaction<BD>, id: string): Promise<RespuestaSustancia> {
  const { rows } = await sql<FilaSustancia>`select ${COLUMNAS} from utoh.sustancias where id = ${id}::uuid`.execute(trx);
  return aSalida(rows[0] as FilaSustancia);
}

export interface FiltroSustancias {
  apartado?: Apartado | undefined;
  activas?: boolean | undefined;
  limite: number;
  desplazamiento: number;
}

/** El catálogo es común: cualquier sesión completa lo lee (sin seguridad por fila). */
export async function listarSustancias(trx: Transaction<BD>, f: FiltroSustancias): Promise<RespuestaSustancia[]> {
  const porApartado = f.apartado ? sql`and apartado = ${f.apartado}` : sql``;
  const porActivo = f.activas === undefined ? sql`` : sql`and activo = ${f.activas}`;
  const { rows } = await sql<FilaSustancia>`select ${COLUMNAS} from utoh.sustancias where true ${porApartado} ${porActivo}
    order by apartado, nombre, id limit ${f.limite} offset ${f.desplazamiento}`.execute(trx);
  return rows.map(aSalida);
}

// ─── Validación (validateSubstanceData, validators.js:208-221) ──────────────────────────────

interface DatosSustancia {
  nombre: string;
  fraccion: string;
  apartado: string;
  pcg: number | string | null;
  refrigerante: string;
}

const MAX_PCG = 100_000;

/** Los mensajes de validateSubstanceData, en su orden. excluirId deja fuera a la propia fila. */
async function validarSustancia(trx: Transaction<BD>, d: DatosSustancia, excluirId: string | null): Promise<void> {
  if (d.nombre.length < 2) throw invalido('El nombre es obligatorio (mínimo 2 caracteres).');
  if (d.nombre.length > 150) throw invalido('El nombre no puede exceder 150 caracteres.');
  if (d.apartado !== '1' && d.apartado !== '2' && d.apartado !== '3') throw invalido('Seleccione una clasificación válida.');
  if (!/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(d.fraccion)) throw invalido('La fracción arancelaria debe tener el formato 0000.00.00.00.');
  const { rows } = await sql`select 1 from utoh.sustancias where apartado = ${d.apartado} and lower(btrim(nombre)) = ${d.nombre.toLowerCase()}
    and (${excluirId}::uuid is null or id <> ${excluirId}::uuid)`.execute(trx);
  if (rows.length > 0) throw conflicto(`Ya existe "${d.nombre}" en "${etiquetaApartado(d.apartado)}".`);
  if (d.apartado !== '3' && d.pcg !== null && (typeof d.pcg !== 'number' || !Number.isFinite(d.pcg) || d.pcg <= 0)) {
    throw invalido('El factor TCO₂eq debe ser un número mayor a cero.');
  }
  // Los PCG reales no pasan de unos 25 000; el tope evita que cantidad × PCG desborde float8 en los saldos.
  if (d.apartado !== '3' && typeof d.pcg === 'number' && d.pcg > MAX_PCG) {
    throw invalido(`El factor TCO₂eq no puede ser mayor a ${MAX_PCG.toLocaleString('en-US')}.`);
  }
  if (d.apartado !== '3' && typeof d.pcg === 'number' && !admiteDecimales(d.pcg, 5)) throw invalido('El factor TCO₂eq admite máximo 5 decimales.');
  if (d.refrigerante.length > 100) throw invalido('El refrigerante no puede exceder 100 caracteres.');
}

const aNumeroONulo = (v: number | string | null | undefined): number | string | null => (v === undefined ? null : v);

// ─── Alta (handleAddSubstance, views/substances.js:92-115) ──────────────────────────────────

/**
 * confirmaPcg: quien captura puede confirmar el PCG (el jefe, decisión 2.9). Si no, el valor que
 * captura queda por confirmar hasta que el jefe use "Confirmar PCG" con su código.
 */
export async function crearSustancia(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  c: CuerpoSustancia,
  confirmaPcg: boolean,
  idPeticion: string,
): Promise<RespuestaSustancia> {
  const datos: DatosSustancia = {
    nombre: c.nombre.trim(),
    fraccion: c.fraccion.trim(),
    apartado: c.apartado,
    pcg: aNumeroONulo(c.pcg),
    refrigerante: (c.refrigerante ?? '').trim(),
  };
  await validarSustancia(trx, datos, null);
  // El equipo (apartado 3) no lleva factor, como en el frontend.
  const pcg = datos.apartado === '3' ? null : (datos.pcg as number | null);
  const { rows } = await sql<{ id: string }>`insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado, refrigerante)
    values (${datos.apartado}, ${datos.fraccion}, ${datos.nombre}, ${pcg}, ${confirmaPcg && pcg !== null}, ${datos.refrigerante === '' ? null : datos.refrigerante})
    returning id`.execute(trx);
  const id = (rows[0] as { id: string }).id;
  await bitacora(trx, actor, 'edicion', null, datos.apartado,
    `Agregó sustancia/equipo ${datos.nombre} (${datos.fraccion}) en "${etiquetaApartado(datos.apartado)}"${pcg === null ? '' : `; PCG ${pcg}`}`,
    { sustancia: id }, idPeticion);
  return sustanciaPorId(trx, id);
}

// ─── Cambio (modal de edición, modals/edit-delete.js:176-230) ───────────────────────────────

interface FilaBloqueada {
  apartado: Apartado;
  nombre: string;
  fraccion: string;
  pcg: number | null;
  refrigerante: string | null;
}

/**
 * Bloquea la fila (select … for update) y deja que `puedeEditar` revise el apartado actual de la
 * fila antes de tocar nada; el apartado nuevo lo revisa la misma función. 404 si no existe.
 */
export async function cambiarSustancia(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  id: string,
  c: CuerpoCambioSustancia,
  puedeEditar: (apartado: Apartado) => boolean,
  confirmaPcg: boolean,
  idPeticion: string,
): Promise<RespuestaSustancia> {
  const { rows: filas } = await sql<FilaBloqueada>`select apartado, nombre, fraccion, pcg::float8 as pcg, refrigerante from utoh.sustancias
    where id = ${id}::uuid for update`.execute(trx);
  const actual = filas[0];
  if (!actual) throw new ErrorNegocio(MENSAJE_SIN_SUSTANCIA, 404);
  if (!puedeEditar(actual.apartado)) throw new ErrorNegocio('No tienes permiso para esta acción.', 403);
  if (c.apartado !== undefined && (c.apartado === '1' || c.apartado === '2' || c.apartado === '3') && !puedeEditar(c.apartado)) {
    throw new ErrorNegocio('No tienes permiso para esta acción.', 403);
  }
  // Lo que el cuerpo no trae se queda como estaba; pcg: null lo quita.
  const datos: DatosSustancia = {
    nombre: c.nombre === undefined ? actual.nombre : c.nombre.trim(),
    fraccion: c.fraccion === undefined ? actual.fraccion : c.fraccion.trim(),
    apartado: c.apartado ?? actual.apartado,
    pcg: c.pcg === undefined ? actual.pcg : c.pcg,
    refrigerante: c.refrigerante === undefined ? (actual.refrigerante ?? '') : (c.refrigerante ?? '').trim(),
  };
  await validarSustancia(trx, datos, id);
  if (datos.apartado !== actual.apartado) {
    const { rows } = await sql<{ cuotas: number; asignaciones: number; importaciones: number }>`select
      (select count(*)::int from utoh.cuotas where sustancia_id = ${id}::uuid) as cuotas,
      (select count(*)::int from utoh.asignaciones where sustancia_id = ${id}::uuid) as asignaciones,
      (select count(*)::int from utoh.importaciones where sustancia_id = ${id}::uuid or gas_sustancia_id = ${id}::uuid) as importaciones`.execute(trx);
    const uso = rows[0] as { cuotas: number; asignaciones: number; importaciones: number };
    if (uso.cuotas > 0 || uso.asignaciones > 0 || uso.importaciones > 0) {
      throw conflicto(`"${actual.nombre}" ya tiene ${uso.cuotas} cuota(s), ${uso.asignaciones} asignación(es) y ${uso.importaciones} importación(es) registradas.`);
    }
  }
  const pcg = datos.apartado === '3' ? null : (datos.pcg as number | null);
  // Si el jefe captura a mano un factor distinto, lo confirma y quita la marca de pendiente (2.9).
  // Si lo cambia otro, el valor nuevo queda por confirmar: nadie más que el jefe lo confirma, ni
  // editándolo dos veces hasta volver al valor de antes.
  const cambioPcg = pcg !== actual.pcg;
  const confirmado = !cambioPcg ? sql`pcg_confirmado` : confirmaPcg && pcg !== null;
  const nota = cambioPcg && confirmaPcg && pcg !== null ? null : sql`pcg_nota`;
  const refrigerante = datos.refrigerante === '' ? null : datos.refrigerante;
  // Guardar sin cambiar nada no escribe ni deja movimiento.
  if (!cambioPcg && datos.nombre === actual.nombre && datos.fraccion === actual.fraccion && datos.apartado === actual.apartado && refrigerante === actual.refrigerante) {
    return sustanciaPorId(trx, id);
  }
  // El tipo (equipo o parte) solo existe en el apartado 3.
  await sql`update utoh.sustancias set apartado = ${datos.apartado}, tipo = case when ${datos.apartado}::text = '3' then tipo end, fraccion = ${datos.fraccion}, nombre = ${datos.nombre},
    pcg = ${pcg}, refrigerante = ${refrigerante},
    pcg_confirmado = ${confirmado}, pcg_nota = ${nota}
    where id = ${id}::uuid`.execute(trx);
  await bitacora(trx, actor, 'edicion', null, datos.apartado,
    `Editó sustancia/equipo ${datos.nombre} (${datos.fraccion}) en "${etiquetaApartado(datos.apartado)}"${
      cambioPcg ? `; PCG: de ${actual.pcg ?? 'sin dato'} a ${pcg ?? 'sin dato'}` : ''}`,
    { sustancia: id }, idPeticion);
  return sustanciaPorId(trx, id);
}

// ─── Confirmar el PCG (decisión 2.9: botón "Confirmar PCG" del jefe) ────────────────────────

export const MENSAJE_PCG_YA_CONFIRMADO = 'El PCG de esta sustancia ya está confirmado.';
export const MENSAJE_SIN_PCG = 'La sustancia no tiene PCG que confirmar. Captura el valor con "Editar".';

interface FilaPcg {
  apartado: Apartado;
  nombre: string;
  pcg: number | null;
  pcg_confirmado: boolean;
}

/**
 * Bloquea la sustancia (select … for update) y revisa que se pueda confirmar: 404 si no existe,
 * 409 si no tiene PCG o si ya está confirmado. La ruta lo llama antes de gastar el código del
 * segundo factor, así que un doble clic espera en la fila y recibe 409 sin quemar el código.
 */
export async function bloquearParaConfirmarPcg(trx: Transaction<BD>, id: string): Promise<FilaPcg> {
  const { rows } = await sql<FilaPcg>`select apartado, nombre, pcg::float8 as pcg, pcg_confirmado from utoh.sustancias
    where id = ${id}::uuid for update`.execute(trx);
  const fila = rows[0];
  if (!fila) throw new ErrorNegocio(MENSAJE_SIN_SUSTANCIA, 404);
  if (fila.pcg === null) throw conflicto(MENSAJE_SIN_PCG);
  if (fila.pcg_confirmado) throw conflicto(MENSAJE_PCG_YA_CONFIRMADO);
  return fila;
}

/** Marca el PCG como confirmado sin cambiar su valor, quita la nota de pendiente y deja la bitácora. */
export async function confirmarPcg(trx: Transaction<BD>, actor: ActorBitacora, id: string, idPeticion: string): Promise<RespuestaSustancia> {
  const fila = await bloquearParaConfirmarPcg(trx, id);
  await sql`update utoh.sustancias set pcg_confirmado = true, pcg_nota = null where id = ${id}::uuid`.execute(trx);
  await bitacora(trx, actor, 'edicion', null, fila.apartado,
    `Confirmó el PCG ${String(fila.pcg)} de ${fila.nombre} en "${etiquetaApartado(fila.apartado)}"`,
    { sustancia: id, pcg: String(fila.pcg) }, idPeticion);
  return sustanciaPorId(trx, id);
}

// ─── Años fiscales (validateYear, validators.js:223-228; handleAddYear) ─────────────────────

export async function listarAnios(trx: Transaction<BD>): Promise<{ anio: number }[]> {
  const { rows } = await sql<{ anio: number }>`select anio from utoh.anios_fiscales order by anio desc`.execute(trx);
  return rows;
}

export async function crearAnio(trx: Transaction<BD>, actor: ActorBitacora, anio: unknown, idPeticion: string): Promise<{ anio: number }> {
  if (typeof anio !== 'number' || !Number.isInteger(anio)) throw invalido('Capture un año válido.');
  if (anio < 2000 || anio > 2100) throw invalido('El año fiscal debe estar entre 2000 y 2100.');
  const { rows } = await sql<{ anio: number }>`insert into utoh.anios_fiscales (anio) values (${anio}) on conflict do nothing returning anio`.execute(trx);
  if (rows.length === 0) throw conflicto(`El Año Fiscal ${anio} ya existe.`);
  await bitacora(trx, actor, 'edicion', null, null, `Agregó Año Fiscal ${anio}`, { anio: String(anio) }, idPeticion);
  return { anio };
}
