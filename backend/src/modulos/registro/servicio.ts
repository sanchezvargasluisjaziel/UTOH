import type { Redis } from 'ioredis';
import { sql, type Kysely, type Transaction } from 'kysely';
import { hashContrasena, validarContrasenaNueva } from '../../auth/contrasenas.js';
import type { Cifrador } from '../../cripto/cifrado.js';
import type { Apartado, BD } from '../../db/tipos.js';
import type { Firmador } from '../../firma/firmador.js';
import { COLUMNAS_RESOLUCION, resolucionDe, unionResoluciones, type FilaResolucion } from '../../firma/lectura.js';
import { registrarResolucion } from '../../firma/resoluciones.js';
import { contar } from '../../http/contador.js';
import { demasiadas, ErrorNegocio } from '../../http/errores.js';
import { bitacora, etiquetaApartado, type ActorBitacora } from '../comun.js';
import {
  asentarDecisionSinRevision, COLUMNAS_REVISION, registrarRevision, revisionDe, unionRevision, type DatosRevisar, type FilaRevision, type SolicitudRevisada,
} from '../revision.js';
import type { CuerpoRegistro, RespuestaSolicitud } from './esquemas.js';

type BloqueEmpresa = NonNullable<RespuestaSolicitud['anterior']>;

export const MENSAJE_BAJA = 'Tu empresa está dada de baja. Comunícate con la UTOH.';
export const MENSAJE_GENERICO = 'No se pudo completar el registro con esos datos.';
export const MENSAJE_LIMITE_REGISTRO = 'Demasiados registros desde esta conexión. Intenta más tarde.';
export const MENSAJE_REGISTRO_EXISTENTE =
  'Tu solicitud quedó registrada. Al aprobarse podrás entrar con tu usuario anterior y la contraseña que acabas de elegir.';
export const MENSAJE_REGISTRO_EN_CURSO = 'Ya hay una solicitud de registro en curso para esta empresa.';
export const MENSAJE_PROPUESTA_VIEJA = 'La empresa ya tiene un registro aprobado; esta solicitud trae datos distintos.';
export const MENSAJE_SIN_SOLICITUD = 'No se encontró la solicitud.';
export const MENSAJE_SIN_PERMISO_ACCION = 'No tienes permiso para esta acción.';
const MENSAJE_SIN_APARTADO_DISPONIBLE = 'Elige al menos un apartado disponible.';
export const MENSAJE_UN_APARTADO =
  'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.';

export const REGEX_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const APARTADOS_VALIDOS = ['1', '2', '3'];

export const MAX_REGISTROS_POR_IP = 5;
const VENTANA_REGISTRO_S = 3600;
const MAX_INTENTOS_USUARIO = 50;

// ─── Datos del registro (validators.js:34-50 y requests.js:69-144) ─────────────────────────

/** Solo dígitos: se quitan espacios y guiones (normalizeRTN). */
export const normalizarRtn = (rtn: string): string => rtn.replace(/[\s-]/g, '');

