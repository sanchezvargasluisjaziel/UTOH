import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import { crearDb } from '../src/db/conexion.js';
import type { BD } from '../src/db/tipos.js';

export const BASE_PRUEBAS = 'utoh_pruebas';

export function cargarEnv(): void {
  if (process.env.DATABASE_URL_APP) return;
  process.loadEnvFile(resolve(fileURLToPath(new URL('..', import.meta.url)), '.env'));
}

function conBase(valor: string | undefined, nombre: string): URL {
  if (!valor) throw new Error(`Falta ${nombre} en backend/.env`);
  const url = new URL(valor);
  url.pathname = `/${BASE_PRUEBAS}`;
  return url;
}

export type RolPrueba = 'app' | 'dueno' | 'super' | 'lectura' | 'sistema';

export function urlPruebas(rol: RolPrueba): string {
  cargarEnv();
  if (rol === 'app') return conBase(process.env.DATABASE_URL_APP, 'DATABASE_URL_APP').toString();
  if (rol === 'dueno') return conBase(process.env.DATABASE_URL_DUENO, 'DATABASE_URL_DUENO').toString();
  if (rol === 'super') return conBase(process.env.DATABASE_URL_SUPER, 'DATABASE_URL_SUPER').toString();
  if (rol === 'sistema') return conBase(process.env.DATABASE_URL_SISTEMA, 'DATABASE_URL_SISTEMA').toString();
  const url = conBase(process.env.DATABASE_URL_APP, 'DATABASE_URL_APP');
  const contrasena = process.env.UTOH_LECTURA_PASSWORD;
  if (!contrasena) throw new Error('Falta UTOH_LECTURA_PASSWORD en backend/.env');
  url.username = 'utoh_lectura';
  url.password = encodeURIComponent(contrasena);
  return url.toString();
}

const abiertas = new Set<Kysely<BD>>();

export function dbComo(rol: RolPrueba): Kysely<BD> {
  const db = crearDb(urlPruebas(rol), { max: 4 });
  abiertas.add(db);
  return db;
}

export async function cerrarTodas(): Promise<void> {
  const todas = [...abiertas];
  abiertas.clear();
  await Promise.all(todas.map((db) => db.destroy()));
}
