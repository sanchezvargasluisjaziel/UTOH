import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { codigoEn, generarSecreto, guardarSecreto, pasoActual, uriOtpauth, verificarYMarcar } from '../src/auth/totp.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { cerrarTodas } from './ayuda.js';
import { enTx, usuario } from './ayuda-bd.js';

afterAll(cerrarTodas);

const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // ASCII 12345678901234567890
const cifrador = crearCifrador(LLAVE_DATOS_PRUEBAS);
const PASO = 30_000;

describe('TOTP: primitivas', () => {
  it('coincide con los vectores del RFC 6238 (SHA-1, 6 dígitos)', () => {
    expect(codigoEn(RFC, Math.floor(59 / 30))).toBe('287082');
    expect(codigoEn(RFC, Math.floor(1111111109 / 30))).toBe('081804');
  });

  it('pasoActual es floor(ms / 30000)', () => {
    expect(pasoActual(new Date(59_999))).toBe(1);
    expect(pasoActual(new Date(60_000))).toBe(2);
  });

  it('generarSecreto da 20 bytes en Base32 sin relleno', () => {
    const s = generarSecreto();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(generarSecreto()).not.toBe(s);
  });

  it('uriOtpauth lleva los parámetros fijos', () => {
    expect(uriOtpauth(RFC, 'ana')).toBe(`otpauth://totp/UTOH:ana?secret=${RFC}&issuer=UTOH&algorithm=SHA1&digits=6&period=30`);
  });
});

describe('TOTP: verificarYMarcar', () => {
  async function conSecreto(fn: (trx: Parameters<typeof guardarSecreto>[0], id: string) => Promise<void>): Promise<void> {
    await enTx(async (trx) => {
      const id = await usuario(trx, 'ing');
      await guardarSecreto(trx, cifrador, id, RFC);
      await fn(trx, id);
    });
  }

  it('el secreto guardado empieza con v1. y no descifra con el contexto de otro usuario', async () => {
    await conSecreto(async (trx, id) => {
      const { rows } = await sql<{ secreto_cifrado: string }>`select secreto_cifrado from utoh.totp_obtener(${id}::uuid)`.execute(trx);
      const c = rows[0]!.secreto_cifrado;
      expect(c.startsWith('v1.')).toBe(true);
      expect(cifrador.descifrar(c, `mfa_totp.secreto.${id}`)).toBe(RFC);
      expect(() => cifrador.descifrar(c, 'mfa_totp.secreto.otro')).toThrow();
    });
  });

  it('acepta el código del paso actual y no lo reusa', async () => {
    await conSecreto(async (trx, id) => {
      const ahora = new Date();
      const cod = codigoEn(RFC, pasoActual(ahora));
      expect(await verificarYMarcar(trx, cifrador, id, cod, ahora)).toBe(true);
      expect(await verificarYMarcar(trx, cifrador, id, cod, ahora)).toBe(false);
    });
  });

  it('acepta el código del paso anterior si no se ha usado', async () => {
    await conSecreto(async (trx, id) => {
      const ahora = new Date();
      expect(await verificarYMarcar(trx, cifrador, id, codigoEn(RFC, pasoActual(ahora) - 1), ahora)).toBe(true);
    });
  });

  it('rechaza un código de hace 3 pasos', async () => {
    await conSecreto(async (trx, id) => {
      const ahora = new Date();
      expect(await verificarYMarcar(trx, cifrador, id, codigoEn(RFC, pasoActual(ahora) - 3), ahora)).toBe(false);
    });
  });

  it('rechaza entradas que no son 6 dígitos y usuarios sin secreto', async () => {
    await conSecreto(async (trx, id) => {
      const ahora = new Date();
      for (const malo of ['', '12345', '1234567', 'abcdef', '12 456']) {
        expect(await verificarYMarcar(trx, cifrador, id, malo, ahora)).toBe(false);
      }
      const otro = await usuario(trx, 'ing');
      expect(await verificarYMarcar(trx, cifrador, otro, codigoEn(RFC, pasoActual(ahora)), ahora)).toBe(false);
    });
  });

  it('con el reloj de la API 2 pasos adelante devuelve false sin lanzar y la transacción sigue usable', async () => {
    await conSecreto(async (trx, id) => {
      const adelantado = new Date(Date.now() + 2 * PASO + 5_000);
      const cod = codigoEn(RFC, pasoActual(adelantado));
      expect(await verificarYMarcar(trx, cifrador, id, cod, adelantado)).toBe(false);
      const { rows } = await sql<{ uno: number }>`select 1 as uno`.execute(trx);
      expect(rows[0]?.uno).toBe(1);
      // El paso real sigue disponible: no se quemó nada.
      const ahora = new Date();
      expect(await verificarYMarcar(trx, cifrador, id, codigoEn(RFC, pasoActual(ahora)), ahora)).toBe(true);
    });
  });
});