/** 0000-0000-000000, o null si no son exactamente 14 dígitos (formatRTN). */
export function formatearRtn(rtn: string): string | null {
  const d = normalizarRtn(rtn);
  return /^\d{14}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 8)}-${d.slice(8)}` : null;
}

/** Usuario de una empresa (companyUsername, js/core/migrate.js:39-55) sin el sufijo de repetidos. */
export function usuarioBase(nombre: string): string {
  const base = nombre
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return base === '' ? 'empresa' : base;
}

export interface DatosEmpresa {
  nombre: string;
  rtn: string;
  correo: string;
  representante: string;
  telefono: string;
  direccion: string;
  contrasena: string;
  apartados: Apartado[];
}

const invalido = (mensaje: string): ErrorNegocio => new ErrorNegocio(mensaje, 400);

/**
 * Limpia y valida lo que escribe quien se registra, con los mensajes y el orden del frontend. La
 * contraseña sigue las reglas de la API (12 a 128, sin comunes) y no el mínimo de 8 del frontend.
 */
export function validarRegistro(cuerpo: CuerpoRegistro): DatosEmpresa {
  const nombre = cuerpo.nombre.trim().replace(/\s+/g, ' ');
  const correo = cuerpo.correo.trim().toLowerCase();
  const representante = cuerpo.representante.trim();
  const telefono = cuerpo.telefono.trim();
  const direccion = cuerpo.direccion.trim();
  const rtnEscrito = cuerpo.rtn.trim();
  // El registro (inicial o de una empresa sin_registro) pide exactamente un apartado; repetir el mismo
  // cuenta como uno. Los demás se piden ya registrada (solicitarApartado).
  const pedidos = [...new Set(cuerpo.apartados)];
  const apartados = pedidos.filter((a): a is Apartado => APARTADOS_VALIDOS.includes(a));

  if (nombre.length < 2) throw invalido('El nombre de la empresa es obligatorio (mínimo 2 caracteres).');
  if (nombre.length > 120) throw invalido('El nombre de la empresa no puede exceder 120 caracteres.');
  if (rtnEscrito === '') throw invalido('El RTN es obligatorio.');
  if (!/^[0-9 -]+$/.test(rtnEscrito)) throw invalido('El RTN solo puede contener números y guiones.');
  const rtn = formatearRtn(rtnEscrito);
  if (rtn === null) throw invalido('El RTN debe tener 14 dígitos (formato 0000-0000-000000).');
  if (representante === '') throw invalido('El representante legal es obligatorio.');
  if (correo === '') throw invalido('El correo es obligatorio.');
  if (!REGEX_CORREO.test(correo)) throw invalido('Escribe un correo con formato válido.');
  if (telefono === '') throw invalido('El teléfono es obligatorio.');
  if (direccion === '') throw invalido('La dirección es obligatoria.');
  const errorContrasena = validarContrasenaNueva(cuerpo.contrasena);
  if (errorContrasena !== null) throw invalido(errorContrasena);
  if (pedidos.length > 1) throw invalido(MENSAJE_UN_APARTADO);
  if (apartados.length === 0) throw invalido('Elige un apartado.');
  return { nombre, rtn, correo, representante, telefono, direccion, contrasena: cuerpo.contrasena, apartados };
}

// ─── Límite por IP ──────────────────────────────────────────────────────────────────────────

// Contador de ventana fija: INCR y, si es el primero, EXPIRE, en un solo paso atómico.
/** Cuenta un intento de registro de esa IP (su HMAC); 429 desde el sexto en una hora. */
export async function contarRegistroPorIp(redis: Redis, ipHmac: string): Promise<void> {
  const { n, restanteS } = await contar(redis, `utoh:registro_ip:${ipHmac}`, VENTANA_REGISTRO_S);
  if (n > MAX_REGISTROS_POR_IP) throw demasiadas(MENSAJE_LIMITE_REGISTRO, restanteS);
}

// ─── Alta de empresa ────────────────────────────────────────────────────────────────────────

export interface DepsRegistro {
  db: Kysely<BD>;
  cifrador: Cifrador;
}

interface ErrorPg {
  code?: string;
  constraint?: string;
  message?: string;
}

const REINTENTAR = Symbol('reintentar');

/** Traduce el error de Postgres al del frontend; REINTENTAR si solo chocó el nombre de usuario. */
function traducirErrorRegistro(error: unknown, d: DatosEmpresa): unknown {
  const { code, constraint, message } = (typeof error === 'object' && error !== null ? error : {}) as ErrorPg;
  if (code === 'P0001' && message === MENSAJE_BAJA) return new ErrorNegocio(MENSAJE_BAJA, 403);
  // La empresa sin_registro ya tiene un registro esperando al jefe (registrar_empresa, 0009).
  if (code === 'P0001' && message === MENSAJE_REGISTRO_EN_CURSO) return new ErrorNegocio(MENSAJE_REGISTRO_EN_CURSO, 409);
  if (code === '22023') {
    if (message === MENSAJE_SIN_APARTADO_DISPONIBLE) return new ErrorNegocio(MENSAJE_SIN_APARTADO_DISPONIBLE, 400);
    // El id dejó de corresponder a RTN y correo: alguien más registró lo mismo a la vez.
    return new ErrorNegocio(MENSAJE_GENERICO, 409);
  }
  if (code !== '23505') return error;
  if (constraint === 'usuarios_usuario_unico') return REINTENTAR;
  // validateCompanyData (validators.js:42-47): el mensaje lleva el valor que escribió quien llama.
  if (constraint === 'empresas_nombre_unico') return new ErrorNegocio(`Ya existe una empresa llamada "${d.nombre}".`, 409);
  if (constraint === 'empresas_rtn_unico') return new ErrorNegocio(`El RTN "${d.rtn}" ya está registrado en otra empresa.`, 409);
  // El correo no se repite en el mensaje: confirmaría que ese correo ya tiene cuenta (spec §7).
  if (constraint === 'empresas_correo_unico' || constraint === 'usuarios_correo_unico') return new ErrorNegocio(MENSAJE_GENERICO, 409);
  return error;
}

/**
 * Registra una empresa y sus solicitudes. registro_preparar decide qué empresa se usa (la sin_registro
 * del mismo RTN o correo, o una nueva); su id solo se usa aquí para cifrar y nunca sale en la
 * respuesta. Si la empresa ya existía, la base no la modifica ni toca a su usuario: guarda lo
 * propuesto con las solicitudes hasta que el jefe apruebe, y la respuesta no trae el usuario
 * existente sino un mensaje. Cada intento va en su propia transacción: si el nombre de usuario ya
 * existe se reintenta con el sufijo .2, .3… (los folios y todo lo demás se revierten).
 */
export async function registrarEmpresa(
  deps: DepsRegistro,
  d: DatosEmpresa,
  idPeticion: string,
  ipHmac: string,
): Promise<{ folios: string[]; usuario: string | null; mensaje?: string }> {
  const hash = await hashContrasena(d.contrasena);
  const base = usuarioBase(d.nombre);
  for (let n = 1; n <= MAX_INTENTOS_USUARIO; n += 1) {
    const candidato = n === 1 ? base : `${base}.${n}`;
    try {
      return await deps.db.transaction().execute(async (trx) => {
        const { rows: previo } = await sql<{ id: string }>`select utoh.registro_preparar(${d.rtn}, ${d.correo}) as id`.execute(trx);
        const id = (previo[0] as { id: string }).id;
        const representante = deps.cifrador.cifrar(d.representante, `empresas.representante.${id}`);
        const telefono = deps.cifrador.cifrar(d.telefono, `empresas.telefono.${id}`);
        const direccion = deps.cifrador.cifrar(d.direccion, `empresas.direccion.${id}`);
        const { rows: solicitudes } = await sql<{ folio: string; apartado: string }>`select folio, apartado from utoh.registrar_empresa(
          ${id}::uuid, ${d.nombre}, ${d.rtn}, ${d.correo}, ${representante}, ${telefono}, ${direccion},
          ${candidato}, ${hash}, ${d.apartados}::text[], ${idPeticion}, ${ipHmac})`.execute(trx);
        const { rows: reutiliza } = await sql<{ r: boolean }>`select utoh.registro_reutiliza(${id}::uuid) as r`.execute(trx);
        const folios = solicitudes.map((s) => s.folio);
        return reutiliza[0]?.r === true ? { folios, usuario: null, mensaje: MENSAJE_REGISTRO_EXISTENTE } : { folios, usuario: candidato };
      });
    } catch (error) {
      const traducido = traducirErrorRegistro(error, d);
      if (traducido !== REINTENTAR) throw traducido;
    }
  }
  throw new ErrorNegocio(MENSAJE_GENERICO, 409);
}

// ─── Solicitudes ────────────────────────────────────────────────────────────────────────────

interface FilaSolicitud extends FilaResolucion, FilaRevision {
  id: string;
  folio: string;
  empresa_id: string;
  empresa_nombre: string;
  apartado: Apartado;
  estado: RespuestaSolicitud['estado'];
  creada_en: Date;
  vence_en: Date;
  resuelta_en: Date | null;
  motivo: string | null;
  reutiliza: boolean;
  // Lo siguiente solo viene lleno para el jefe y mientras la propuesta siga abierta.
  propuesta_abierta: boolean;
  anterior_nombre: string;
  anterior_rtn: string;
  anterior_correo: string | null;
  anterior_representante_cifrado: string | null;
  anterior_telefono_cifrado: string | null;
  anterior_direccion_cifrado: string | null;
  propuesta_nombre: string | null;
  propuesta_rtn: string | null;
  propuesta_correo: string | null;
  propuesta_representante_cifrado: string | null;
  propuesta_telefono_cifrado: string | null;
  propuesta_direccion_cifrado: string | null;
}

// Una pendiente con el plazo cumplido ya cuenta como vencida, aunque la tarea aún no la barrió.
const ESTADO_EFECTIVO = sql`(case when s.estado = 'pendiente' and s.vence_en <= now() then 'vencida' else s.estado end)`;
// La propuesta se une por la izquierda: la seguridad por fila solo se la muestra al jefe. El hash
// de la contraseña propuesta no se selecciona (utoh_app ni siquiera tiene permiso sobre esa columna).
const COLUMNAS = sql`s.id, s.folio, s.empresa_id, e.nombre as empresa_nombre, s.apartado, ${ESTADO_EFECTIVO} as estado,
  s.creada_en, s.vence_en, s.resuelta_en, s.motivo, s.propuesta_id is not null as reutiliza,
  (p.id is not null and p.cerrada_en is null) as propuesta_abierta,
  e.nombre as anterior_nombre, e.rtn as anterior_rtn, e.correo::text as anterior_correo,
  e.representante_cifrado as anterior_representante_cifrado, e.telefono_cifrado as anterior_telefono_cifrado,
  e.direccion_cifrado as anterior_direccion_cifrado,
  p.nombre as propuesta_nombre, p.rtn as propuesta_rtn, p.correo::text as propuesta_correo,
  p.representante_cifrado as propuesta_representante_cifrado, p.telefono_cifrado as propuesta_telefono_cifrado,
  p.direccion_cifrado as propuesta_direccion_cifrado, ${COLUMNAS_RESOLUCION}, ${COLUMNAS_REVISION}`;
const UNIONES = sql`from utoh.solicitudes_registro s
  join utoh.empresas e on e.id = s.empresa_id
  left join utoh.propuestas_registro p on p.id = s.propuesta_id
  ${unionResoluciones('registro', sql`s.id`)} ${unionRevision('registro', sql`s.id`)}`;

interface QuienVe {
  rol: string;
  cifrador: Cifrador;
  log?: { warn: (o: object, m: string) => void };
}

/** Descifra con el contexto de la empresa; un dato dañado sale null y se avisa sin su valor. */
function descifrar(q: QuienVe, cifrado: string | null, campo: string, empresaId: string): string | null {
  if (cifrado === null) return null;
  try {
    return q.cifrador.descifrar(cifrado, `empresas.${campo}.${empresaId}`);
  } catch {
    q.log?.warn({ evento: 'descifrado_fallido', empresaId, campo }, 'No se pudo descifrar un dato de la solicitud de registro');
    return null;
  }
}

// Solo el jefe ve los bloques, y solo mientras la propuesta esté abierta; sin quien (la respuesta de
// una acción que cierra la propuesta) salen null.
function bloques(f: FilaSolicitud, q: QuienVe | undefined): Pick<RespuestaSolicitud, 'anterior' | 'propuesta'> {
  if (q === undefined || q.rol !== 'jefe' || !f.reutiliza || !f.propuesta_abierta) return { anterior: null, propuesta: null };
  const d = (c: string | null, campo: string): string | null => descifrar(q, c, campo, f.empresa_id);
  const anterior: BloqueEmpresa = {
    nombre: f.anterior_nombre,
    correo: f.anterior_correo,
    rtn: f.anterior_rtn,
    representante: d(f.anterior_representante_cifrado, 'representante'),
    telefono: d(f.anterior_telefono_cifrado, 'telefono'),
    direccion: d(f.anterior_direccion_cifrado, 'direccion'),
  };
  const propuesta: BloqueEmpresa = {
    nombre: f.propuesta_nombre as string,
    correo: f.propuesta_correo,
    rtn: f.propuesta_rtn as string,
    representante: d(f.propuesta_representante_cifrado, 'representante'),
    telefono: d(f.propuesta_telefono_cifrado, 'telefono'),
    direccion: d(f.propuesta_direccion_cifrado, 'direccion'),
  };
  return { anterior, propuesta };
}

function aSalida(f: FilaSolicitud, q?: QuienVe): RespuestaSolicitud {
  return {
    ...bloques(f, q),
    reutiliza: f.reutiliza,
    id: f.id,
    folio: f.folio,
    empresaId: f.empresa_id,
    empresaNombre: f.empresa_nombre,
    apartado: f.apartado,
    estado: f.estado,
    creadaEn: f.creada_en.toISOString(),
    venceEn: f.vence_en.toISOString(),
    resueltaEn: f.resuelta_en === null ? null : f.resuelta_en.toISOString(),
    motivo: f.motivo,
    resolucion: resolucionDe(f),
    revision: revisionDe(f),
  };
}

async function solicitudPorId(trx: Transaction<BD>, id: string): Promise<RespuestaSolicitud | null> {
  const { rows } = await sql<FilaSolicitud>`select ${COLUMNAS} ${UNIONES} where s.id = ${id}::uuid`.execute(trx);
  return rows[0] ? aSalida(rows[0]) : null;
}

export type { QuienVe };

export interface FiltroSolicitudes {
  apartado?: Apartado | undefined;
  estado?: RespuestaSolicitud['estado'] | undefined;
  limite: number;
  desplazamiento: number;
}

/** Lo que la seguridad por fila deje ver a quien llama, con los filtros pedidos. */
export async function listarSolicitudes(trx: Transaction<BD>, f: FiltroSolicitudes, quien: QuienVe): Promise<RespuestaSolicitud[]> {
  const porApartado = f.apartado ? sql`and s.apartado = ${f.apartado}` : sql``;
  const porEstado = f.estado ? sql`and ${ESTADO_EFECTIVO} = ${f.estado}` : sql``;
  const { rows } = await sql<FilaSolicitud>`select ${COLUMNAS} ${UNIONES}
    where true ${porApartado} ${porEstado}
    order by s.creada_en desc, s.id limit ${f.limite} offset ${f.desplazamiento}`.execute(trx);
  return rows.map((r) => aSalida(r, quien));
}

/** Apartado adicional desde el portal de la empresa en sesión (requestAdditionalModule). */
export async function solicitarApartado(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  rol: string,
  apartado: string,
  idPeticion: string,
): Promise<RespuestaSolicitud> {
  if (rol !== 'empresa' || actor.empresaId === null) throw new ErrorNegocio(MENSAJE_SIN_PERMISO_ACCION, 403);
  const empresaId = actor.empresaId;
  const { rows: empresa } = await sql<{ nombre: string; estado: string }>`select nombre, estado from utoh.empresas where id = ${empresaId}::uuid`.execute(trx);
  if (!empresa[0] || empresa[0].estado === 'baja') throw new ErrorNegocio('La empresa no puede solicitar apartados.', 409);
  if (!APARTADOS_VALIDOS.includes(apartado)) throw invalido('Apartado no válido.');
  const { rows: previas } = await sql<{ estado: string }>`select estado from utoh.solicitudes_registro
    where empresa_id = ${empresaId}::uuid and apartado = ${apartado} and estado in ('aprobada', 'pendiente')`.execute(trx);
  if (previas.some((p) => p.estado === 'aprobada')) throw new ErrorNegocio('Tu empresa ya tiene aprobado este apartado.', 409);
  if (previas.length > 0) throw new ErrorNegocio('Ya tienes una solicitud pendiente para este apartado.', 409);

  const { rows: anio } = await sql<{ a: number }>`select extract(year from now() at time zone 'UTC')::int as a`.execute(trx);
  const { rows: numero } = await sql<{ n: string }>`select utoh.siguiente_numero(${`SOL-REG-${anio[0]?.a}`}) as n`.execute(trx);
  const folio = `SOL-REG-${anio[0]?.a}-${String(numero[0]?.n).padStart(6, '0')}`;
  const { rows: nueva } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
    values (${folio}, ${empresaId}::uuid, ${apartado}) returning id`.execute(trx);
  await bitacora(trx, actor, 'registro', empresaId, apartado,
    `Solicitó registro de "${empresa[0].nombre}" en "${etiquetaApartado(apartado)}" [${folio}]`, { folio, apartado }, idPeticion);
  return (await solicitudPorId(trx, (nueva[0] as { id: string }).id)) as RespuestaSolicitud;
}

