import { createPublicKey, verify } from 'node:crypto';

/** Firma ECDSA P-256 SHA-256 en DER, el mismo formato que devuelve KMS. */
export interface Firmador {
  idLlave(): string;
  llavePublicaPem(): string;
  firmar(datos: Uint8Array): Promise<Buffer>;
}

/** Verifica una firma DER. Devuelve false (nunca lanza) si la firma o la llave no sirven. */
export function verificarFirma(datos: Uint8Array, firma: Buffer, pemPublica: string): boolean {
  try {
    return verify('sha256', datos, { key: createPublicKey(pemPublica), dsaEncoding: 'der' }, firma);
  } catch {
    return false;
  }
}

/** FD-XXXX-XXXX-XXXX-XXXX con los primeros 8 bytes del hash en hex mayúsculas. */
export function codigoCorto(hash: Buffer): string {
  if (hash.length < 8) throw new Error('El hash debe tener al menos 8 bytes.');
  const hex = hash.subarray(0, 8).toString('hex').toUpperCase();
  return `FD-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}
