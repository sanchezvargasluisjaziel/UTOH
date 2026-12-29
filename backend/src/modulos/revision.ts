import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { cuerpoCodigoOpcional } from '../auth/esquemas.js';
import type { BD } from '../db/tipos.js';
import { ErrorNegocio } from '../http/errores.js';
import { bitacora, etiquetaApartado } from './comun.js';

// Revisión del encargado (el administrador del apartado) antes de la decisión del jefe. No cambia el estado
// de la solicitud: deja una opinión que el jefe ve. Las reglas también las aplica la base (0024).

export type TipoRevisado = 'importacion' | 'registro';
const DICTAMENES = ['recomendada', 'no_recomendada'] as const;
export type Dictamen = (typeof DICTAMENES)[number];

const MENSAJE_SIN_SOLICITUD = 'No se encontró la solicitud.';
const MENSAJE_YA_NO_PENDIENTE = 'La solicitud ya no está pendiente.';
const MENSAJE_VENCIDA = 'La solicitud ya venció.';
export const MENSAJE_YA_REVISADA = 'La solicitud ya tiene la revisión del encargado.';
export const MENSAJE_REVISION_NUEVA = 'El encargado acaba de enviar su revisión. Léela antes de decidir.';
const MAX_MOTIVO = 500;

const texto = (max: number) => z.string().max(max).refine((t) => !t.includes('\0'));

export const cuerpoRevisar = z.strictObject({
  dictamen: texto(20),
  motivo: texto(2000).nullish(),
  codigoTotp: cuerpoCodigoOpcional.shape.codigoTotp,
});

/** Al resolver: false si en la pantalla del jefe la solicitud aún no tenía revisión. Sin el campo no se comprueba. */
export const revisionVista = z.boolean().optional();

/** Null si aún no la revisa el encargado. A la empresa siempre le llega null: la base no le muestra la fila. */
export const esquemaRevision = z.object({
  dictamen: z.enum(DICTAMENES),
  motivo: z.string().nullable(),
  por: z.string(),
  creadaEn: z.string(),
});
export type RevisionSalida = z.infer<typeof esquemaRevision>;

export const COLUMNAS_REVISION = sql`rev.dictamen as rev_dictamen, rev.motivo as rev_motivo, rev.usuario_nombre as rev_por, rev.creada_en as rev_creada`;

export const unionRevision = (tipo: TipoRevisado, objetoId: RawBuilder<unknown>): RawBuilder<unknown> =>
  sql`left join utoh.revisiones rev on rev.tipo_objeto = ${tipo} and rev.objeto_id = ${objetoId}`;

export interface FilaRevision {
  rev_dictamen: Dictamen | null;
  rev_motivo: string | null;
  rev_por: string | null;
  rev_creada: Date | null;
}

export function revisionDe(f: FilaRevision): RevisionSalida | null {
  if (f.rev_dictamen === null) return null;
  return { dictamen: f.rev_dictamen, motivo: f.rev_motivo, por: f.rev_por as string, creadaEn: (f.rev_creada as Date).toISOString() };
}

const limpiar = (motivo: string | null | undefined): string | null => (motivo ?? '').trim() || null;

/** Corre antes de consumir el código TOTP: bloquea la solicitud y revisa todo lo que puede fallar. */
export async function bloquearRevision(trx: Transaction<BD>, tipo: TipoRevisado, id: string, dictamen: string, motivo: string | null | undefined): Promise<void> {
  const { rows } = await sql<{ estado: string; vencida: boolean; revisada: boolean }>`select estado, vencida, revisada
    from utoh.revision_bloquear(${tipo}, ${id}::uuid)`.execute(trx);
  const s = rows[0];
  // La de otro apartado tampoco existe para quien revisa.
  if (!s) throw new ErrorNegocio(MENSAJE_SIN_SOLICITUD, 404);
  if (!(DICTAMENES as readonly string[]).includes(dictamen)) throw new ErrorNegocio('Dictamen no válido.', 400);
  if (s.estado === 'vencida' || (s.estado === 'pendiente' && s.vencida)) throw new ErrorNegocio(MENSAJE_VENCIDA, 409);
  if (s.estado !== 'pendiente') throw new ErrorNegocio(MENSAJE_YA_NO_PENDIENTE, 409);
  if (s.revisada) throw new ErrorNegocio(MENSAJE_YA_REVISADA, 409);
  const limpio = limpiar(motivo);
  if (dictamen === 'no_recomendada' && limpio === null) throw new ErrorNegocio('El motivo es obligatorio.', 400);
  if (limpio !== null && limpio.length > MAX_MOTIVO) throw new ErrorNegocio(`El motivo no puede exceder ${MAX_MOTIVO} caracteres.`, 400);
}

