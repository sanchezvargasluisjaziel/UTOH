import { sql, type Transaction } from 'kysely';
import { errorConfirmarFirma } from '../../auth/confirmacion.js';
import type { Cifrador } from '../../cripto/cifrado.js';
import type { Apartado, BD, RolUsuario } from '../../db/tipos.js';
import type { Firmador } from '../../firma/firmador.js';
import { registrarResolucion } from '../../firma/resoluciones.js';
import { ErrorNegocio } from '../../http/errores.js';
import { can, type Capacidad } from '../../politicas/can.js';
import { bitacora, etiquetaApartado, type ActorBitacora, type RegistroAdvertencias } from '../comun.js';
import { conflicto, fmtNum, invalido } from '../importaciones/validacion.js';
import { formatearRtn, normalizarRtn, recalcularEmpresa, REGEX_CORREO } from '../registro/servicio.js';
import type { CuerpoCambioEmpresa, RespuestaBaja, RespuestaEmpresa } from './esquemas.js';

export const MENSAJE_SIN_EMPRESA = 'No se encontró la empresa.';
export const MENSAJE_SIN_REGISTRO = 'No se encontró el registro.';
export const MENSAJE_SIN_PERMISO = 'No tienes permiso para esta acción.';
export const MENSAJE_YA_EN_BAJA = 'Ya está dado de baja.';
export const MENSAJE_NO_EN_BAJA = 'No está dado de baja.';
export const MENSAJE_MOTIVO = 'El motivo es obligatorio.';
const MAX_MOTIVO = 500;
export const MENSAJE_RESOLVIENDO = 'Hay una solicitud de la empresa resolviéndose en este momento. Intente de nuevo.';

// COMPANY_UNIQUE_STATUSES (validators.js:27): RTN y correo solo chocan con estas.
const ESTADOS_UNICOS = sql`('pendiente', 'activa', 'baja')`;

// ─── Lectura ────────────────────────────────────────────────────────────────────────────────

interface FilaEmpresa {
  id: string;
  nombre: string;
  rtn: string;
  correo: string | null;
  estado: RespuestaEmpresa['estado'];
  activo: boolean;
  baja_motivo: string | null;
  baja_en: Date | null;
  creada_en: Date;
  representante_cifrado: string | null;
  telefono_cifrado: string | null;
  direccion_cifrado: string | null;
}

const COLUMNAS = sql`id, nombre, rtn, correo::text as correo, estado, activo, baja_motivo, baja_en, creada_en,
  representante_cifrado, telefono_cifrado, direccion_cifrado`;

export interface QuienLee {
  rol: RolUsuario;
  empresaId: string | null;
}

/**
 * Representante, teléfono y dirección solo se descifran para el jefe y para la propia empresa
 * (decisión del plan); admins e ing reciben null. Un dato que no se puede descifrar sale null
 * (y se registra una advertencia): la salida nunca lleva el texto cifrado.
 */
function aSalida(f: FilaEmpresa, cifrador: Cifrador, quien: QuienLee, log?: RegistroAdvertencias): RespuestaEmpresa {
  const veDatos = quien.rol === 'jefe' || (quien.rol === 'empresa' && quien.empresaId === f.id);
  const claro = (cifrado: string | null, campo: string): string | null => {
    if (!veDatos || cifrado === null) return null;
    try {
      return cifrador.descifrar(cifrado, `empresas.${campo}.${f.id}`);
    } catch {
      // Una fila dañada no tira todo el listado: ese campo sale null y se avisa sin el valor.
      log?.warn({ evento: 'descifrado_fallido', empresaId: f.id, campo }, 'No se pudo descifrar un dato de la empresa');
      return null;
    }
  };
  return {
    id: f.id,
    nombre: f.nombre,
    rtn: f.rtn,
    correo: f.correo,
    estado: f.estado,
    activo: f.activo,
    bajaMotivo: f.baja_motivo,
    bajaEn: f.baja_en === null ? null : f.baja_en.toISOString(),
    creadaEn: f.creada_en.toISOString(),
    representante: claro(f.representante_cifrado, 'representante'),
    telefono: claro(f.telefono_cifrado, 'telefono'),
    direccion: claro(f.direccion_cifrado, 'direccion'),
  };
}

