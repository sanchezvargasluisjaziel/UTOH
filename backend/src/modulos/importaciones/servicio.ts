import { randomBytes, randomInt } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Apartado, BD } from '../../db/tipos.js';
import type { Firmador } from '../../firma/firmador.js';
import { anulacionDe, COLUMNAS_RESOLUCION, resolucionDe, unionResoluciones, type FilaResolucion } from '../../firma/lectura.js';
import { registrarResolucion } from '../../firma/resoluciones.js';
import { ErrorNegocio } from '../../http/errores.js';
import { bitacora, etiquetaApartado, type ActorBitacora } from '../comun.js';
import type { CuerpoSolicitud, RespuestaImportacion } from './esquemas.js';
import {
  conflicto,
  errorDeCuota,
  invalido,
  validarDescripcion,
  validarEquipo,
  validarFechasYCantidad,
  vigenciaDe,
  type Equipo,
  type GasEncontrado,
  type Saldo,
} from './validacion.js';

export const MENSAJE_SIN_IMPORTACION = 'No se encontró la solicitud.';
export const MENSAJE_SIN_IMPORTACION_APROBADA = 'No se encontró la importación.';
export const MENSAJE_SIN_PERMISO_ACCION = 'No tienes permiso para esta acción.';
export const MENSAJE_YA_NO_PENDIENTE = 'La solicitud ya no está pendiente.';
export const MENSAJE_SOLO_APROBADA = 'Solo se puede anular una importación aprobada.';
const MENSAJE_SOLO_PENDIENTE = 'Solo se puede cancelar una solicitud pendiente.';
const MENSAJE_CUOTA_AGOTADA = 'La cantidad supera la cuota restante. Intenta de nuevo.';
const MENSAJE_SIN_FOLIO = 'No se pudo asignar el folio de la importación. Intenta de nuevo.';
const MAX_MOTIVO = 500;
const MAX_INTENTOS_FOLIO = 5;

// ─── Lectura ────────────────────────────────────────────────────────────────────────────────

interface FilaImportacion extends FilaResolucion {
  id: string;
  folio_solicitud: string;
  folio_utoh: string | null;
  codigo_autorizacion: string | null;
  empresa_id: string;
  empresa_nombre: string;
  apartado: Apartado;
  sustancia_id: string;
  sustancia_nombre: string;
  fraccion: string;
  cantidad: number;
  fecha_orden: string;
  fecha_llegada: string | null;
  anio_fiscal: number;
  descripcion: string | null;
  estado_equipo: RespuestaImportacion['estadoEquipo'];
  tipo_articulo: RespuestaImportacion['tipoArticulo'];
  marca: string | null;
  origen: string | null;
  gas_sustancia_id: string | null;
  gas_texto: string | null;
  carga_gas_kg: number | null;
  pcg_aplicado: number | null;
  tco2: number | null;
  vigencia: string | null;
  estado: RespuestaImportacion['estado'];
  creada_en: Date;
  resuelta_en: Date | null;
  resuelta_por: string | null;
  anulada_en: Date | null;
  anulada_por: string | null;
  motivo_anulacion: string | null;
}

// Fechas como texto (el controlador de pg las vuelve Date en hora local) y numéricos como float8.
const COLUMNAS = sql`i.id, i.folio_solicitud, i.folio_utoh, i.codigo_autorizacion, i.empresa_id, e.nombre as empresa_nombre,
  i.apartado, i.sustancia_id, s.nombre as sustancia_nombre, i.fraccion, i.cantidad::float8 as cantidad,
  i.fecha_orden::text as fecha_orden, i.fecha_llegada::text as fecha_llegada, i.anio_fiscal, i.descripcion,
  i.estado_equipo, i.tipo_articulo, i.marca, i.origen, i.gas_sustancia_id, i.gas_texto,
  i.carga_gas_kg::float8 as carga_gas_kg, i.pcg_aplicado::float8 as pcg_aplicado, i.tco2::float8 as tco2,
  i.vigencia::text as vigencia, i.estado, i.creada_en, i.resuelta_en, i.resuelta_por, i.anulada_en, i.anulada_por,
  i.motivo_anulacion, ${COLUMNAS_RESOLUCION}`;
