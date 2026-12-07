import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { BD } from './tipos.js';

export function crearDb(url: string, opciones: { max?: number; alError?: (error: Error) => void } = {}): Kysely<BD> {
  const pool = new pg.Pool({ connectionString: url, max: opciones.max ?? 10 });
  // Un error en un cliente inactivo no debe tumbar el proceso: el pool descarta
  // esa conexión y la siguiente consulta abrirá otra. Quien quiera registrarlo pasa alError (sin datos sensibles).
  pool.on('error', (error) => opciones.alError?.(error));
  return new Kysely<BD>({ dialect: new PostgresDialect({ pool }) });
}