/** La empresa cancela una solicitud suya pendiente (cancelRegistrationRequest). */
export async function cancelarSolicitud(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  rol: string,
  id: string,
  idPeticion: string,
): Promise<RespuestaSolicitud> {
  // Con la seguridad por fila, la solicitud de otra empresa no existe para quien cancela.
  const { rows } = await sql<{ folio: string; apartado: string; empresa_id: string }>`select folio, apartado, empresa_id from utoh.solicitudes_registro where id = ${id}::uuid`.execute(trx);
  const s = rows[0];
  if (!s) throw new ErrorNegocio(MENSAJE_SIN_SOLICITUD, 404);
  if (rol !== 'empresa' || actor.empresaId !== s.empresa_id) throw new ErrorNegocio(MENSAJE_SIN_PERMISO_ACCION, 403);
  const { rows: cambiadas } = await sql`update utoh.solicitudes_registro set estado = 'cancelada'
    where id = ${id}::uuid and estado = 'pendiente' returning id`.execute(trx);
  if (cambiadas.length === 0) throw new ErrorNegocio('Solo se puede cancelar una solicitud pendiente.', 409);
  // Si era la última pendiente de una propuesta de registro, esta se descarta con su contraseña.
  await sql`select utoh.propuesta_cerrar(${id}::uuid)`.execute(trx);
  // No se recalcula el estado de la empresa: quien tiene sesión ya tiene un apartado aprobado.
  await bitacora(trx, actor, 'cancelacion', s.empresa_id, s.apartado,
    `Canceló la solicitud de registro [${s.folio}] en "${etiquetaApartado(s.apartado)}"`, { folio: s.folio, apartado: s.apartado }, idPeticion);
  return (await solicitudPorId(trx, id)) as RespuestaSolicitud;
}

