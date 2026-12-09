import type { Redis } from 'ioredis';
import type { Transaction } from 'kysely';
import type { Cifrador } from '../cripto/cifrado.js';
import type { BD } from '../db/tipos.js';
import { ErrorNegocio } from '../http/errores.js';
import { crearLimitador } from './intentos.js';
import { verificarYMarcar } from './totp.js';

export const MENSAJE_CODIGO = 'Código incorrecto.';
export const MENSAJE_BLOQUEO = 'Demasiados intentos. Intenta de nuevo más tarde.';
export const MENSAJE_CONFIRMAR_FIRMA = 'Confirma la firma con tu código del segundo factor.';
/** Campo codigo del 403 que pide confirmar la firma: el cliente lo reconoce sin comparar el texto. */
export const CODIGO_CONFIRMAR_FIRMA = 'confirmar_firma';

/** El 403 que pide confirmar la firma con el código TOTP (ruta.ts y las bajas de empresa). */
export function errorConfirmarFirma(): ErrorNegocio {
  return new ErrorNegocio(MENSAJE_CONFIRMAR_FIRMA, 403, CODIGO_CONFIRMAR_FIRMA);
}

/** Un código correcto vale 5 minutos para varias firmas seguidas (spec §8). */
export const VENTANA_CONFIRMACION_MS = 5 * 60_000;

/**
 * Verifica un código TOTP con límite de intentos por usuario; 429 si hay bloqueo y 400 si el
 * código es incorrecto. Lo usan /auth/confirmar y las rutas con confirmacionTotp.
 */
export async function exigirCodigoTotp(
  deps: { redis: Redis; cifrador: Cifrador },
  reloj: () => Date,
  trx: Transaction<BD>,
  usuarioId: string,
  codigo: string,
): Promise<void> {
  const limitador = crearLimitador(deps.redis, () => reloj().getTime());
  const clave = `cuenta:totp:${usuarioId}`;
  if ((await limitador.bloqueadoPor(clave)) > 0) throw new ErrorNegocio(MENSAJE_BLOQUEO, 429);
  if (!(await verificarYMarcar(trx, deps.cifrador, usuarioId, codigo, reloj()))) {
    await limitador.registrarFallo(clave);
    throw new ErrorNegocio(MENSAJE_CODIGO, 400);
  }
  await limitador.limpiar(clave);
}