const DESDE_BASE = sql`utoh.importaciones i join utoh.empresas e on e.id = i.empresa_id join utoh.sustancias s on s.id = i.sustancia_id`;
const DESDE = sql`${DESDE_BASE} ${unionResoluciones('importacion', sql`i.id`)}`;

const iso = (f: Date | null): string | null => (f === null ? null : f.toISOString());

function aSalida(f: FilaImportacion): RespuestaImportacion {
  return {
    id: f.id,
    folioSolicitud: f.folio_solicitud,
    folioUtoh: f.folio_utoh,
    codigoAutorizacion: f.codigo_autorizacion,
    empresaId: f.empresa_id,
    empresaNombre: f.empresa_nombre,
    apartado: f.apartado,
    sustanciaId: f.sustancia_id,
    sustanciaNombre: f.sustancia_nombre,
    fraccion: f.fraccion,
    cantidad: f.cantidad,
    fechaOrden: f.fecha_orden,
    fechaLlegada: f.fecha_llegada,
    anioFiscal: f.anio_fiscal,
    descripcion: f.descripcion,
    estadoEquipo: f.estado_equipo,
    tipoArticulo: f.tipo_articulo,
    marca: f.marca,
    origen: f.origen,
    gasSustanciaId: f.gas_sustancia_id,
    gasTexto: f.gas_texto,
    cargaGasKg: f.carga_gas_kg,
    pcgAplicado: f.pcg_aplicado,
    tco2: f.tco2,
    vigencia: f.vigencia,
    estado: f.estado,
    creadaEn: f.creada_en.toISOString(),
    resueltaEn: iso(f.resuelta_en),
    resueltaPor: f.resuelta_por,
    anuladaEn: iso(f.anulada_en),
    anuladaPor: f.anulada_por,
    motivoAnulacion: f.motivo_anulacion,
    resolucion: resolucionDe(f),
    anulacion: anulacionDe(f),
  };
}

async function importacionPorId(trx: Transaction<BD>, id: string): Promise<RespuestaImportacion | null> {
  const { rows } = await sql<FilaImportacion>`select ${COLUMNAS} from ${DESDE} where i.id = ${id}::uuid`.execute(trx);
  return rows[0] ? aSalida(rows[0]) : null;
}

export interface FiltroImportaciones {
  apartado?: Apartado | undefined;
  anio?: number | undefined;
  estado?: RespuestaImportacion['estado'] | undefined;
  empresa?: string | undefined;
  limite: number;
  desplazamiento: number;
}

/** Lo que la seguridad por fila deje ver a quien llama, con los filtros pedidos. */
export async function listarImportaciones(trx: Transaction<BD>, f: FiltroImportaciones): Promise<RespuestaImportacion[]> {
  const porApartado = f.apartado ? sql`and i.apartado = ${f.apartado}` : sql``;
  const porAnio = f.anio === undefined ? sql`` : sql`and i.anio_fiscal = ${f.anio}`;
  const porEstado = f.estado ? sql`and i.estado = ${f.estado}` : sql``;
  const porEmpresa = f.empresa ? sql`and i.empresa_id = ${f.empresa}::uuid` : sql``;
  const { rows } = await sql<FilaImportacion>`select ${COLUMNAS} from ${DESDE}
    where true ${porApartado} ${porAnio} ${porEstado} ${porEmpresa}
    order by i.creada_en desc, i.id limit ${f.limite} offset ${f.desplazamiento}`.execute(trx);
  return rows.map(aSalida);
}

// ─── Cuota ──────────────────────────────────────────────────────────────────────────────────

interface FilaSaldo {
  cuota_id: string | null;
  cuota_activa: boolean | null;
  disponible_tm: number;
  restante_tm: number;
  disponible_tco2: number | null;
  restante_tco2: number | null;
}