async function empresaPorId(trx: Transaction<BD>, cifrador: Cifrador, quien: QuienLee, id: string, log?: RegistroAdvertencias): Promise<RespuestaEmpresa> {
  const { rows } = await sql<FilaEmpresa>`select ${COLUMNAS} from utoh.empresas where id = ${id}::uuid`.execute(trx);
  return aSalida(rows[0] as FilaEmpresa, cifrador, quien, log);
}

export interface FiltroEmpresas {
  estado?: RespuestaEmpresa['estado'] | undefined;
  limite: number;
  desplazamiento: number;
}

/** Lo que la seguridad por fila deje ver a quien llama (la empresa, solo la suya). */
export async function listarEmpresas(trx: Transaction<BD>, cifrador: Cifrador, quien: QuienLee, f: FiltroEmpresas, log?: RegistroAdvertencias): Promise<RespuestaEmpresa[]> {
  const porEstado = f.estado ? sql`and estado = ${f.estado}` : sql``;
  const { rows } = await sql<FilaEmpresa>`select ${COLUMNAS} from utoh.empresas where true ${porEstado}
    order by lower(nombre), id limit ${f.limite} offset ${f.desplazamiento}`.execute(trx);
  return rows.map((r) => aSalida(r, cifrador, quien, log));
}

// ─── Edición (updateCompany, db.js:263-300, y validateCompanyData, validators.js:30-53) ─────

const limpiar = (v: string | undefined, actual: string): string => (v === undefined ? actual : v).trim();

/**
 * Solo el jefe edita empresas. Bloquea la fila, aplica los mensajes de validateCompanyData en su
 * orden y, si todo cabe, actualiza la empresa, el correo de su usuario y los datos personales
 * (cifrados con el contexto de cada campo). Lo que el cuerpo no trae se queda como estaba.
 */
