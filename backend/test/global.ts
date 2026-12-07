import pg from 'pg';
import { parse } from 'pg-connection-string';
import { crearDb } from '../src/db/conexion.js';
import { migrarHastaUltima } from '../src/db/migrar.js';
import { BASE_PRUEBAS, cargarEnv, urlPruebas } from './ayuda.js';

const HOSTS_LOCALES = new Set(['127.0.0.1', 'localhost', '::1']);

/** Rechaza cualquier URL de superusuario que pueda conectarse a un servidor que no sea local. */
export function asegurarSuperLocal(url: string): void {
  const mensaje =
    'DATABASE_URL_SUPER debe apuntar a 127.0.0.1, localhost o ::1: las pruebas recrean la base utoh_pruebas y no se corren contra otro servidor.';
  const consulta = new URL(url).searchParams;
  // pg da prioridad a ?host= sobre el host de la URL, y hostaddr evita la resolución del nombre.
  if (consulta.has('host') || consulta.has('hostaddr')) throw new Error(mensaje);
  const host = parse(url).host;
  if (host === null || host === undefined || !HOSTS_LOCALES.has(host)) throw new Error(mensaje);
}

// Crea desde cero la base utoh_pruebas y la migra. Nunca toca la base utoh.
export default async function preparar(): Promise<void> {
  cargarEnv();
  const urlSuperAdmin = process.env.DATABASE_URL_SUPER;
  if (!urlSuperAdmin) throw new Error('Falta DATABASE_URL_SUPER en backend/.env');

  asegurarSuperLocal(urlSuperAdmin);

  const admin = new pg.Client({ connectionString: urlSuperAdmin });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${BASE_PRUEBAS} with (force)`);
    await admin.query(`create database ${BASE_PRUEBAS} owner utoh_dueno`);
    await admin.query(`grant connect on database ${BASE_PRUEBAS} to utoh_app, utoh_lectura, utoh_sistema`);
  } finally {
    await admin.end();
  }

  const db = crearDb(urlPruebas('dueno'), { max: 1 });
  try {
    await migrarHastaUltima(db);
  } finally {
    await db.destroy();
  }
}
