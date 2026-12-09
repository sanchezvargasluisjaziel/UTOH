import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE_E2E = 'utoh_e2e';
export const PUERTO_E2E = 3100;
export const URL_E2E = `http://localhost:${PUERTO_E2E}`;
export const CONTRASENA_DEMO_E2E = 'Demo2026!UTOH';

/** Carpeta ignorada por git donde viven las llaves, el registro del servidor y el estado de los usuarios. */
export const CARPETA_ESTADO = fileURLToPath(new URL('./.estado/', import.meta.url));
const ARCHIVO_USUARIOS = join(CARPETA_ESTADO, 'usuarios.json');

/** Lo que la prueba sabe de un usuario: Playwright puede reiniciar workers, así que no vive en memoria. */
export interface EstadoUsuario {
  contrasena: string;
  secreto?: string;
  /** Último paso TOTP que se escribió: la API no acepta un paso dos veces. */
  ultimoPaso?: number;
}

type Usuarios = Record<string, EstadoUsuario>;

export function leerUsuarios(): Usuarios {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta fija de este archivo
    return JSON.parse(readFileSync(ARCHIVO_USUARIOS, 'utf8')) as Usuarios;
  } catch {
    return {};
  }
}

export function escribirUsuarios(usuarios: Usuarios): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta fija de este archivo
  mkdirSync(CARPETA_ESTADO, { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta fija de este archivo
  writeFileSync(ARCHIVO_USUARIOS, JSON.stringify(usuarios));
}
