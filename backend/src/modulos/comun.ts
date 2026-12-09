import { sql, type Transaction } from 'kysely';
import type { BD, TipoBitacora } from '../db/tipos.js';

// Mismos nombres que window.MODULE_NAMES (js/core/helpers.js).
const NOMBRES_APARTADO = new Map([
  ['1', 'Sustancias reguladas sujetas a cuota'],
  ['2', 'Sustancias reguladas sin cuota'],
  ['3', 'Equipos y aparatos regulados'],
]);

export const etiquetaApartado = (a: string): string => NOMBRES_APARTADO.get(a) ?? `Apartado ${a}`;

export interface ActorBitacora {
  usuarioId: string;
  empresaId: string | null;
}

/** Una fila de la bitácora a nombre del actor; la base fija la etiqueta, la fecha y la cadena. */
export async function bitacora(
  trx: Transaction<BD>,
  actor: ActorBitacora,
  tipo: TipoBitacora,
  empresaId: string | null,
  apartado: string | null,
  accion: string,
  detalle: Record<string, string>,
  idPeticion: string,
): Promise<void> {
  // Sin RETURNING: quien escribe puede no ver la fila que acaba de agregar.
  await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion)
    values (${actor.usuarioId}::uuid, ${empresaId}::uuid, ${apartado}, ${tipo}, ${accion}, ${JSON.stringify(detalle)}::jsonb, ${idPeticion})`.execute(trx);
}

/** Lo único que necesitan los servicios del registro de la petición (req.log lo cumple). */
export interface RegistroAdvertencias {
  warn(objeto: Record<string, unknown>, mensaje: string): void;
}
