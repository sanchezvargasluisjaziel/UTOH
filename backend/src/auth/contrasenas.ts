import { readFileSync } from 'node:fs';
import { hash, verify } from '@node-rs/argon2';

// Argon2id (OWASP): m = 19456 KiB, t = 2, p = 1. Sin `algorithm` el paquete usa Argon2id.
const ARGON2 = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

const MINIMO = 12;
const MAXIMO = 128;

// Lista local de contraseñas comunes, junto a este módulo, en minúsculas.
const COMUNES: ReadonlySet<string> = new Set(
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta fija relativa al módulo
  readFileSync(new URL('./contrasenas-comunes.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((linea) => linea.trim().toLowerCase())
    .filter((linea) => linea !== ''),
);

// NFKC: la misma contraseña escrita con caracteres compuestos o descompuestos (ñ o n + tilde)
// debe dar el mismo hash y la misma verificación.
const normalizar = (texto: string): string => texto.normalize('NFKC');

export function hashContrasena(texto: string): Promise<string> {
  return hash(normalizar(texto), ARGON2);
}

/** Devuelve false ante una contraseña incorrecta y también ante un hash malformado. */
export async function verificarContrasena(hashGuardado: string, texto: string): Promise<boolean> {
  try {
    return await verify(hashGuardado, normalizar(texto));
  } catch {
    return false;
  }
}

/** Devuelve el mensaje de error para el usuario o null si la contraseña es aceptable. */
export function validarContrasenaNueva(textoOriginal: string, usuario?: string): string | null {
  const texto = normalizar(textoOriginal);
  const largo = [...texto].length;
  if (largo < MINIMO || largo > MAXIMO) {
    return `La contraseña debe tener entre ${MINIMO} y ${MAXIMO} caracteres.`;
  }
  const minusculas = texto.toLowerCase();
  if (COMUNES.has(minusculas)) return 'Esa contraseña es demasiado común. Elige otra.';
  if (usuario !== undefined && minusculas === usuario.toLowerCase()) {
    return 'La contraseña no puede ser igual al usuario.';
  }
  return null;
}

/**
 * Hash calculado al cargar el módulo: se compara cuando el usuario no existe para que la
 * respuesta tarde lo mismo. Es una promesa: se usa con `await HASH_FICTICIO`.
 */
export const HASH_FICTICIO: Promise<string> = hashContrasena(
  `ficticia-${Math.random().toString(36)}-${Date.now()}`,
);