/**
 * El jefe puede decidir sin revisión, pero no sin enterarse de una que llegó mientras tenía la solicitud abierta.
 * Corre con la solicitud ya bloqueada: el encargado toma el mismo candado para revisar.
 */
export async function comprobarRevisionVista(trx: Transaction<BD>, tipo: TipoRevisado, id: string, vista: boolean | undefined): Promise<void> {
  if (vista !== false) return;
  const { rows } = await sql`select 1 from utoh.revisiones where tipo_objeto = ${tipo} and objeto_id = ${id}::uuid`.execute(trx);
  if (rows.length > 0) throw new ErrorNegocio(MENSAJE_REVISION_NUEVA, 409);
}

/** Lo que nombra a la solicitud en la bitácora. */
export interface SolicitudRevisada {
  id: string;
  folio: string;
  empresaId: string;
  empresaNombre: string;
  apartado: string;
}

export interface DatosRevisar {
  dictamen: string;
  motivo: string | null | undefined;
  usuarioId: string;
  idPeticion: string;
  confirmadoMfaEn: Date;
}

const NOMBRE_TIPO = new Map<TipoRevisado, string>([['importacion', 'importación'], ['registro', 'registro']]);
const describir = (tipo: TipoRevisado, s: SolicitudRevisada): string =>
  `la solicitud de ${NOMBRE_TIPO.get(tipo) as string} [${s.folio}] de "${s.empresaNombre}" en "${etiquetaApartado(s.apartado)}"`;

/** Guarda la revisión y la deja en la bitácora; la solicitud sigue pendiente. */
export async function registrarRevision(trx: Transaction<BD>, tipo: TipoRevisado, s: SolicitudRevisada, d: DatosRevisar): Promise<void> {
  const dictamen: Dictamen = d.dictamen === 'recomendada' ? 'recomendada' : 'no_recomendada';
  const motivo = limpiar(d.motivo);
  await sql`insert into utoh.revisiones (tipo_objeto, objeto_id, dictamen, motivo, usuario_id, confirmado_mfa_en)
    values (${tipo}, ${s.id}::uuid, ${dictamen}, ${motivo}, ${d.usuarioId}::uuid, ${d.confirmadoMfaEn})`.execute(trx);
  const accion = dictamen === 'recomendada' ? `Dio su aprobación como encargado a ${describir(tipo, s)} y la envió al Jefe` : `Marcó como no recomendada ${describir(tipo, s)} y la envió al Jefe`;
  await bitacora(trx, { usuarioId: d.usuarioId, empresaId: null }, 'revision', s.empresaId, s.apartado,
    `${accion}.${motivo === null ? '' : ` Motivo: ${motivo}.`}`, { folio: s.folio, apartado: s.apartado, dictamen }, d.idPeticion);
}

/** El jefe puede decidir sin esperar al encargado: queda asentado en una fila que la empresa no ve. */
export async function asentarDecisionSinRevision(
  trx: Transaction<BD>,
  tipo: TipoRevisado,
  s: SolicitudRevisada,
  revision: RevisionSalida | null,
  usuarioId: string,
  idPeticion: string,
): Promise<void> {
  if (revision !== null) return;
  await bitacora(trx, { usuarioId, empresaId: null }, 'revision', s.empresaId, s.apartado,
    `Decidió sin la revisión del encargado ${describir(tipo, s)}`, { folio: s.folio, apartado: s.apartado, dictamen: 'sin_revision' }, idPeticion);
}