export async function cambiarEmpresa(
  trx: Transaction<BD>,
  cifrador: Cifrador,
  actor: ActorBitacora,
  id: string,
  c: CuerpoCambioEmpresa,
  idPeticion: string,
  log?: RegistroAdvertencias,
): Promise<RespuestaEmpresa> {
  type Cifrados = Record<`${'representante' | 'telefono' | 'direccion'}_cifrado`, string | null>;
  const { rows: filas } = await sql<{ nombre: string; rtn: string; correo: string | null } & Cifrados>`select nombre, rtn, correo::text as correo,
    representante_cifrado, telefono_cifrado, direccion_cifrado
    from utoh.empresas where id = ${id}::uuid for no key update`.execute(trx);
  const actual = filas[0];
  if (!actual) throw new ErrorNegocio(MENSAJE_SIN_EMPRESA, 404);

  const nombre = limpiar(c.nombre, actual.nombre).replace(/\s+/g, ' ');
  const rtnEscrito = limpiar(c.rtn, actual.rtn);
  const correo = limpiar(c.correo, actual.correo ?? '').toLowerCase();

  if (nombre.length < 2) throw invalido('El nombre de la empresa es obligatorio (mínimo 2 caracteres).');
  if (nombre.length > 120) throw invalido('El nombre de la empresa no puede exceder 120 caracteres.');
  if (rtnEscrito === '') throw invalido('El RTN es obligatorio.');
  if (!/^[0-9 -]+$/.test(rtnEscrito)) throw invalido('El RTN solo puede contener números y guiones.');
  const rtn = formatearRtn(rtnEscrito);
  if (rtn === null) throw invalido('El RTN debe tener 14 dígitos (formato 0000-0000-000000).');

  // El nombre no se repite con ninguna otra empresa (incluidas sin_registro y baja); RTN y correo, solo con las de ESTADOS_UNICOS.
  const { rows: mismoNombre } = await sql`select 1 from utoh.empresas where id <> ${id}::uuid and lower(btrim(nombre)) = ${nombre.toLowerCase()}`.execute(trx);
  if (mismoNombre.length > 0) throw conflicto(`Ya existe una empresa llamada "${nombre}".`);
  const { rows: mismoRtn } = await sql`select 1 from utoh.empresas where id <> ${id}::uuid and estado in ${ESTADOS_UNICOS}
    and utoh.solo_digitos(rtn) = ${normalizarRtn(rtn)}`.execute(trx);
  if (mismoRtn.length > 0) throw conflicto(`El RTN "${rtn}" ya está registrado en otra empresa.`);
  if (correo !== '') {
    const { rows: mismoCorreo } = await sql`select 1 from utoh.empresas where id <> ${id}::uuid and estado in ${ESTADOS_UNICOS}
      and correo = ${correo}::public.citext`.execute(trx);
    if (mismoCorreo.length > 0) throw conflicto(`El correo "${correo}" ya está registrado en otra empresa.`);
    if (!REGEX_CORREO.test(correo)) throw invalido('Escribe un correo con formato válido.');
    // Solo el jefe edita empresas, así que este mensaje (con el correo) no revela nada a un tercero.
    const { rows: usuario } = await sql`select 1 from utoh.usuarios where correo = ${correo}::public.citext
      and not (rol = 'empresa' and empresa_id = ${id}::uuid)`.execute(trx);
    if (usuario.length > 0) throw conflicto(`El correo "${correo}" ya está registrado.`);
  }

  // Un dato personal igual al guardado no se vuelve a cifrar; uno que ya no se puede descifrar sí se reemplaza.
  const guardado = (cifrado: string | null, campo: string): string | null => {
    try {
      return cifrado === null ? '' : cifrador.descifrar(cifrado, `empresas.${campo}.${id}`);
    } catch {
      return null;
    }
  };
  const dato = (v: string | undefined, campo: 'representante' | 'telefono' | 'direccion'): ReturnType<typeof sql> | null => {
    if (v === undefined) return null;
    const limpio = v.trim();
    if (limpio === guardado(actual[`${campo}_cifrado`], campo)) return null;
    return sql`${sql.ref(`${campo}_cifrado`)} = ${limpio === '' ? null : cifrador.cifrar(limpio, `empresas.${campo}.${id}`)}`;
  };
  const cambios = [
    nombre === actual.nombre ? null : sql`nombre = ${nombre}`,
    rtn === actual.rtn ? null : sql`rtn = ${rtn}`,
    correo === (actual.correo ?? '') ? null : sql`correo = ${correo === '' ? null : correo}`,
    dato(c.representante, 'representante'),
    dato(c.telefono, 'telefono'),
    dato(c.direccion, 'direccion'),
  ].filter((x): x is ReturnType<typeof sql> => x !== null);
  // Guardar sin cambiar nada no deja movimiento.
  if (cambios.length === 0) return empresaPorId(trx, cifrador, { rol: 'jefe', empresaId: null }, id, log);
  await sql`update utoh.empresas set ${sql.join(cambios)} where id = ${id}::uuid`.execute(trx);
  if (c.correo !== undefined) {
    await sql`update utoh.usuarios set correo = ${correo === '' ? null : correo} where rol = 'empresa' and empresa_id = ${id}::uuid`.execute(trx);
  }
  const renombrada = actual.nombre !== nombre ? `Cambió el nombre de "${actual.nombre}" a "${nombre}". ` : '';
  await bitacora(trx, actor, 'edicion', id, null, `${renombrada}Editó empresa "${nombre}" (RTN ${rtn})`, { empresa: id }, idPeticion);
  return empresaPorId(trx, cifrador, { rol: 'jefe', empresaId: null }, id, log);
}

// ─── Bajas y reactivaciones (deactivateEntity y reactivateEntity, db.js:147-253) ────────────

