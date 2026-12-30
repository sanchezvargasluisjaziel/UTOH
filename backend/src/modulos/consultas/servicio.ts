import { sql, type RawBuilder, type Transaction } from 'kysely';
import type { Cifrador } from '../../cripto/cifrado.js';
import type { Apartado, BD, RolUsuario } from '../../db/tipos.js';
import { ErrorNegocio } from '../../http/errores.js';
import { etiquetaApartado, type RegistroAdvertencias } from '../comun.js';
import type { ConsultaBitacora, RespuestaBitacora, RespuestaHistorial, TipoExportacion } from './esquemas.js';
import type { Hoja } from './excel.js';

export const MENSAJE_SIN_PERMISO = 'No tienes permiso para esta acción.';

// Misma zona que ve la gente de la UTOH: los filtros por día y las fechas de las hojas van en hora de Honduras.
const ZONA = 'America/Tegucigalpa';
/** Tope de filas por hoja: el respaldo no debe cargar la tabla entera en memoria sin límite. */
export const FILAS_MAXIMAS = 100_000;

// ─── Bitácora e historial ───────────────────────────────────────────────────────────────────

interface FilaMovimiento {
  n: number;
  creada_en: Date;
  usuario_etiqueta: string | null;
  empresa_id: string | null;
  empresa_nombre: string | null;
  apartado: Apartado | null;
  tipo: RespuestaBitacora['movimientos'][number]['tipo'];
  accion: string;
}

type FiltroMovimientos = Omit<ConsultaBitacora, 'empresa'> & { empresa?: string | undefined };

/**
 * Lo que la seguridad por fila deje ver a quien llama (cada admin, solo las filas de su apartado:
 * nunca las de otro apartado ni las de sesión; la empresa, las suyas), de la más nueva a la más
 * vieja. Pide una fila de más para saber si hay otra página. No devuelve detalle, hashes ni IP.
 */
export async function listarMovimientos(trx: Transaction<BD>, f: FiltroMovimientos): Promise<RespuestaBitacora> {
  const donde = [
    f.empresa ? sql`b.empresa_id = ${f.empresa}::uuid` : null,
    f.apartado ? sql`b.apartado = ${f.apartado}` : null,
    f.tipo ? sql`b.tipo = ${f.tipo}` : null,
    f.desde ? sql`(b.creada_en at time zone ${ZONA})::date >= ${f.desde}::date` : null,
    f.hasta ? sql`(b.creada_en at time zone ${ZONA})::date <= ${f.hasta}::date` : null,
    f.antesDe === undefined ? null : sql`b.n < ${f.antesDe}`,
  ].filter((c): c is RawBuilder<unknown> => c !== null);
  const filtro = donde.length === 0 ? sql`` : sql`where ${sql.join(donde, sql` and `)}`;
  const { rows } = await sql<FilaMovimiento>`select b.n::float8 as n, b.creada_en, b.usuario_etiqueta, b.empresa_id, e.nombre as empresa_nombre,
    b.apartado, b.tipo, b.accion
    from utoh.bitacora b left join utoh.empresas e on e.id = b.empresa_id
    ${filtro} order by b.n desc limit ${f.limite + 1}`.execute(trx);
  const pagina = rows.slice(0, f.limite);
  return {
    movimientos: pagina.map((r) => ({
      n: r.n,
      creadaEn: r.creada_en.toISOString(),
      usuario: r.usuario_etiqueta,
      empresaId: r.empresa_id,
      empresaNombre: r.empresa_nombre,
      apartado: r.apartado,
      tipo: r.tipo,
      accion: r.accion,
    })),
    siguiente: rows.length > f.limite ? (pagina[pagina.length - 1] as FilaMovimiento).n : null,
  };
}

const TIPO_FIRMA = new Map<string, RespuestaHistorial['firmas'][number]['tipo']>([
  ['registro', 'Registro'],
  ['importacion', 'Importación'],
  ['empresa', 'Empresa'],
]);

interface FilaFirma {
  folio: string | null;
  tipo_objeto: string;
  decision: RespuestaHistorial['firmas'][number]['decision'];
  creada_en: Date;
  codigo_corto: string;
  motivo: string;
}

