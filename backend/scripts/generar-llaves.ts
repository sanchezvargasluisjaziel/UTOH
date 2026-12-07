import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { access, chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Entorno } from '../src/config/index.js';

const ARCHIVOS = ['llave-datos.bin', 'firma-privada.pem', 'firma-publica.pem'] as const;
const OPCIONES = { mode: 0o600, flag: 'wx' } as const;

async function existe(ruta: string): Promise<boolean> {
  try {
    await access(ruta);
    return true;
  } catch {
    return false;
  }
}

/**
 * Crea la llave de datos (32 bytes) y el par de firma P-256 en `dir`.
 * Se niega con ENTORNO=produccion (las llaves vienen de KMS) y no sobrescribe nada.
 */
export async function generarLlaves(
  dir: string,
  entorno: Entorno,
  /** Solo para pruebas: permite inyectar fallas de escritura. */
  escribir: typeof writeFile = writeFile,
): Promise<void> {
  if (entorno !== 'desarrollo' && entorno !== 'pruebas') {
    throw new Error('Con ENTORNO=produccion las llaves vienen de KMS; no se generan localmente.');
  }
  const rutas = ARCHIVOS.map((n) => join(dir, n));
  for (const ruta of rutas) {
    if (await existe(ruta)) throw new Error(`Ya existe ${ruta}; no se sobrescribe.`);
  }

  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const contenidos = [
    randomBytes(32),
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey.export({ type: 'spki', format: 'pem' }),
  ];

  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await chmod(dir, 0o700);
  } catch (error) {
    if (process.platform !== 'win32') throw error;
  }
  const registrados: string[] = [];
  try {
    for (const [i, ruta] of rutas.entries()) {
      // Se registra antes de escribir: si la escritura falla a medias, el archivo parcial también se limpia.
      registrados.push(ruta);
      // flag 'wx' falla si el archivo ya existe, incluso ante una carrera.
      // eslint-disable-next-line security/detect-object-injection
      await escribir(ruta, contenidos[i]!, OPCIONES);
    }
  } catch (error) {
    // Si el fallo fue EEXIST, ese archivo era preexistente y no se toca.
    const preexistente = (error as NodeJS.ErrnoException).code === 'EEXIST';
    for (const [i, ruta] of registrados.entries()) {
      if (preexistente && i === registrados.length - 1) continue;
      try {
        await rm(ruta, { force: true });
      } catch {
        // No se oculta el error original por una limpieza fallida.
      }
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const raiz = resolve(fileURLToPath(new URL('../', import.meta.url)));
  try {
    process.loadEnvFile(join(raiz, '.env'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error('No se encontró backend/.env. Créalo (a partir de .env.example) y define ENTORNO.');
  }
  const entorno = process.env['ENTORNO'];
  if (entorno !== 'desarrollo' && entorno !== 'pruebas' && entorno !== 'produccion') {
    throw new Error('ENTORNO debe ser desarrollo, pruebas o produccion.');
  }
  await generarLlaves(join(raiz, 'secretos'), entorno);
  console.log('Llaves generadas en backend/secretos/.');
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