export type TipoBaja = RespuestaBaja['tipo'];
export type AccionBaja = RespuestaBaja['accion'];
const TIPOS: readonly string[] = ['empresa', 'sustancia', 'cuota', 'asignacion'];

interface Objetivo {
  tipo: TipoBaja;
  id: string;
  activo: boolean;
  /** Descripción para la bitácora (bajaTarget.label). */
  etiqueta: string;
  /** Apartado del objeto, que decide qué admin puede tocarlo; null en las empresas. */
  apartado: Apartado | null;
  empresaId: string | null;
  /** Solo empresas: el RTN, que es el folio de la resolución. */
  rtn: string | null;
  /** Para el bloqueo de baja de una cuota. */
  cuota: { empresaId: string; sustanciaId: string; anio: number; empresa: string; sustancia: string } | null;
  nombre: string;
}

/** Capacidad que pide cada tipo (bajaCapability, db.js:114-120). */
function capacidadDe(tipo: TipoBaja): Capacidad {
  return tipo === 'empresa' ? 'editCompanies' : tipo === 'sustancia' ? 'editCatalog' : 'editQuotas';
}

/** Busca y bloquea (for no key update en empresas y usuarios, for update en el resto) el objeto; la seguridad por fila decide si quien llama lo ve. */
async function cargarObjetivo(trx: Transaction<BD>, tipo: TipoBaja, id: string): Promise<Objetivo | null> {
  if (tipo === 'empresa') {
    const { rows } = await sql<{ nombre: string; rtn: string; estado: string }>`select nombre, rtn, estado from utoh.empresas
      where id = ${id}::uuid for no key update`.execute(trx);
    const f = rows[0];
    return f ? { tipo, id, activo: f.estado !== 'baja', etiqueta: `la empresa "${f.nombre}"`, apartado: null, empresaId: id, rtn: f.rtn, cuota: null, nombre: f.nombre } : null;
  }
  if (tipo === 'sustancia') {
    const { rows } = await sql<{ nombre: string; apartado: Apartado; activo: boolean }>`select nombre, apartado, activo from utoh.sustancias
      where id = ${id}::uuid for update`.execute(trx);
    const f = rows[0];
    return f ? { tipo, id, activo: f.activo, etiqueta: `"${f.nombre}" (${etiquetaApartado(f.apartado)})`, apartado: f.apartado, empresaId: null, rtn: null, cuota: null, nombre: f.nombre } : null;
  }
  if (tipo === 'cuota') {
    const { rows } = await sql<{ empresa_id: string; sustancia_id: string; anio: number; activo: boolean; empresa: string; sustancia: string }>`
      select c.empresa_id, c.sustancia_id, c.anio, c.activo, e.nombre as empresa, s.nombre as sustancia
      from utoh.cuotas c join utoh.empresas e on e.id = c.empresa_id join utoh.sustancias s on s.id = c.sustancia_id
      where c.id = ${id}::uuid for update of c`.execute(trx);
    const f = rows[0];
    return f
      ? {
          tipo, id, activo: f.activo, etiqueta: `la cuota de ${f.empresa} (${f.sustancia}, AF ${f.anio})`, apartado: '1', empresaId: f.empresa_id, rtn: null, nombre: f.empresa,
          cuota: { empresaId: f.empresa_id, sustanciaId: f.sustancia_id, anio: f.anio, empresa: f.empresa, sustancia: f.sustancia },
        }
      : null;
  }
  const { rows } = await sql<{ empresa_id: string; apartado: Apartado; activo: boolean; empresa: string; sustancia: string }>`
    select a.empresa_id, a.apartado, a.activo, e.nombre as empresa, s.nombre as sustancia
    from utoh.asignaciones a join utoh.empresas e on e.id = a.empresa_id join utoh.sustancias s on s.id = a.sustancia_id
    where a.id = ${id}::uuid for update of a`.execute(trx);
  const f = rows[0];
  return f
    ? { tipo, id, activo: f.activo, etiqueta: `la asignación de ${f.empresa} (${f.sustancia}, ${etiquetaApartado(f.apartado)})`, apartado: f.apartado, empresaId: f.empresa_id, rtn: null, cuota: null, nombre: f.empresa }
    : null;
}