/** Movimientos de la empresa (companyHistory) y sus resoluciones firmadas (companySignedRecords). */
export async function historialEmpresa(trx: Transaction<BD>, empresaId: string, f: Omit<FiltroMovimientos, 'empresa' | 'apartado'>): Promise<RespuestaHistorial> {
  const movimientos = await listarMovimientos(trx, { ...f, empresa: empresaId });
  const { rows } = await sql<FilaFirma>`select folio, tipo_objeto, decision, creada_en, codigo_corto, motivo
    from utoh.resoluciones where empresa_id = ${empresaId}::uuid order by n desc limit ${FILAS_MAXIMAS}`.execute(trx);
  return {
    ...movimientos,
    firmas: rows.map((r) => ({
      folio: r.folio,
      tipo: TIPO_FIRMA.get(r.tipo_objeto) ?? 'Registro',
      decision: r.decision,
      creadaEn: r.creada_en.toISOString(),
      codigoCorto: r.codigo_corto,
      motivo: r.motivo,
    })),
  };
}

// ─── Exportación ────────────────────────────────────────────────────────────────────────────

export interface QuienExporta {
  rol: RolUsuario;
  empresaId: string | null;
}

// XLS_STATUS (js/services/export-xlsx.js).
const ESTADOS = new Map([
  ['activa', 'Activa'], ['baja', 'Baja'], ['pendiente', 'Pendiente'], ['sin_registro', 'Sin registro'], ['aprobada', 'Aprobada'],
  ['rechazada', 'Rechazada'], ['vencida', 'Vencida'], ['cancelada', 'Cancelada'], ['anulada', 'Anulada'],
]);
const estado = (s: string | null): string => (s === null ? '' : (ESTADOS.get(s) ?? s));

const ETIQUETAS_ROL = new Map<string, string>([
  ['jefe', 'Jefe UTOH'], ['admin1', 'Admin · Sujetas a cuota'], ['admin2', 'Admin · Sin cuota'], ['admin3', 'Admin · Equipos'],
  ['ing', 'Ing. en Sistemas'], ['empresa', 'Empresa'],
]);

const FECHA_HORA = (columna: RawBuilder<unknown>): RawBuilder<unknown> => sql`to_char(${columna} at time zone ${ZONA}, 'YYYY-MM-DD HH24:MI')`;

const COLUMNAS_IMPORTACION = [
  'Folio solicitud', 'Folio UTOH', 'Empresa', 'Sustancia/Equipo', 'Fracción', 'Cantidad', 'Unidad', 'Fecha orden', 'Fecha llegada', 'AF', 'Estado',
  'Motivo', 'Resuelto por', 'Fecha resolución', 'Firma (FD)', 'Vigente hasta', 'Proveedor', 'Número de factura', 'Medio de transporte', 'Aduana de ingreso',
] as const;
const COLUMNAS_EQUIPO = ['Condición', 'Tipo', 'Marca', 'Origen', 'Gas', 'Carga kg', 'Clasificación'] as const;

const NOMBRES_IMPORTACION = new Map<Apartado, string>([['1', 'Sujetas a cuota'], ['2', 'Sin cuota'], ['3', 'Equipos']]);

/** Hoja de cada tipo, en el orden del libro de respaldo del frontend. */
const ORDEN: readonly Exclude<TipoExportacion, 'respaldo'>[] = [
  'empresas', 'solicitudes-registro', 'cuotas', 'importaciones-1', 'importaciones-2', 'importaciones-3', 'usuarios', 'historial',
];

/** buildExportSheets: jefe e ing todo; cada admin, Empresas y lo de su apartado; la empresa nada. */
export function tipoPermitido(rol: RolUsuario, tipo: Exclude<TipoExportacion, 'respaldo'>): boolean {
  if (rol === 'jefe' || rol === 'ing') return true;
  const apartado = rol === 'admin1' ? '1' : rol === 'admin2' ? '2' : rol === 'admin3' ? '3' : null;
  if (apartado === null) return false;
  if (tipo === 'empresas') return true;
  if (tipo === 'cuotas') return apartado === '1';
  if (tipo.startsWith('importaciones-')) return tipo === `importaciones-${apartado}`;
  return false;
}

