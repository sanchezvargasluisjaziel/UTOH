import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { BD } from './tipos.js';

export function crearDb(url: string, opciones: { max?: number; esperaConexionMs?: number; alError?: (error: Error) => void } = {}): Kysely<BD> {
  // Tiempos límite por conexión (pendiente de la Etapa 1): una consulta, una transacción abierta sin
  // actividad o una espera de bloqueo no pueden colgar al pool. Tampoco conectarse, ni esperar turno en el
  // pool: si la base no contesta, la petición falla en lugar de quedarse esperando.
  const pool = new pg.Pool({
    connectionString: url,
    max: opciones.max ?? 10,
    connectionTimeoutMillis: opciones.esperaConexionMs ?? 10_000,
    statement_timeout: 10_000,
    idle_in_transaction_session_timeout: 15_000,
    lock_timeout: 5_000,
  });
  // Si la base corta una conexión (reinicio, límite de transacción inactiva), el cliente emite 'error' y,
  // sin quien lo escuche, Node termina el proceso. El pool solo escucha a los clientes inactivos: uno con una
  // transacción abierta queda sin escucha, así que se le pone aquí a cada conexión. La consulta en curso falla
  // y el pool abre otra conexión. Quien quiera registrarlo pasa alError (sin datos sensibles).
  pool.on('connect', (cliente) => cliente.on('error', (error) => opciones.alError?.(error)));
  pool.on('error', () => undefined); // el mismo error, ya avisado arriba
  return new Kysely<BD>({ dialect: new PostgresDialect({ pool }) });
}