// ─── Revisión del encargado ─────────────────────────────────────────────────────────────────

const paraRevision = (s: RespuestaSolicitud): SolicitudRevisada =>
  ({ id: s.id, folio: s.folio, empresaId: s.empresaId, empresaNombre: s.empresaNombre, apartado: s.apartado });

/** El encargado del apartado opina; la solicitud sigue pendiente (y su plazo corre) hasta que decida el jefe. */
export async function revisarSolicitud(trx: Transaction<BD>, id: string, d: DatosRevisar): Promise<RespuestaSolicitud> {
  const actual = await solicitudPorId(trx, id);
  if (!actual) throw new ErrorNegocio(MENSAJE_SIN_SOLICITUD, 404);
  await registrarRevision(trx, 'registro', paraRevision(actual), d);
  return (await solicitudPorId(trx, id)) as RespuestaSolicitud;
}

// ─── Resolución ─────────────────────────────────────────────────────────────────────────────

export const MENSAJE_YA_NO_PENDIENTE = 'La solicitud ya no está pendiente.';
export const MENSAJE_VENCIDA = 'La solicitud ya venció.';
const MAX_MOTIVO = 500;

/**
 * Corre antes de consumir el código TOTP: bloquea la solicitud (los dobles clics esperan aquí) y
 * aplica las comprobaciones de resolveRegistration (requests.js:171-179) en su mismo orden.
 */