interface FilaImportacionHoja {
  folio_solicitud: string;
  folio_utoh: string | null;
  empresa: string;
  tipo: string;
  fraccion: string;
  cantidad: number;
  fecha_orden: string;
  fecha_llegada: string | null;
  anio_fiscal: number;
  estado: string;
  motivo: string | null;
  por: string | null;
  fecha_resolucion: string | null;
  codigo_corto: string | null;
  vigencia: string | null;
  estado_equipo: string | null;
  tipo_articulo: string | null;
  marca: string | null;
  origen: string | null;
  gas: string | null;
  carga_gas_kg: number | null;
  gas_sustancia_id: string | null;
  gas_apartado: string | null;
  proveedor: string | null;
  factura: string | null;
  medio: string | null;
  aduana_ingreso: string | null;
}

// MEDIOS de js/core/formulario-importacion.js.
const MEDIOS = new Map([['maritimo', 'Marítimo'], ['terrestre', 'Terrestre'], ['aereo', 'Aéreo']]);

async function hojaImportaciones(trx: Transaction<BD>, apartado: Apartado): Promise<Hoja> {
  // La resolución que cierra la solicitud es la más reciente del objeto (la anulación va después de la aprobación).
  // Quien resolvió sale de usuarios, que la seguridad por fila solo deja ver a jefe e ing: para un admin queda vacío.
  const { rows } = await sql<FilaImportacionHoja>`select i.folio_solicitud, i.folio_utoh, e.nombre as empresa,
    coalesce(nullif(i.descripcion, ''), s.nombre) as tipo, i.fraccion, i.cantidad::float8 as cantidad, i.fecha_orden::text as fecha_orden,
    i.fecha_llegada::text as fecha_llegada, i.anio_fiscal, i.estado, coalesce(r.motivo, i.motivo_anulacion) as motivo, u.usuario::text as por,
    ${FECHA_HORA(sql`coalesce(r.creada_en, i.anulada_en, i.resuelta_en)`)} as fecha_resolucion, r.codigo_corto, i.vigencia::text as vigencia,
    i.estado_equipo, i.tipo_articulo, i.marca, i.origen, coalesce(i.gas_texto, gs.nombre) as gas, i.carga_gas_kg::float8 as carga_gas_kg,
    i.gas_sustancia_id, gs.apartado as gas_apartado, i.formulario #>> '{proveedor,nombre}' as proveedor,
    i.formulario #>> '{proveedor,factura}' as factura, i.formulario #>> '{transporte,medio}' as medio,
    i.formulario #>> '{ingreso,aduanaIngreso}' as aduana_ingreso
    from utoh.importaciones i
    join utoh.empresas e on e.id = i.empresa_id
    join utoh.sustancias s on s.id = i.sustancia_id
    left join utoh.sustancias gs on gs.id = i.gas_sustancia_id
    left join lateral (select r2.motivo, r2.codigo_corto, r2.creada_en, r2.usuario_id from utoh.resoluciones r2
      where r2.tipo_objeto = 'importacion' and r2.objeto_id = i.id order by r2.n desc limit 1) r on true
    left join utoh.usuarios u on u.id = r.usuario_id
    where i.apartado = ${apartado}
    order by i.creada_en desc, i.id limit ${FILAS_MAXIMAS}`.execute(trx);
  const esEquipo = apartado === '3';
  const clasificacion = (f: FilaImportacionHoja): string => {
    if (f.gas_apartado === '1') return 'Regulado · sujeto a cuota';
    if (f.gas_apartado === '2') return 'Regulado · sin cuota';
    return f.gas_sustancia_id === null && f.gas !== null ? 'No regulado' : '';
  };
  return {
    nombre: NOMBRES_IMPORTACION.get(apartado) as string,
    columnas: esEquipo ? [...COLUMNAS_IMPORTACION, ...COLUMNAS_EQUIPO] : COLUMNAS_IMPORTACION,
    filas: rows.map((f) => {
      const base = [
        f.folio_solicitud, f.folio_utoh, f.empresa, f.tipo, f.fraccion, f.cantidad, esEquipo ? 'Unidades' : 'TM', f.fecha_orden, f.fecha_llegada,
        f.anio_fiscal, estado(f.estado), f.motivo, f.por, f.fecha_resolucion, f.codigo_corto, f.vigencia,
        // El nombre y el DNI de la persona autorizada nunca se exportan.
        f.proveedor, f.factura, f.medio === null ? null : (MEDIOS.get(f.medio) ?? f.medio), f.aduana_ingreso,
      ];
      return esEquipo ? [...base, f.estado_equipo, f.tipo_articulo, f.marca, f.origen, f.gas, f.carga_gas_kg, clasificacion(f)] : base;
    }),
  };
}

