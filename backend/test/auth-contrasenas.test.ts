import { describe, expect, it } from 'vitest';
import {
  HASH_FICTICIO,
  hashContrasena,
  validarContrasenaNueva,
  verificarContrasena,
} from '../src/auth/contrasenas.js';

describe('validarContrasenaNueva', () => {
  it('rechaza menos de 12 y más de 128 caracteres', () => {
    const largo = 'La contraseña debe tener entre 12 y 128 caracteres.';
    expect(validarContrasenaNueva('a'.repeat(11))).toBe(largo);
    expect(validarContrasenaNueva('a'.repeat(129))).toBe(largo);
    expect(validarContrasenaNueva('caballo correcto batería grapa'.padEnd(128, 'x'))).toBeNull();
  });

  it('rechaza las contraseñas comunes sin distinguir mayúsculas', () => {
    const comun = 'Esa contraseña es demasiado común. Elige otra.';
    expect(validarContrasenaNueva('contraseña123')).toBe(comun);
    expect(validarContrasenaNueva('ContraseÑa123')).toBe(comun);
    expect(validarContrasenaNueva('123456789012')).toBe(comun);
  });

  it('rechaza una contraseña igual al usuario sin distinguir mayúsculas', () => {
    const igual = 'La contraseña no puede ser igual al usuario.';
    expect(validarContrasenaNueva('Empresa-Demo-01', 'empresa-demo-01')).toBe(igual);
    expect(validarContrasenaNueva('empresa-demo-01', 'EMPRESA-DEMO-01')).toBe(igual);
  });

  it('acepta una frase larga', () => {
    expect(validarContrasenaNueva('caballo correcto batería grapa')).toBeNull();
    expect(validarContrasenaNueva('caballo correcto batería grapa', 'juan')).toBeNull();
  });
});

describe('hash de contraseñas', () => {
  it('usa Argon2id con m=19456, t=2, p=1 y se verifica', async () => {
    const hash = await hashContrasena('caballo correcto batería grapa');
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await verificarContrasena(hash, 'caballo correcto batería grapa')).toBe(true);
    expect(await verificarContrasena(hash, 'otra frase distinta')).toBe(false);
  });

  it('verificar con un hash inválido devuelve false', async () => {
    expect(await verificarContrasena('no-es-un-hash', 'x')).toBe(false);
  });

  it('HASH_FICTICIO es un hash Argon2id con los mismos parámetros', async () => {
    const hash = await HASH_FICTICIO;
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await verificarContrasena(hash, 'cualquier cosa')).toBe(false);
  });
});

describe('normalización Unicode (NFKC)', () => {
  const compuesta = 'contraseña larga y segura';
  const descompuesta = 'contrasen\u0303a larga y segura';

  it('la ñ descompuesta y la compuesta dan el mismo hash y se verifican entre sí', async () => {
    expect(compuesta).not.toBe(descompuesta);
    const hash = await hashContrasena(descompuesta);
    expect(await verificarContrasena(hash, compuesta)).toBe(true);
    expect(await verificarContrasena(await hashContrasena(compuesta), descompuesta)).toBe(true);
  });

  it('la longitud y la lista de comunes se miden sobre el texto normalizado', () => {
    expect(validarContrasenaNueva('contrasen\u0303a123')).toBe('Esa contraseña es demasiado común. Elige otra.');
    expect(validarContrasenaNueva('abcdefghijk\u0303')).toBeNull();
  });
});