/** utoh.saldo_cuota (misma fórmula que getQuotaBalance); excluir deja fuera a la propia solicitud. */
async function leerSaldo(trx: Transaction<BD>, empresaId: string, sustanciaId: string, anio: number, excluir: string | null): Promise<Saldo> {
  const { rows } = await sql<FilaSaldo>`select cuota_id, cuota_activa, disponible_tm::float8 as disponible_tm, restante_tm::float8 as restante_tm,
    disponible_tco2::float8 as disponible_tco2, restante_tco2::float8 as restante_tco2
    from utoh.saldo_cuota(${empresaId}::uuid, ${sustanciaId}::uuid, ${anio}::int, ${excluir}::uuid)`.execute(trx);
  const f = rows[0] as FilaSaldo;
  return {
    cuotaId: f.cuota_id,
    activa: f.cuota_activa,
    disponibleTm: f.disponible_tm,
    restanteTm: f.restante_tm,
    disponibleTco2: f.disponible_tco2,
    restanteTco2: f.restante_tco2,
  };
}

/** Errores que lanzan los disparadores de cuota (0002): los pierde quien no pasó por la revisión de arriba. */
const PREFIJOS_CUOTA = ['La solicitud excede la cuota disponible', 'Aprobar excede la cuota', 'La empresa no tiene cuota vigente'];

function esErrorCuota(error: unknown): boolean {
  const { code, message } = (typeof error === 'object' && error !== null ? error : {}) as { code?: string; message?: string };
  return code === '23514' && typeof message === 'string' && PREFIJOS_CUOTA.some((p) => message.startsWith(p));
}

/** Corre fn en un punto de control: si falla, la transacción sigue viva para poder consultar. */
async function conPunto<T>(trx: Transaction<BD>, fn: () => Promise<T>): Promise<T> {
  await sql`savepoint punto_importaciones`.execute(trx);
  try {
    const r = await fn();
    await sql`release savepoint punto_importaciones`.execute(trx);
    return r;
  } catch (error) {
    await sql`rollback to savepoint punto_importaciones`.execute(trx);
    throw error;
  }
}

interface ObjetoCuota {
  empresaId: string;
  sustanciaId: string;
  anio: number;
  cantidad: number;
  pcg: number | null;
  empresa: string;
  sustancia: string;
}

/**
 * Cuando el disparador de la base rechaza por cuota lo que la revisión previa dejó pasar (otra
 * solicitud se confirmó entre una y otra), se vuelve a revisar con lo ya confirmado para dar el
 * mismo mensaje del frontend.
 */
async function mensajeDeCarrera(trx: Transaction<BD>, o: ObjetoCuota, excluir: string | null): Promise<ErrorNegocio> {
  const saldo = await leerSaldo(trx, o.empresaId, o.sustanciaId, o.anio, excluir);
  const mensaje = errorDeCuota({ saldo, cantidad: o.cantidad, pcg: o.pcg, empresa: o.empresa, sustancia: o.sustancia, anio: o.anio, alSolicitar: excluir === null });
  return conflicto(mensaje ?? MENSAJE_CUOTA_AGOTADA);
}

// ─── Solicitar ──────────────────────────────────────────────────────────────────────────────

