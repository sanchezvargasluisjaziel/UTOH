import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Cifrador } from '../cripto/cifrado.js';
import type { BD } from '../db/tipos.js';

// RFC 6238: SHA-1, 6 dígitos, pasos de 30 s.
const DURACION_PASO_MS = 30_000;
const DIGITOS = 6;
const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const FORMATO_CODIGO = /^\d{6}$/;

function base32Codificar(bytes: Buffer): string {
  let bits = 0;
  let acumulado = 0;
  let salida = '';
  for (const b of bytes) {
    acumulado = (acumulado << 8) | b;
    bits += 8;
    while (bits >= 5) {
      salida += ALFABETO[(acumulado >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acumulado &= (1 << bits) - 1;
  }
  if (bits > 0) salida += ALFABETO[(acumulado << (5 - bits)) & 31];
  return salida;
}

function base32Decodificar(texto: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let acumulado = 0;
  for (const c of texto.toUpperCase()) {
    const valor = ALFABETO.indexOf(c);
    if (valor < 0) throw new Error('Secreto Base32 inválido.');
    acumulado = (acumulado << 5) | valor;
    bits += 5;
    if (bits >= 8) {
      bytes.push((acumulado >>> (bits - 8)) & 255);
      bits -= 8;
      acumulado &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

export function generarSecreto(): string {
  return base32Codificar(randomBytes(20));
}

export function pasoActual(reloj: Date): number {
  return Math.floor(reloj.getTime() / DURACION_PASO_MS);
}

/** Código TOTP del paso dado (HOTP de RFC 4226 con el paso como contador). */
export function codigoEn(secreto: string, pasoUnix: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(pasoUnix));
  const hmac = createHmac('sha1', base32Decodificar(secreto)).update(contador).digest();
  const desplazamiento = hmac[hmac.length - 1]! & 0x0f;
  const binario = hmac.readUInt32BE(desplazamiento) & 0x7fffffff;
  return String(binario % 10 ** DIGITOS).padStart(DIGITOS, '0');
}

export function uriOtpauth(secreto: string, usuario: string): string {
  return `otpauth://totp/UTOH:${encodeURIComponent(usuario)}?secret=${secreto}&issuer=UTOH&algorithm=SHA1&digits=6&period=30`;
}

function contextoSecreto(usuarioId: string): string {
  return `mfa_totp.secreto.${usuarioId}`;
}

function iguales(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Verifica el código con ventana de ±1 paso y quema el paso con totp_marcar_paso, de modo que
 * no se acepte dos veces. Devuelve false si el código no coincide, ya se usó, el usuario no tiene
 * secreto o la base rechaza el paso por futuro (reloj de la API adelantado): nunca lanza por eso.
 */
export async function verificarYMarcar(
  trx: Transaction<BD>,
  cifrador: Cifrador,
  usuarioId: string,
  codigo: string,
  reloj: Date,
): Promise<boolean> {
  if (!FORMATO_CODIGO.test(codigo)) return false;
  const { rows } = await sql<{ secreto_cifrado: string }>`select secreto_cifrado from utoh.totp_obtener(${usuarioId}::uuid)`.execute(trx);
  const fila = rows[0];
  if (!fila) return false;
  const secreto = cifrador.descifrar(fila.secreto_cifrado, contextoSecreto(usuarioId));

  const actual = pasoActual(reloj);
  let coincidente: number | null = null;
  // Se recorren los tres pasos siempre, sin cortar, para no revelar cuál coincidió por tiempo.
  for (const paso of [actual - 1, actual, actual + 1]) {
    if (paso < 0) continue;
    if (iguales(codigoEn(secreto, paso), codigo)) coincidente = paso;
  }
  if (coincidente === null) return false;

  // El savepoint evita que el error 22023 deje abortada la transacción del llamador.
  await sql`savepoint totp_marcar`.execute(trx);
  try {
    const { rows: marca } = await sql<{ ok: boolean }>`select utoh.totp_marcar_paso(${usuarioId}::uuid, ${coincidente}::bigint) as ok`.execute(trx);
    await sql`release savepoint totp_marcar`.execute(trx);
    return marca[0]?.ok === true;
  } catch (e) {
    if ((e as { code?: string }).code !== '22023') throw e;
    await sql`rollback to savepoint totp_marcar`.execute(trx);
    await sql`release savepoint totp_marcar`.execute(trx);
    return false;
  }
}

export async function guardarSecreto(trx: Transaction<BD>, cifrador: Cifrador, usuarioId: string, secreto: string): Promise<void> {
  const cifrado = cifrador.cifrar(secreto, contextoSecreto(usuarioId));
  await sql`select utoh.totp_guardar(${usuarioId}::uuid, ${cifrado})`.execute(trx);
}