export async function bloquearResolucion(trx: Transaction<BD>, id: string, decision: string, motivo: string): Promise<void> {
  const { rows } = await sql<{ estado: string; vencida: boolean }>`select estado, vence_en <= now() as vencida
    from utoh.solicitudes_registro where id = ${id}::uuid for update`.execute(trx);
  const s = rows[0];
  if (!s) throw new ErrorNegocio(MENSAJE_SIN_SOLICITUD, 404);
  if (decision !== 'aprobada' && decision !== 'rechazada') throw invalido('Decisión no válida.');
  if (s.estado === 'vencida') throw new ErrorNegocio(MENSAJE_VENCIDA, 409);
  if (s.estado !== 'pendiente') throw new ErrorNegocio(MENSAJE_YA_NO_PENDIENTE, 409);
  if (s.vencida) throw new ErrorNegocio(MENSAJE_VENCIDA, 409);
  const limpio = motivo.trim();
  if (limpio === '') throw invalido('El motivo es obligatorio.');
  if (limpio.length > MAX_MOTIVO) throw invalido(`El motivo no puede exceder ${MAX_MOTIVO} caracteres.`);
}

// refreshCompanyRegistrationStatus (requests.js:46-59): con un apartado aprobado la empresa queda
// activa y su usuario activo; sin aprobados ni pendientes vuelve a sin_registro con usuario inactivo.
export async function recalcularEmpresa(trx: Transaction<BD>, empresaId: string): Promise<void> {
  const { rows: empresa } = await sql<{ estado: string }>`select estado from utoh.empresas where id = ${empresaId}::uuid for no key update`.execute(trx);
  if (!empresa[0] || empresa[0].estado === 'baja') return;
  const { rows: estados } = await sql<{ estado: string }>`select distinct estado from utoh.solicitudes_registro where empresa_id = ${empresaId}::uuid`.execute(trx);
  const hay = (e: string): boolean => estados.some((x) => x.estado === e);
  if (hay('aprobada')) {
    await sql`update utoh.empresas set estado = 'activa' where id = ${empresaId}::uuid and estado <> 'activa'`.execute(trx);
    await sql`update utoh.usuarios set activo = true where rol = 'empresa' and empresa_id = ${empresaId}::uuid and not activo`.execute(trx);
  } else if (!hay('pendiente')) {
    await sql`update utoh.empresas set estado = 'sin_registro' where id = ${empresaId}::uuid and estado <> 'sin_registro'`.execute(trx);
    await sql`update utoh.usuarios set activo = false where rol = 'empresa' and empresa_id = ${empresaId}::uuid and activo`.execute(trx);
  }
}