/** Alta de una solicitud de importación (submitImportRequest, requests.js:312-377). */
export async function solicitarImportacion(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  rol: string,
  c: CuerpoSolicitud,
  idPeticion: string,
): Promise<RespuestaImportacion> {
  if (rol !== 'empresa' || actor.empresaId === null) throw new ErrorNegocio('Solo las empresas pueden solicitar importaciones.', 403);
  const empresaId = actor.empresaId;
  const { rows: empresas } = await sql<{ nombre: string; estado: string; activo: boolean }>`select nombre, estado, activo from utoh.empresas where id = ${empresaId}::uuid`.execute(trx);
  const empresa = empresas[0];
  if (!empresa || empresa.estado !== 'activa') throw new ErrorNegocio('Tu empresa no está activa.', 409);

  // validateImportData
  const { rows: sustancias } = await sql<{ id: string; apartado: string; nombre: string; fraccion: string; pcg: number | null; activo: boolean }>`
    select id, apartado, nombre, fraccion, pcg::float8 as pcg, activo from utoh.sustancias where id = ${c.sustanciaId}::uuid`.execute(trx);
  const sustancia = sustancias[0];
  if (!sustancia || sustancia.apartado !== c.apartado) throw invalido('Seleccione una sustancia o equipo válido para este apartado.');
  if (!empresa.activo) throw invalido('La empresa está dada de baja.');
  if (!sustancia.activo) throw invalido('La sustancia o equipo está dado de baja en el catálogo.');
  const comunes = validarFechasYCantidad(c);
  const objetoCuota: ObjetoCuota = {
    empresaId, sustanciaId: sustancia.id, anio: comunes.anioFiscal, cantidad: comunes.cantidad, pcg: sustancia.pcg,
    empresa: empresa.nombre, sustancia: sustancia.nombre,
  };
  if (c.apartado === '1') {
    const saldo = await leerSaldo(trx, empresaId, sustancia.id, comunes.anioFiscal, null);
    const mensaje = errorDeCuota({ saldo, cantidad: comunes.cantidad, pcg: sustancia.pcg, empresa: empresa.nombre, sustancia: sustancia.nombre, anio: comunes.anioFiscal, alSolicitar: true });
    if (mensaje !== null) throw conflicto(mensaje);
  }
  let descripcion: string | null = null;
  let equipo: Equipo | null = null;
  if (c.apartado === '3') {
    descripcion = validarDescripcion(c);
    let gas: GasEncontrado | null = null;
    if (c.gasSustanciaId) {
      const { rows } = await sql<GasEncontrado>`select id, apartado, activo from utoh.sustancias where id = ${c.gasSustanciaId}::uuid`.execute(trx);
      gas = rows[0] ?? null;
    }
    equipo = validarEquipo(c, gas);
  }
  const fraccion = (c.fraccion ?? '').trim() === '' ? sustancia.fraccion : (c.fraccion as string).trim();
  if (!/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test(fraccion)) throw invalido('La fracción arancelaria debe tener el formato 0000.00.00.00.');

  // Un año fiscal nuevo se agrega al catálogo, como hace el frontend.
  await sql`insert into utoh.anios_fiscales (anio) values (${comunes.anioFiscal}) on conflict do nothing`.execute(trx);
  const clave = `SOL-IMP-${comunes.anioFiscal}-M${c.apartado}`;
  const { rows: numero } = await sql<{ n: string }>`select utoh.siguiente_numero(${clave}) as n`.execute(trx);
  const folio = `${clave}-${String(numero[0]?.n).padStart(6, '0')}`;
  let id: string;
  try {
    id = await conPunto(trx, async () => {
      const { rows } = await sql<{ id: string }>`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, fecha_llegada, descripcion,
         estado_equipo, tipo_articulo, marca, origen, gas_sustancia_id, gas_texto, carga_gas_kg)
        values (${folio}, ${empresaId}::uuid, ${c.apartado}, ${sustancia.id}::uuid, ${fraccion}, ${comunes.cantidad}, ${comunes.fechaOrden}::date,
          ${comunes.fechaLlegada}::date, ${descripcion}, ${equipo?.estadoEquipo ?? null}, ${equipo?.tipoArticulo ?? null}, ${equipo?.marca ?? null},
          ${equipo?.origen ?? null}, ${equipo?.gasSustanciaId ?? null}::uuid, ${equipo?.gasTexto ?? null}, ${equipo?.cargaGasKg ?? null})
        returning id`.execute(trx);
      return (rows[0] as { id: string }).id;
    });
  } catch (error) {
    if (c.apartado === '1' && esErrorCuota(error)) throw await mensajeDeCarrera(trx, objetoCuota, null);
    throw error;
  }
  const unidad = c.apartado === '3' ? 'Unidades' : 'Ton';
  await bitacora(trx, actor, 'solicitud', empresaId, c.apartado,
    `Solicitó importación [${folio}] en "${etiquetaApartado(c.apartado)}": ${comunes.cantidad} ${unidad} de ${sustancia.nombre} para ${empresa.nombre} (AF ${comunes.anioFiscal})`,
    { folio, apartado: c.apartado }, idPeticion);
  return (await importacionPorId(trx, id)) as RespuestaImportacion;
}

// ─── Cancelar ───────────────────────────────────────────────────────────────────────────────