/** deactivationBlocker (db.js:122-141): el motivo por el que no se puede dar de baja, o null. */
async function impedimento(trx: Transaction<BD>, o: Objetivo): Promise<string | null> {
  if (o.tipo === 'cuota' && o.cuota) {
    const { rows } = await sql<{ usado: number; pendiente: number }>`select usado_tm::float8 as usado, pendiente_tm::float8 as pendiente
      from utoh.saldo_cuota(${o.cuota.empresaId}::uuid, ${o.cuota.sustanciaId}::uuid, ${o.cuota.anio}::int)`.execute(trx);
    const s = rows[0] as { usado: number; pendiente: number };
    if (s.usado > 0) return `${o.cuota.empresa} ya importó ${fmtNum(s.usado)} TM de ${o.cuota.sustancia} en el AF ${o.cuota.anio}. Anule primero esas importaciones.`;
    if (s.pendiente > 0) return `${o.cuota.empresa} tiene ${fmtNum(s.pendiente)} TM de ${o.cuota.sustancia} en solicitudes pendientes en el AF ${o.cuota.anio}. Deben resolverse primero.`;
  }
  if (o.tipo === 'sustancia') {
    const { rows } = await sql<{ n: number }>`select count(*)::int as n from utoh.importaciones
      where sustancia_id = ${o.id}::uuid and estado = 'pendiente'`.execute(trx);
    const n = (rows[0] as { n: number }).n;
    if (n > 0) return `"${o.nombre}" tiene ${n} solicitud(es) de importación pendientes. Deben resolverse primero.`;
  }
  return null;
}

export interface DatosAccion {
  accion: AccionBaja;
  tipo: string;
  id: string;
  motivo: string;
  rol: RolUsuario;
}

/** Bloquea sin esperar las solicitudes pendientes de la empresa (el `_resolving` del frontend, db.js:133-137). */
async function bloquearSolicitudesPendientes(trx: Transaction<BD>, empresaId: string): Promise<void> {
  try {
    await sql`select id from utoh.solicitudes_registro where empresa_id = ${empresaId}::uuid and estado = 'pendiente' for update nowait`.execute(trx);
    await sql`select id from utoh.importaciones where empresa_id = ${empresaId}::uuid and estado = 'pendiente' for update nowait`.execute(trx);
  } catch (error) {
    // 55P03: otra transacción tiene una de esas filas. La transacción queda abortada y la ruta la revierte.
    if ((error as { code?: unknown }).code === '55P03') throw conflicto(MENSAJE_RESOLVIENDO);
    throw error;
  }
}

/**
 * Todas las comprobaciones de deactivateEntity y reactivateEntity, en su orden, sobre el objeto ya
 * bloqueado. Para las empresas corre además como `bloquear` de la ruta, antes de gastar el código
 * TOTP; el permiso de editCompanies se revisa antes de buscar nada, para que quien no lo tiene
 * nunca llegue a gastar un código. 400 tipo o motivo, 403 permiso, 404 no existe, 409 estado.
 */