const NO_DESCIFRABLE = '[No se pudo descifrar]';

async function hojaEmpresas(trx: Transaction<BD>, cifrador: Cifrador, quien: QuienExporta, log?: RegistroAdvertencias): Promise<Hoja> {
  const { rows } = await sql<{
    id: string; nombre: string; rtn: string; correo: string | null; estado: string; baja_motivo: string | null; alta: string;
    representante_cifrado: string | null; telefono_cifrado: string | null; direccion_cifrado: string | null;
  }>`select id, nombre, rtn, correo::text as correo, estado, baja_motivo, to_char(creada_en at time zone ${ZONA}, 'YYYY-MM-DD') as alta,
    representante_cifrado, telefono_cifrado, direccion_cifrado
    from utoh.empresas order by lower(nombre), id limit ${FILAS_MAXIMAS}`.execute(trx);
  // Representante, teléfono y dirección solo salen descifrados para el jefe (misma regla que GET /empresas); los demás roles
  // reciben la celda vacía y el texto cifrado nunca se exporta. Un dato que no se puede descifrar no tira todo el respaldo:
  // se marca en su celda.
  const veDatos = quien.rol === 'jefe';
  const claro = (cifrado: string | null, campo: string, id: string): string | null => {
    if (!veDatos || cifrado === null) return null;
    try {
      return cifrador.descifrar(cifrado, `empresas.${campo}.${id}`);
    } catch {
      log?.warn({ evento: 'descifrado_fallido', empresaId: id, campo }, 'No se pudo descifrar un dato de la empresa al exportar');
      return NO_DESCIFRABLE;
    }
  };
  return {
    nombre: 'Empresas',
    columnas: ['Razón social', 'RTN', 'Representante legal', 'Correo', 'Teléfono', 'Dirección', 'Estado', 'Motivo de baja', 'Fecha de alta'],
    filas: rows.map((e) => [
      e.nombre, e.rtn, claro(e.representante_cifrado, 'representante', e.id), e.correo, claro(e.telefono_cifrado, 'telefono', e.id),
      claro(e.direccion_cifrado, 'direccion', e.id), estado(e.estado), e.baja_motivo, e.alta,
    ]),
  };
}

async function hojaSolicitudes(trx: Transaction<BD>): Promise<Hoja> {
  const { rows } = await sql<{ folio: string; empresa: string; apartado: Apartado; estado: string; creada: string; vence: string; motivo: string | null; por: string | null; fecha_res: string | null; codigo_corto: string | null }>`
    select s.folio, e.nombre as empresa, s.apartado,
      (case when s.estado = 'pendiente' and s.vence_en <= now() then 'vencida' else s.estado end) as estado,
      ${FECHA_HORA(sql`s.creada_en`)} as creada, ${FECHA_HORA(sql`s.vence_en`)} as vence, coalesce(r.motivo, s.motivo) as motivo,
      u.usuario::text as por, ${FECHA_HORA(sql`coalesce(r.creada_en, s.resuelta_en)`)} as fecha_res, r.codigo_corto
    from utoh.solicitudes_registro s
    join utoh.empresas e on e.id = s.empresa_id
    left join lateral (select r2.motivo, r2.codigo_corto, r2.creada_en, r2.usuario_id from utoh.resoluciones r2
      where r2.tipo_objeto = 'registro' and r2.objeto_id = s.id order by r2.n desc limit 1) r on true
    left join utoh.usuarios u on u.id = r.usuario_id
    order by s.creada_en desc, s.id limit ${FILAS_MAXIMAS}`.execute(trx);
  return {
    nombre: 'Solicitudes de registro',
    columnas: ['Folio solicitud', 'Empresa', 'Apartado', 'Estado', 'Fecha solicitud', 'Vence', 'Motivo', 'Resuelto por', 'Fecha resolución', 'Firma (FD)'],
    filas: rows.map((r) => [r.folio, r.empresa, etiquetaApartado(r.apartado), estado(r.estado), r.creada, r.vence, r.motivo, r.por, r.fecha_res, r.codigo_corto]),
  };
}

