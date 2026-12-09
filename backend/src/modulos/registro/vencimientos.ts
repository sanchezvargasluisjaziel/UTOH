import { sql, type Kysely } from 'kysely';
import type { BD } from '../../db/tipos.js';

/** Vence las solicitudes pendientes con el plazo cumplido (bitácora incluida); devuelve cuántas. */
export async function vencerAhora(db: Kysely<BD>): Promise<number> {
  const { rows } = await sql<{ n: number }>`select utoh.vencer_solicitudes() as n`.execute(db);
  return rows[0]?.n ?? 0;
}

export const INTERVALO_VENCIMIENTOS_MS = 60_000;

/**
 * Programa vencerAhora cada minuto. El temporizador no mantiene vivo al proceso (unref) y un fallo
 * no lo detiene: se informa sin datos y se reintenta en el siguiente ciclo.
 */
export function programarVencimientos(db: Kysely<BD>, alError: (e: unknown) => void = () => undefined): () => void {
  let enCurso = false;
  const temporizador = setInterval(() => {
    if (enCurso) return;
    enCurso = true;
    vencerAhora(db)
      .catch(alError)
      .finally(() => {
        enCurso = false;
      });
  }, INTERVALO_VENCIMIENTOS_MS);
  temporizador.unref();
  return () => clearInterval(temporizador);
}