export async function prepararAccion(trx: Transaction<BD>, d: DatosAccion): Promise<Objetivo> {
  if (!TIPOS.includes(d.tipo)) throw invalido('Tipo no válido.');
  const tipo = d.tipo as TipoBaja;
  if (tipo === 'empresa' && !can({ rol: d.rol }, capacidadDe(tipo), null)) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  // Orden de candados: solicitud (de registro o de importación) y después empresa, el mismo que
  // usan la resolución de un registro y los vencimientos. Al revés, una baja y una resolución
  // simultáneas se esperarían entre sí (40P01). nowait: si alguna se está resolviendo, 409.
  if (tipo === 'empresa' && d.accion === 'baja') await bloquearSolicitudesPendientes(trx, d.id);
  const objetivo = await cargarObjetivo(trx, tipo, d.id);
  if (!objetivo) throw new ErrorNegocio(MENSAJE_SIN_REGISTRO, 404);
  if (!can({ rol: d.rol }, capacidadDe(tipo), objetivo.apartado)) throw new ErrorNegocio(MENSAJE_SIN_PERMISO, 403);
  if (d.motivo.trim() === '') throw invalido(MENSAJE_MOTIVO);
  if (d.motivo.trim().length > MAX_MOTIVO) throw invalido(`El motivo no puede exceder ${MAX_MOTIVO} caracteres.`);
  if (d.accion === 'baja') {
    if (!objetivo.activo) throw conflicto(MENSAJE_YA_EN_BAJA);
    const bloqueo = await impedimento(trx, objetivo);
    if (bloqueo !== null) throw conflicto(bloqueo);
  } else if (objetivo.activo) {
    throw conflicto(MENSAJE_NO_EN_BAJA);
  }
  return objetivo;
}

const TABLAS = {
  sustancia: sql`utoh.sustancias`,
  cuota: sql`utoh.cuotas`,
  asignacion: sql`utoh.asignaciones`,
} as const;

export interface DatosEjecucion extends DatosAccion {
  usuarioId: string;
  idPeticion: string;
  /** Solo en las empresas, que se firman. */
  confirmadoMfaEn: Date | null;
}

export type ResultadoAccion = RespuestaBaja & {
  /** Usuarios de la empresa dada de baja: la ruta les cierra la sesión una vez confirmada la base. */
  usuariosASacar: string[];
};

interface Cancelada {
  clase: 'registro' | 'importación';
  folio: string;
  apartado: Apartado;
}

/**
 * Cancela lo pendiente de la empresa a nombre del jefe, que es quien la da de baja, y descarta (con
 * su contraseña) la propuesta de registro que esas solicitudes llevaran. La propuesta se bloquea
 * aquí después de la empresa, al revés que al resolver (solicitud, propuesta, empresa), sin riesgo
 * de interbloqueo: quien quiera la propuesta pasa antes por una de sus solicitudes pendientes, y
 * esta transacción ya las tiene todas (bloquearSolicitudesPendientes). Devuelve lo que canceló, para
 * la bitácora.
 */
async function cancelarPendientes(trx: Transaction<BD>, empresaId: string, usuarioId: string): Promise<Cancelada[]> {
  const { rows: canceladas } = await sql<{ id: string; folio: string; apartado: Apartado }>`update utoh.solicitudes_registro
    set estado = 'cancelada', resuelta_por = ${usuarioId}::uuid, motivo = 'Empresa dada de baja'
    where empresa_id = ${empresaId}::uuid and estado = 'pendiente' returning id, folio, apartado`.execute(trx);
  for (const s of canceladas) await sql`select utoh.propuesta_cerrar(${s.id}::uuid)`.execute(trx);
  const { rows: importaciones } = await sql<{ folio: string; apartado: Apartado }>`update utoh.importaciones set estado = 'cancelada', resuelta_por = ${usuarioId}::uuid
    where empresa_id = ${empresaId}::uuid and estado = 'pendiente' returning folio_solicitud as folio, apartado`.execute(trx);
  const porFolio = (a: { folio: string }, b: { folio: string }): number => (a.folio < b.folio ? -1 : 1);
  return [
    ...canceladas.sort(porFolio).map(({ folio, apartado }): Cancelada => ({ clase: 'registro', folio, apartado })),
    ...importaciones.sort(porFolio).map(({ folio, apartado }): Cancelada => ({ clase: 'importación', folio, apartado })),
  ];
}

/**
 * Da de baja o reactiva. Cuota, sustancia y asignación solo escriben en bajas (más su propia fila
 * y la bitácora). La empresa además firma una resolución, inactiva a su usuario y cancela sus
 * solicitudes pendientes; al reactivarla se recalcula como tras una aprobación de registro. Orden
 * de las cadenas: resoluciones, bajas y, al final, la bitácora (la más concurrida).
 */
