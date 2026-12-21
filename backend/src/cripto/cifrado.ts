import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface Cifrador {
  cifrar(texto: string, contexto: string): string;
  descifrar(cifrado: string, contexto: string): string;
  /** Para archivos: versión (1 byte) | iv (12) | etiqueta (16) | datos, sin pasar por texto. */
  cifrarBytes(datos: Buffer, contexto: string): Buffer;
  descifrarBytes(cifrado: Buffer, contexto: string): Buffer;
}

const VERSION = 'v1';
const BYTES_LLAVE = 32;
const BYTES_IV = 12;
const BYTES_TAG = 16;
const VERSION_BYTES = 1;
const BYTES_ENCABEZADO = 1 + BYTES_IV + BYTES_TAG;
const MENSAJE_NO_DESCIFRA = 'No se pudo descifrar: dato alterado o contexto incorrecto.';
const FORMATO_B64URL = /^[A-Za-z0-9_-]+$/;
const FORMATO_DATOS = /^[A-Za-z0-9_-]*$/;

/**
 * Cifrado AES-256-GCM por columna. El contexto ('<tabla>.<columna>.<id>') viaja como
 * AAD: un valor copiado a otra fila o columna no se descifra.
 * Formato: v1.<iv b64url>.<tag b64url>.<datos b64url>
 */
export function crearCifrador(llave: Buffer): Cifrador {
  if (llave.length !== BYTES_LLAVE) {
    throw new Error(`La llave de datos debe tener ${BYTES_LLAVE} bytes.`);
  }
  const copia = Buffer.from(llave);

  return {
    cifrar(texto, contexto) {
      const iv = randomBytes(BYTES_IV);
      const cifra = createCipheriv('aes-256-gcm', copia, iv, { authTagLength: BYTES_TAG });
      cifra.setAAD(Buffer.from(contexto, 'utf8'));
      const datos = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);
      return [VERSION, iv.toString('base64url'), cifra.getAuthTag().toString('base64url'), datos.toString('base64url')].join('.');
    },

    descifrar(cifrado, contexto) {
      const partes = cifrado.split('.');
      if (partes[0] !== VERSION) throw new Error('Cifrado de versión no soportada.');
      if (partes.length !== 4) throw new Error('Formato de cifrado inválido.');
      if (!FORMATO_B64URL.test(partes[1]!) || !FORMATO_B64URL.test(partes[2]!) || !FORMATO_DATOS.test(partes[3]!)) throw new Error('Formato de cifrado inválido.');
      const [, ivB64, tagB64, datosB64] = partes as [string, string, string, string];
      const iv = Buffer.from(ivB64, 'base64url');
      const tag = Buffer.from(tagB64, 'base64url');
      if (iv.length !== BYTES_IV || tag.length !== BYTES_TAG) throw new Error('Formato de cifrado inválido.');
      try {
        const descifra = createDecipheriv('aes-256-gcm', copia, iv, { authTagLength: BYTES_TAG });
        descifra.setAAD(Buffer.from(contexto, 'utf8'));
        descifra.setAuthTag(tag);
        const claro = Buffer.concat([descifra.update(Buffer.from(datosB64, 'base64url')), descifra.final()]);
        return claro.toString('utf8');
      } catch {
        throw new Error(MENSAJE_NO_DESCIFRA);
      }
    },

    cifrarBytes(datos, contexto) {
      const iv = randomBytes(BYTES_IV);
      const cifra = createCipheriv('aes-256-gcm', copia, iv, { authTagLength: BYTES_TAG });
      cifra.setAAD(Buffer.from(contexto, 'utf8'));
      const cifrados = [cifra.update(datos), cifra.final()];
      return Buffer.concat([Buffer.from([VERSION_BYTES]), iv, cifra.getAuthTag(), ...cifrados]);
    },

    descifrarBytes(cifrado, contexto) {
      if (cifrado.length < BYTES_ENCABEZADO) throw new Error('Formato de cifrado inválido.');
      if (cifrado[0] !== VERSION_BYTES) throw new Error('Cifrado de versión no soportada.');
      const iv = cifrado.subarray(1, 1 + BYTES_IV);
      const tag = cifrado.subarray(1 + BYTES_IV, BYTES_ENCABEZADO);
      try {
        const descifra = createDecipheriv('aes-256-gcm', copia, iv, { authTagLength: BYTES_TAG });
        descifra.setAAD(Buffer.from(contexto, 'utf8'));
        descifra.setAuthTag(tag);
        return Buffer.concat([descifra.update(cifrado.subarray(BYTES_ENCABEZADO)), descifra.final()]);
      } catch {
        throw new Error(MENSAJE_NO_DESCIFRA);
      }
    },
  };
}