async function hojaCuotas(trx: Transaction<BD>): Promise<Hoja> {
  const { rows } = await sql<{ empresa: string; sustancia: string; anio: number; tm: number; tco2: number | null; activo: boolean; motivo: string | null }>`
    select e.nombre as empresa, s.nombre as sustancia, c.anio, c.limite_tm::float8 as tm, c.limite_tco2::float8 as tco2, c.activo, c.baja_motivo as motivo
    from utoh.cuotas c join utoh.empresas e on e.id = c.empresa_id join utoh.sustancias s on s.id = c.sustancia_id
    order by e.nombre, s.nombre, c.anio limit ${FILAS_MAXIMAS}`.execute(trx);
  return {
    nombre: 'Cuotas',
    columnas: ['Empresa', 'Sustancia', 'Año', 'Cuota (TM)', 'Cuota (TM CO2eq)', 'Estado', 'Motivo de baja'],
    filas: rows.map((r) => [r.empresa, r.sustancia, r.anio, r.tm, r.tco2, r.activo ? 'Activa' : 'Baja', r.motivo]),
  };
}

async function hojaUsuarios(trx: Transaction<BD>): Promise<Hoja> {
  const { rows } = await sql<{ usuario: string; correo: string | null; rol: string; empresa: string | null; activo: boolean; alta: string; acceso: string | null }>`
    select u.usuario::text as usuario, u.correo::text as correo, u.rol, e.nombre as empresa, u.activo, ${FECHA_HORA(sql`u.creado_en`)} as alta,
      ${FECHA_HORA(sql`(select max(b.creada_en) from utoh.bitacora b where b.usuario_id = u.id and b.tipo = 'sesion' and b.accion = 'Inició sesión')`)} as acceso
    from utoh.usuarios u left join utoh.empresas e on e.id = u.empresa_id
    order by u.usuario limit ${FILAS_MAXIMAS}`.execute(trx);
  return {
    nombre: 'Usuarios',
    columnas: ['Usuario', 'Correo', 'Rol', 'Empresa', 'Activo', 'Alta', 'Último acceso'],
    filas: rows.map((r) => [r.usuario, r.correo, ETIQUETAS_ROL.get(r.rol) ?? r.rol, r.empresa, r.activo ? 'Sí' : 'No', r.alta, r.acceso]),
  };
}

// HISTORY_KINDS (js/views/history.js); 'seguridad' no existe en el frontend y se deja con su nombre.
const TIPOS_HISTORIAL = new Map([
  ['registro', 'Registro'], ['revision', 'Revisión del encargado'], ['resolucion', 'Resolución'], ['vencimiento', 'Vencimiento'], ['cancelacion', 'Cancelación'], ['sesion', 'Inicio de sesión'],
  ['solicitud', 'Solicitud'], ['anulacion', 'Anulación'], ['baja', 'Baja'], ['reactivacion', 'Reactivación'], ['edicion', 'Edición'], ['cuota', 'Cuota'],
  ['asignacion', 'Asignación'], ['exportacion', 'Exportación'], ['respaldo', 'Respaldo'], ['general', 'General'],
]);

async function hojaHistorial(trx: Transaction<BD>): Promise<Hoja> {
  const { rows } = await sql<{ fecha: string; usuario: string | null; apartado: Apartado | null; empresa: string | null; tipo: string; accion: string }>`
    select to_char(b.creada_en at time zone ${ZONA}, 'YYYY-MM-DD HH24:MI:SS') as fecha, b.usuario_etiqueta as usuario, b.apartado, e.nombre as empresa, b.tipo, b.accion
    from utoh.bitacora b left join utoh.empresas e on e.id = b.empresa_id
    order by b.n desc limit ${FILAS_MAXIMAS}`.execute(trx);
  return {
    nombre: 'Historial',
    columnas: ['Fecha', 'Usuario', 'Apartado', 'Empresa', 'Tipo', 'Acción'],
    filas: rows.map((r) => [r.fecha, r.usuario, r.apartado === null ? '' : etiquetaApartado(r.apartado), r.empresa, TIPOS_HISTORIAL.get(r.tipo) ?? r.tipo, r.accion]),
  };
}