export async function ejecutarAccion(trx: Transaction<BD>, firmador: Firmador, d: DatosEjecucion): Promise<ResultadoAccion> {
  const o = await prepararAccion(trx, d);
  const motivo = d.motivo.trim();
  const esBaja = d.accion === 'baja';
  let codigoCorto: string | null = null;
  let usuariosASacar: string[] = [];
  let canceladas: Cancelada[] = [];

  if (o.tipo === 'empresa') {
    const confirmadoMfaEn = d.confirmadoMfaEn;
    if (confirmadoMfaEn === null) throw errorConfirmarFirma();
    const { rows: autor } = await sql<{ usuario: string }>`select usuario::text as usuario from utoh.usuarios where id = ${d.usuarioId}::uuid`.execute(trx);
    const firma = await registrarResolucion(trx, firmador, {
      tipoObjeto: 'empresa',
      objetoId: o.id,
      folio: o.rtn,
      decision: d.accion === 'baja' ? 'baja' : 'reactivacion',
      motivo,
      usuarioId: d.usuarioId,
      usuarioNombre: (autor[0] as { usuario: string }).usuario,
      empresaId: o.id,
      apartado: null,
      confirmadoMfaEn,
    });
    codigoCorto = firma.codigoCorto;
    if (esBaja) {
      const { rows: usuarios } = await sql<{ id: string }>`select id from utoh.usuarios where rol = 'empresa' and empresa_id = ${o.id}::uuid`.execute(trx);
      usuariosASacar = usuarios.map((u) => u.id);
      await sql`update utoh.empresas set estado = 'baja', activo = false, baja_motivo = ${motivo}, baja_en = now() where id = ${o.id}::uuid`.execute(trx);
      await sql`update utoh.usuarios set activo = false where rol = 'empresa' and empresa_id = ${o.id}::uuid`.execute(trx);
      canceladas = await cancelarPendientes(trx, o.id, d.usuarioId);
    } else {
      // Activa si tiene un apartado aprobado; si no, sin_registro (recalcularEmpresa no toca las que están en baja).
      await sql`update utoh.empresas set estado = 'sin_registro', activo = true, baja_motivo = null, baja_en = null where id = ${o.id}::uuid`.execute(trx);
      await recalcularEmpresa(trx, o.id);
    }
  } else {
    const tabla = TABLAS[o.tipo];
    await (esBaja
      ? sql`update ${tabla} set activo = false, baja_motivo = ${motivo}, baja_en = now() where id = ${o.id}::uuid`
      : sql`update ${tabla} set activo = true, baja_motivo = null, baja_en = null where id = ${o.id}::uuid`).execute(trx);
  }

  await sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
    values (${o.tipo}, ${o.id}::uuid, ${d.accion}, ${motivo}, ${d.usuarioId}::uuid, ${o.empresaId}::uuid, ${o.apartado})`.execute(trx);
  const jefe: ActorBitacora = { usuarioId: d.usuarioId, empresaId: null };
  for (const x of canceladas) {
    await bitacora(trx, jefe, 'cancelacion', o.empresaId, x.apartado,
      `Canceló la solicitud de ${x.clase} [${x.folio}] de "${o.nombre}" porque la empresa se dio de baja`,
      { folio: x.folio, apartado: x.apartado }, d.idPeticion);
  }
  const firma = codigoCorto === null ? '' : `. Firma ${codigoCorto}`;
  await bitacora(trx, jefe, esBaja ? 'baja' : 'reactivacion', o.empresaId, o.apartado,
    `${esBaja ? 'Dio de baja' : 'Reactivó'} ${o.etiqueta}. Motivo: ${motivo}${firma}`,
    { tipo: o.tipo, objeto: o.id }, d.idPeticion);
  return { tipo: o.tipo, id: o.id, accion: d.accion, motivo, codigoCorto, usuariosASacar };
}
