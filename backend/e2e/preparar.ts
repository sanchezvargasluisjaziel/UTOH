/* eslint-disable security/detect-object-injection, security/detect-non-literal-fs-filename -- solo pruebas: rutas de la carpeta de estado y nombres de usuario que escribe la propia prueba */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { Redis } from 'ioredis';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { crearDb } from '../src/db/conexion.js';
import { migrarHastaUltima } from '../src/db/migrar.js';
import { sembrarDemo } from '../src/db/semillas/sembrar.js';
import { generarLlaves } from '../scripts/generar-llaves.js';
import { cargarEnv } from '../test/ayuda.js';
import { asegurarSuperLocal } from '../test/global.js';
import { BASE_E2E, CARPETA_ESTADO, CONTRASENA_DEMO_E2E, PUERTO_E2E, URL_E2E, escribirUsuarios } from './estado.js';

const RAIZ_BACKEND = resolve(fileURLToPath(new URL('..', import.meta.url)));
// Índice de Redis propio del e2e: así no se mezclan sesiones ni límites con los de desarrollo.
const INDICE_REDIS = '/1';

function conBase(valor: string | undefined, nombre: string): URL {
  if (!valor) throw new Error(`Falta ${nombre} en backend/.env`);
  const url = new URL(valor);
  url.pathname = `/${BASE_E2E}`;
  return url;
}

async function recrearBase(urlSuper: string): Promise<void> {
  const admin = new pg.Client({ connectionString: urlSuper });
  await admin.connect();
  try {
    // Solo utoh_e2e: nunca la base utoh ni utoh_pruebas.
    await admin.query(`drop database if exists ${BASE_E2E} with (force)`);
    await admin.query(`create database ${BASE_E2E} owner utoh_dueno`);
    // Los mismos permisos que da docker/postgres/00-roles.sh a la base utoh.
    await admin.query(`revoke all on database ${BASE_E2E} from public`);
    await admin.query(`grant connect on database ${BASE_E2E} to utoh_dueno, utoh_app, utoh_lectura, utoh_sistema`);
  } finally {
    await admin.end();
  }
  const enE2e = new pg.Client({ connectionString: conBase(urlSuper, 'DATABASE_URL_SUPER').toString() });
  await enE2e.connect();
  try {
    await enE2e.query('revoke create on schema public from public');
  } finally {
    await enE2e.end();
  }
}

async function limpiarRedis(url: string): Promise<void> {
  const redis = new Redis(url, { maxRetriesPerRequest: 2 });
  try {
    for (const patron of ['utoh:registro_ip:*', 'utoh:verificar_ip:*', 'utoh:intentos:*', 'utoh:rechazos_ip:*', 'utoh:eventos_seguridad', 'utoh:sesion:*', 'utoh:sesiones_usuario:*']) {
      let cursor = '0';
      do {
        const [siguiente, llaves] = await redis.scan(cursor, 'MATCH', patron, 'COUNT', 200);
        cursor = siguiente;
        if (llaves.length > 0) await redis.del(...llaves);
      } while (cursor !== '0');
    }
  } finally {
    redis.disconnect();
  }
}

async function esperarSalud(proceso: ChildProcess): Promise<void> {
  const limite = Date.now() + 60_000;
  while (Date.now() < limite) {
    if (proceso.exitCode !== null) throw new Error('La API del e2e terminó antes de responder. Revisa e2e/.estado/servidor.log.');
    try {
      const r = await fetch(`${URL_E2E}/api/v1/salud`);
      if (r.ok) return;
    } catch {
      // Todavía no escucha.
    }
    await new Promise((fin) => setTimeout(fin, 250));
  }
  throw new Error('La API del e2e no respondió /api/v1/salud en 60 s.');
}

/** globalSetup: recrea utoh_e2e, la migra, la siembra y arranca la API en el puerto 3100. Devuelve el teardown. */
export default async function preparar(): Promise<() => Promise<void>> {
  cargarEnv();
  const urlSuper = process.env['DATABASE_URL_SUPER'];
  if (!urlSuper) throw new Error('Falta DATABASE_URL_SUPER en backend/.env');
  asegurarSuperLocal(urlSuper);
  const urlDueno = conBase(process.env['DATABASE_URL_DUENO'], 'DATABASE_URL_DUENO').toString();
  const urlApp = conBase(process.env['DATABASE_URL_APP'], 'DATABASE_URL_APP').toString();
  const redis = new URL(process.env['REDIS_URL'] ?? '');
  redis.pathname = INDICE_REDIS;

  // Estado limpio: llaves nuevas (solo para esta corrida) y sin secretos de usuarios de otra corrida.
  rmSync(CARPETA_ESTADO, { recursive: true, force: true });
  mkdirSync(CARPETA_ESTADO, { recursive: true });
  escribirUsuarios({});
  const carpetaLlaves = join(CARPETA_ESTADO, 'secretos');
  await generarLlaves(carpetaLlaves, 'pruebas');

  let servidor: ChildProcess;
  try {
    await recrearBase(urlSuper);
    const db = crearDb(urlDueno, { max: 1 });
    try {
      await migrarHastaUltima(db);
      const cifrador = crearCifrador(readFileSync(join(carpetaLlaves, 'llave-datos.bin')));
      await sembrarDemo(db, cifrador, 'pruebas', { contrasena: CONTRASENA_DEMO_E2E });
    } finally {
      await db.destroy();
    }
    await limpiarRedis(redis.toString());

    // La API recibe solo lo que necesita: ni la credencial del dueño ni la de sistema.
    const entorno: NodeJS.ProcessEnv = { ...process.env };
    for (const k of ['DATABASE_URL_DUENO', 'DATABASE_URL_SISTEMA', 'DATABASE_URL_SUPER', 'DEMO_CONTRASENA']) delete entorno[k];
    Object.assign(entorno, {
      ENTORNO: 'pruebas',
      PUERTO: String(PUERTO_E2E),
      DATABASE_URL_APP: urlApp,
      REDIS_URL: redis.toString(),
      LLAVE_DATOS_ARCHIVO: join(carpetaLlaves, 'llave-datos.bin'),
      LLAVE_FIRMA_ARCHIVO: join(carpetaLlaves, 'firma-privada.pem'),
      HMAC_IP_SECRETO: randomBytes(32).toString('base64'),
      ORIGENES_PERMITIDOS: URL_E2E,
      CONFIANZA_PROXY: 'no',
    });
    const registro = openSync(join(CARPETA_ESTADO, 'servidor.log'), 'a');
    // node --import tsx corre el servidor sin intermediarios: detenerlo mata el proceso de verdad.
    servidor = spawn(process.execPath, ['--import', 'tsx', 'src/servidor.ts'], {
      cwd: RAIZ_BACKEND,
      env: entorno,
      stdio: ['ignore', registro, registro],
    });
    closeSync(registro);
  } catch (error) {
    // Si algo falla antes de que exista el servidor, no se dejan llaves en disco.
    rmSync(carpetaLlaves, { recursive: true, force: true });
    throw error;
  }

  const detener = async (): Promise<void> => {
    if (servidor.exitCode === null) {
      const termino = new Promise<void>((fin) => servidor.once('exit', () => fin()));
      servidor.kill();
      await Promise.race([termino, new Promise((fin) => setTimeout(fin, 10_000))]);
    }
    rmSync(join(CARPETA_ESTADO, 'secretos'), { recursive: true, force: true });
    rmSync(join(CARPETA_ESTADO, 'usuarios.json'), { force: true });
  };
  try {
    await esperarSalud(servidor);
  } catch (error) {
    await detener();
    throw error;
  }
  return detener;
}