export interface DatosResolver {
  id: string;
  decision: string;
  motivo: string;
  usuarioId: string;
  idPeticion: string;
  confirmadoMfaEn: Date;
}

/** Firma la resolución, cambia la solicitud, recalcula la empresa y deja la bitácora. */
export async function resolverSolicitud(
  trx: Transaction<BD>,
  firmador: Firmador,
  d: DatosResolver,
): Promise<RespuestaSolicitud & { codigoCorto: string; usuarioReemplazado: string | null }> {
  const decision = d.decision === 'aprobada' ? 'aprobada' : 'rechazada';
  const motivo = d.motivo.trim();
  const actual = await solicitudPorId(trx, d.id);
  if (!actual) throw new ErrorNegocio(MENSAJE_SIN_SOLICITUD, 404);
  const { rows: autor } = await sql<{ usuario: string }>`select usuario::text as usuario from utoh.usuarios where id = ${d.usuarioId}::uuid`.execute(trx);
  const firma = await registrarResolucion(trx, firmador, {
    tipoObjeto: 'registro',
    objetoId: d.id,
    folio: actual.folio,
    decision,
    motivo,
    usuarioId: d.usuarioId,
    usuarioNombre: (autor[0] as { usuario: string }).usuario,
    empresaId: actual.empresaId,
    apartado: actual.apartado,
    confirmadoMfaEn: d.confirmadoMfaEn,
  });
  await sql`update utoh.solicitudes_registro set estado = ${decision}, resuelta_por = ${d.usuarioId}::uuid, motivo = ${motivo}
    where id = ${d.id}::uuid and estado = 'pendiente'`.execute(trx);
  // Una solicitud con propuesta: al aprobar, sus datos y su contraseña reemplazan los de la empresa
  // y su usuario en esta misma transacción (el cambio de hash invalida las sesiones viejas); al
  // rechazar, se descartan. Va antes de recalcularEmpresa: solicitud, propuesta, empresa.
  let usuarioReemplazado: string | null = null;
  if (decision === 'aprobada') {
    try {
      const { rows } = await sql<{ u: string | null }>`select utoh.propuesta_aplicar(${d.id}::uuid) as u`.execute(trx);
      usuarioReemplazado = rows[0]?.u ?? null;
    } catch (error) {
      // Propuesta descartada, o abierta sobre una empresa que ya no está sin_registro (0009): no se
      // aplica ni se aprueba. La transacción se revierte entera; rechazarla sí la descarta.
      const { code, message } = error as ErrorPg;
      if (code === 'P0001' && message === MENSAJE_PROPUESTA_VIEJA) throw new ErrorNegocio(MENSAJE_PROPUESTA_VIEJA, 409);
      throw error;
    }
  } else {
    await sql`select utoh.propuesta_cerrar(${d.id}::uuid)`.execute(trx);
  }
  await recalcularEmpresa(trx, actual.empresaId);
  const reemplazo = usuarioReemplazado === null ? '' : ' Se reemplazaron los datos de la empresa y la contraseña de su usuario por los de la solicitud.';
  // La bitácora va al final: su cadena es el candado más concurrido.
  await asentarDecisionSinRevision(trx, 'registro', paraRevision(actual), actual.revision, d.usuarioId, d.idPeticion);
  await bitacora(trx, { usuarioId: d.usuarioId, empresaId: null }, 'resolucion', actual.empresaId, actual.apartado,
    `${decision === 'aprobada' ? 'Aprobó' : 'Rechazó'} la solicitud de registro [${actual.folio}] de "${actual.empresaNombre}" en "${etiquetaApartado(actual.apartado)}". Motivo: ${motivo}.${reemplazo} Firma ${firma.codigoCorto}`,
    { folio: actual.folio, apartado: actual.apartado, decision, ...(usuarioReemplazado === null ? {} : { datosReemplazados: 'si' }) }, d.idPeticion);
  const resuelta = (await solicitudPorId(trx, d.id)) as RespuestaSolicitud;
  return { ...resuelta, codigoCorto: firma.codigoCorto, usuarioReemplazado };
}