async function hojaDe(trx: Transaction<BD>, cifrador: Cifrador, quien: QuienExporta, tipo: Exclude<TipoExportacion, 'respaldo'>, log?: RegistroAdvertencias): Promise<Hoja> {
  switch (tipo) {
    case 'empresas': return hojaEmpresas(trx, cifrador, quien, log);
    case 'solicitudes-registro': return hojaSolicitudes(trx);
    case 'cuotas': return hojaCuotas(trx);
    case 'importaciones-1': return hojaImportaciones(trx, '1');
    case 'importaciones-2': return hojaImportaciones(trx, '2');
    case 'importaciones-3': return hojaImportaciones(trx, '3');
    case 'usuarios': return hojaUsuarios(trx);
    case 'historial': return hojaHistorial(trx);
  }
}

/**
 * Las hojas del tipo pedido para quien exporta, leídas con el contexto de la propia sesión (la
 * misma visibilidad que los GET). 'respaldo' junta las que su rol puede ver; un tipo suelto fuera
 * de su alcance es 403.
 */
export async function hojasDeExportacion(trx: Transaction<BD>, cifrador: Cifrador, quien: QuienExporta, tipo: TipoExportacion, log?: RegistroAdvertencias): Promise<Hoja[]> {
  if (tipo !== 'respaldo' && !tipoPermitido(quien.rol, tipo)) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  const tipos = tipo === 'respaldo' ? ORDEN.filter((t) => tipoPermitido(quien.rol, t)) : [tipo];
  const hojas: Hoja[] = [];
  for (const t of tipos) hojas.push(marcarTruncada(await hojaDe(trx, cifrador, quien, t, log), log));
  return hojas;
}

export const MENSAJE_TRUNCADA = 'Exportación truncada a 100 000 filas';

/** Si la hoja llegó al tope de filas, agrega al final un aviso visible y deja una advertencia en el registro. */
export function marcarTruncada(hoja: Hoja, log?: RegistroAdvertencias): Hoja {
  if (hoja.filas.length < FILAS_MAXIMAS) return hoja;
  log?.warn({ evento: 'exportacion_truncada', hoja: hoja.nombre, filas: FILAS_MAXIMAS }, 'La hoja exportada alcanzó el tope de filas');
  return { ...hoja, filas: [...hoja.filas, [MENSAJE_TRUNCADA]] };
}

const NOMBRES_ARCHIVO = new Map<TipoExportacion, string>([
  ['respaldo', 'respaldo'], ['empresas', 'empresas'], ['solicitudes-registro', 'solicitudes_registro'], ['cuotas', 'cuotas'],
  ['importaciones-1', 'sujetas_a_cuota'], ['importaciones-2', 'sin_cuota'], ['importaciones-3', 'equipos'], ['usuarios', 'usuarios'], ['historial', 'historial'],
]);

/** UTOH_respaldo_AAAA-MM-DD.xlsx (nombre del frontend); las variantes sueltas cambian "respaldo" por su nombre. Solo ASCII. */
export function nombreArchivo(tipo: TipoExportacion, ahora: Date): string {
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
  return `UTOH_${NOMBRES_ARCHIVO.get(tipo) as string}_${dia}.xlsx`;
}

/** Deja constancia de la exportación en la bitácora (el frontend registra "Exportó respaldo a Excel"). */
export async function registrarExportacion(
  trx: Transaction<BD>,
  quien: { usuarioId: string; empresaId: string | null },
  apartado: Apartado | null,
  tipo: TipoExportacion,
  idPeticion: string,
): Promise<void> {
  const accion = tipo === 'respaldo' ? 'Exportó respaldo a Excel' : `Exportó a Excel: ${NOMBRES_ARCHIVO.get(tipo) as string}`;
  // Sin RETURNING: quien escribe puede no ver la fila que agrega (los admins no ven las de apartado nulo).
  await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, id_peticion)
    values (${quien.usuarioId}::uuid, ${quien.empresaId}::uuid, ${apartado}, 'general', ${accion}, ${idPeticion})`.execute(trx);
}
