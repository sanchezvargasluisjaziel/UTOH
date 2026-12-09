import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import type { Firmador } from './firmador.js';

/** Firmador con llave PEM local (desarrollo y pruebas). En producción lo reemplaza KMS. */
export function crearFirmadorLocal(pemPrivada: string): Firmador {
  const privada = createPrivateKey(pemPrivada);
  if (privada.asymmetricKeyType !== 'ec' || privada.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Llave de firma no válida: se requiere P-256.');
  }
  const publica = createPublicKey(privada);
  const spki = publica.export({ type: 'spki', format: 'der' });
  const id = `local:${createHash('sha256').update(spki).digest('hex').slice(0, 16)}`;
  const pemPublica = publica.export({ type: 'spki', format: 'pem' }).toString();

  return {
    idLlave: () => id,
    llavePublicaPem: () => pemPublica,
    // async a propósito: si sign lanza (datos inválidos), la promesa se rechaza en vez de lanzar
    // de forma síncrona, igual que el firmador de KMS. sign es síncrona, de ahí la excepción.
    // eslint-disable-next-line @typescript-eslint/require-await
    firmar: async (datos) => sign('sha256', datos, { key: privada, dsaEncoding: 'der' }),
  };
}