/** La empresa cancela una solicitud suya pendiente (cancelImportRequest, requests.js:439-452). */
export async function cancelarImportacion(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  rol: string,
  id: string,
  idPeticion: string,
): Promise<RespuestaImportacion> {
  // Con la seguridad por fila, la solicitud de otra empresa no existe para quien cancela.
  const { rows } = await sql<{ folio_solicitud: string; apartado: string; empresa_id: string }>`select folio_solicitud, apartado, empresa_id
    from utoh.importaciones where id = ${id}::uuid`.execute(trx);
  const i = rows[0];
  if (!i) throw new ErrorNegocio(MENSAJE_SIN_IMPORTACION, 404);
  if (rol !== 'empresa' || actor.empresaId !== i.empresa_id) throw new ErrorNegocio(MENSAJE_SIN_PERMISO_ACCION, 403);
  const { rows: cambiadas } = await sql`update utoh.importaciones set estado = 'cancelada'
    where id = ${id}::uuid and estado = 'pendiente' returning id`.execute(trx);
  if (cambiadas.length === 0) throw conflicto(MENSAJE_SOLO_PENDIENTE);
  await bitacora(trx, actor, 'cancelacion', i.empresa_id, i.apartado,
    `Canceló la solicitud de importación [${i.folio_solicitud}] en "${etiquetaApartado(i.apartado)}"`,
    { folio: i.folio_solicitud, apartado: i.apartado }, idPeticion);
  return (await importacionPorId(trx, id)) as RespuestaImportacion;
}

// ─── Resolver y anular ──────────────────────────────────────────────────────────────────────

interface FilaBloqueada {
  estado: string;
  apartado: string;
  empresa_id: string;
  sustancia_id: string;
  anio_fiscal: number;
  cantidad: number;
  empresa_nombre: string;
  sustancia_nombre: string;
  pcg: number | null;
}

/** Bloquea la importación (los dobles clics esperan aquí) y la devuelve; 404 si no existe. */
async function bloquearImportacion(trx: Transaction<BD>, id: string, mensajeSin: string): Promise<FilaBloqueada> {
  const { rows } = await sql<FilaBloqueada>`select i.estado, i.apartado, i.empresa_id, i.sustancia_id, i.anio_fiscal, i.cantidad::float8 as cantidad,
    e.nombre as empresa_nombre, s.nombre as sustancia_nombre, s.pcg::float8 as pcg
    from ${DESDE_BASE} where i.id = ${id}::uuid for update of i`.execute(trx);
  const f = rows[0];
  if (!f) throw new ErrorNegocio(mensajeSin, 404);
  return f;
}

function motivoLimpio(motivo: string): string {
  const limpio = motivo.trim();
  if (limpio === '') throw invalido('El motivo es obligatorio.');
  if (limpio.length > MAX_MOTIVO) throw invalido(`El motivo no puede exceder ${MAX_MOTIVO} caracteres.`);
  return limpio;
}

/**
 * Corre antes de consumir el código TOTP (resolveImportRequest, requests.js:390-415). Bloquea la
 * importación y, si se aprueba en el apartado 1, bloquea después la fila de la cuota y revisa lo
 * aprobado (sin contar pendientes ni a esta misma): el mismo orden de candados que los disparadores
 * de la base (importación, cuota). Así dos aprobaciones de una misma cuota se forman y la segunda
 * ve a la primera.
 */
export async function bloquearResolucion(trx: Transaction<BD>, id: string, decision: string, motivo: string): Promise<void> {
  const i = await bloquearImportacion(trx, id, MENSAJE_SIN_IMPORTACION);
  if (decision !== 'aprobada' && decision !== 'rechazada') throw invalido('Decisión no válida.');
  if (i.estado !== 'pendiente') throw conflicto(MENSAJE_YA_NO_PENDIENTE);
  motivoLimpio(motivo);
  if (decision === 'aprobada' && i.apartado === '1') {
    await sql`select 1 from utoh.cuotas where empresa_id = ${i.empresa_id}::uuid and sustancia_id = ${i.sustancia_id}::uuid and anio = ${i.anio_fiscal} for update`.execute(trx);
    const saldo = await leerSaldo(trx, i.empresa_id, i.sustancia_id, i.anio_fiscal, id);
    const mensaje = errorDeCuota({
      saldo, cantidad: i.cantidad, pcg: i.pcg, empresa: i.empresa_nombre, sustancia: i.sustancia_nombre, anio: i.anio_fiscal, alSolicitar: false,
    });
    if (mensaje !== null) throw conflicto(mensaje);
  }
}

