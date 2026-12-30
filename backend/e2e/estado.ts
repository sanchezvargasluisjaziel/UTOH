import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// E2E_PARTE (1 a 9) permite correr varios archivos a la vez: cada parte usa su base, su puerto, su índice de Redis y su carpeta.
const PARTE = process.env['E2E_PARTE'] ?? '';
if (!/^[1-9]?$/.test(PARTE)) throw new Error('E2E_PARTE debe ser un número del 1 al 9.');
export const SUFIJO_PARTE = PARTE === '' ? '' : `-${PARTE}`;
export const BASE_E2E = PARTE === '' ? 'utoh_e2e' : `utoh_e2e_${PARTE}`;
export const PUERTO_E2E = 3100 + Number(PARTE);
/** Índice de Redis propio del e2e: así no se mezclan sesiones ni límites con los de desarrollo. */
export const INDICE_REDIS = `/${1 + Number(PARTE)}`;
export const URL_E2E = `http://localhost:${PUERTO_E2E}`;
export const CONTRASENA_DEMO_E2E = 'Demo2026!UTOH';

/** Carpeta ignorada por git donde viven las llaves, el registro del servidor y el estado de los usuarios. */
export const CARPETA_ESTADO = fileURLToPath(new URL(`./.estado${SUFIJO_PARTE}/`, import.meta.url));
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