/** Corre antes de consumir el código TOTP (annulImport, requests.js:455-468). */
export async function bloquearAnulacion(trx: Transaction<BD>, id: string, motivo: string): Promise<void> {
  const i = await bloquearImportacion(trx, id, MENSAJE_SIN_IMPORTACION_APROBADA);
  if (i.estado !== 'aprobada') throw conflicto(MENSAJE_SOLO_APROBADA);
  motivoLimpio(motivo);
}

/** Generadores de folio y código; las pruebas pasan los suyos para forzar choques. */
export interface Azar {
  folio(anioFiscal: number, apartado: string): string;
  codigo(): string;
}

const s4 = (): string => randomBytes(2).toString('hex').toUpperCase();

export const AZAR: Azar = {
  folio: (anio, apartado) => `UTOH-${anio}-M${apartado}-${randomInt(100000, 1000000)}`,
  codigo: () => `${s4()}-${s4()}-${s4()}-UTOH-${s4()}`,
};

export interface DatosResolver {
  id: string;
  decision: string;
  motivo: string;
  usuarioId: string;
  idPeticion: string;
  confirmadoMfaEn: Date;
}

async function nombreDeUsuario(trx: Transaction<BD>, usuarioId: string): Promise<string> {
  const { rows } = await sql<{ usuario: string }>`select usuario::text as usuario from utoh.usuarios where id = ${usuarioId}::uuid`.execute(trx);
  return (rows[0] as { usuario: string }).usuario;
}

/** Folio UTOH y código únicos: si chocan con el índice se reintenta, hasta 5 veces. */
async function aprobarConFolio(trx: Transaction<BD>, i: RespuestaImportacion, usuarioId: string, azar: Azar): Promise<string> {
  const vigencia = vigenciaDe(i.fechaOrden, i.fechaLlegada, i.apartado, i.anioFiscal);
  for (let intento = 1; intento <= MAX_INTENTOS_FOLIO; intento += 1) {
    const folioUtoh = azar.folio(i.anioFiscal, i.apartado);
    const codigo = azar.codigo();
    try {
      await conPunto(trx, async () => {
        // pcg_aplicado y tco2 solo en el apartado 1 (y si la sustancia tiene PCG); tco2 = round(cantidad × pcg, 2).
        await sql`update utoh.importaciones i set estado = 'aprobada', resuelta_por = ${usuarioId}::uuid, folio_utoh = ${folioUtoh},
          codigo_autorizacion = ${codigo}, vigencia = ${vigencia}::date,
          pcg_aplicado = case when i.apartado = '1' then s.pcg end,
          tco2 = case when i.apartado = '1' and s.pcg is not null then round(i.cantidad * s.pcg, 2) end
          from utoh.sustancias s where i.id = ${i.id}::uuid and i.estado = 'pendiente' and s.id = i.sustancia_id`.execute(trx);
      });
      return folioUtoh;
    } catch (error) {
      const { code, constraint } = (typeof error === 'object' && error !== null ? error : {}) as { code?: string; constraint?: string };
      const choque = code === '23505' && (constraint === 'importaciones_folio_utoh_unico' || constraint === 'importaciones_codigo_unico');
      if (!choque) {
        if (esErrorCuota(error)) {
          throw await mensajeDeCarrera(trx, {
            empresaId: i.empresaId, sustanciaId: i.sustanciaId, anio: i.anioFiscal, cantidad: i.cantidad, pcg: null,
            empresa: i.empresaNombre, sustancia: i.sustanciaNombre,
          }, i.id);
        }
        throw error;
      }
    }
  }
  throw conflicto(MENSAJE_SIN_FOLIO);
}

/** Firma la resolución, cambia la importación y deja la bitácora. */
export async function resolverImportacion(
  trx: Transaction<BD>,
  firmador: Firmador,
  d: DatosResolver,
  azar: Azar = AZAR,
): Promise<RespuestaImportacion & { codigoCorto: string }> {
  const decision = d.decision === 'aprobada' ? 'aprobada' : 'rechazada';
  const motivo = d.motivo.trim();
  const actual = await importacionPorId(trx, d.id);
  if (!actual) throw new ErrorNegocio(MENSAJE_SIN_IMPORTACION, 404);
  const firma = await registrarResolucion(trx, firmador, {
    tipoObjeto: 'importacion',
    objetoId: d.id,
    folio: actual.folioSolicitud,
    decision,
    motivo,
    usuarioId: d.usuarioId,
    usuarioNombre: await nombreDeUsuario(trx, d.usuarioId),
    empresaId: actual.empresaId,
    apartado: actual.apartado,
    confirmadoMfaEn: d.confirmadoMfaEn,
  });
  let folioUtoh: string | null = null;
  if (decision === 'aprobada') {
    folioUtoh = await aprobarConFolio(trx, actual, d.usuarioId, azar);
  } else {
    await sql`update utoh.importaciones set estado = 'rechazada', resuelta_por = ${d.usuarioId}::uuid
      where id = ${d.id}::uuid and estado = 'pendiente'`.execute(trx);
  }
  // La bitácora va al final: su cadena es el candado más concurrido.
  await bitacora(trx, { usuarioId: d.usuarioId, empresaId: null }, 'resolucion', actual.empresaId, actual.apartado,
    `${decision === 'aprobada' ? 'Aprobó' : 'Rechazó'} la solicitud de importación [${actual.folioSolicitud}] de "${actual.empresaNombre}" en "${etiquetaApartado(actual.apartado)}"${folioUtoh ? ` (folio ${folioUtoh})` : ''}. Motivo: ${motivo}. Firma ${firma.codigoCorto}`,
    { folio: actual.folioSolicitud, apartado: actual.apartado, decision }, d.idPeticion);
  const resuelta = (await importacionPorId(trx, d.id)) as RespuestaImportacion;
  return { ...resuelta, codigoCorto: firma.codigoCorto };
}

export interface DatosAnular {
  id: string;
  motivo: string;
  usuarioId: string;
  idPeticion: string;
  confirmadoMfaEn: Date;
}

/** El jefe anula una importación aprobada, con motivo y firma. */
export async function anularImportacion(
  trx: Transaction<BD>,
  firmador: Firmador,
  d: DatosAnular,
): Promise<RespuestaImportacion & { codigoCorto: string }> {
  const motivo = d.motivo.trim();
  const actual = await importacionPorId(trx, d.id);
  if (!actual) throw new ErrorNegocio(MENSAJE_SIN_IMPORTACION_APROBADA, 404);
  const firma = await registrarResolucion(trx, firmador, {
    tipoObjeto: 'importacion',
    objetoId: d.id,
    folio: actual.folioSolicitud,
    decision: 'anulada',
    motivo,
    usuarioId: d.usuarioId,
    usuarioNombre: await nombreDeUsuario(trx, d.usuarioId),
    empresaId: actual.empresaId,
    apartado: actual.apartado,
    confirmadoMfaEn: d.confirmadoMfaEn,
  });
  await sql`update utoh.importaciones set estado = 'anulada', anulada_por = ${d.usuarioId}::uuid, motivo_anulacion = ${motivo}
    where id = ${d.id}::uuid and estado = 'aprobada'`.execute(trx);
  await bitacora(trx, { usuarioId: d.usuarioId, empresaId: null }, 'resolucion', actual.empresaId, actual.apartado,
    `Anuló la importación [${actual.folioUtoh ?? actual.folioSolicitud}] de "${actual.empresaNombre}" en "${etiquetaApartado(actual.apartado)}". Motivo: ${motivo}. Firma ${firma.codigoCorto}`,
    { folio: actual.folioSolicitud, apartado: actual.apartado, decision: 'anulada' }, d.idPeticion);
  const anulada = (await importacionPorId(trx, d.id)) as RespuestaImportacion;
  return { ...anulada, codigoCorto: firma.codigoCorto };
}
