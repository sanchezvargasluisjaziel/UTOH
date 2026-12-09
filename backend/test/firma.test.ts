import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codigoCorto, verificarFirma } from '../src/firma/firmador.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { fileURLToPath } from 'node:url';
import { generarLlaves } from '../scripts/generar-llaves.js';

// Ayudas con rutas temporales; el aviso de ruta no literal no aplica a pruebas.
// eslint-disable-next-line security/detect-non-literal-fs-filename
const leer = (r: string) => readFile(r);
// eslint-disable-next-line security/detect-non-literal-fs-filename
const leerTexto = (r: string) => readFile(r, 'utf8');
// eslint-disable-next-line security/detect-non-literal-fs-filename
const estado = (r: string) => stat(r);
// eslint-disable-next-line security/detect-non-literal-fs-filename
const leerSync = (r: string, c: 'utf8') => readFileSync(r, c);

// El regex del CHECK se lee de la migración para no copiarlo.
const migracion = leerSync(fileURLToPath(new URL('../src/db/migraciones/0003_bitacora_y_resoluciones.sql', import.meta.url)), 'utf8');
// eslint-disable-next-line security/detect-non-literal-regexp
const REGEX_CHECK = new RegExp(/codigo_corto ~ '([^']+)'/.exec(migracion)![1]!);

function parEc() {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' });
}
function pemPrivada() {
  return parEc().privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

describe('firmador local', () => {
  it('firma y verifica con la pública', async () => {
    const f = crearFirmadorLocal(pemPrivada());
    const datos = Buffer.from('contenido a firmar');
    const firma = await f.firmar(datos);
    expect(verificarFirma(datos, firma, f.llavePublicaPem())).toBe(true);
  });

  it('un byte cambiado en los datos da false', async () => {
    const f = crearFirmadorLocal(pemPrivada());
    const datos = Buffer.from('contenido a firmar');
    const firma = await f.firmar(datos);
    const alterados = Buffer.from(datos);
    alterados[0] = alterados[0]! ^ 1;
    expect(verificarFirma(alterados, firma, f.llavePublicaPem())).toBe(false);
  });

  it('con datos inválidos firmar rechaza la promesa, no lanza de forma síncrona', async () => {
    const f = crearFirmadorLocal(pemPrivada());
    let promesa: Promise<Buffer> | undefined;
    expect(() => { promesa = f.firmar(42 as unknown as Uint8Array); }).not.toThrow();
    await expect(promesa).rejects.toThrow();
  });

  it('una firma malformada da false sin lanzar', () => {
    const f = crearFirmadorLocal(pemPrivada());
    expect(verificarFirma(Buffer.from('x'), Buffer.from('basura'), f.llavePublicaPem())).toBe(false);
    expect(verificarFirma(Buffer.from('x'), Buffer.alloc(0), f.llavePublicaPem())).toBe(false);
  });

  it('idLlave es estable para la misma llave y distinto entre llaves', () => {
    const pem = pemPrivada();
    const id = crearFirmadorLocal(pem).idLlave();
    expect(crearFirmadorLocal(pem).idLlave()).toBe(id);
    expect(id).toMatch(/^local:[0-9a-f]{16}$/);
    expect(crearFirmadorLocal(pemPrivada()).idLlave()).not.toBe(id);
  });

  it('codigoCorto cumple el CHECK de la base', () => {
    const hash = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
    const c = codigoCorto(hash);
    expect(c).toBe('FD-0011-2233-4455-6677');
    expect(c).toMatch(REGEX_CHECK);
  });

  it('codigoCorto rechaza hashes de menos de 8 bytes', () => {
    expect(() => codigoCorto(Buffer.alloc(7))).toThrow();
  });

  it('una llave RSA lanza "se requiere P-256"', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => crearFirmadorLocal(rsa)).toThrow('se requiere P-256');
  });

  it('una curva EC distinta de P-256 lanza "se requiere P-256"', () => {
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => crearFirmadorLocal(p384)).toThrow('se requiere P-256');
  });
});

describe('generarLlaves', () => {
  const temporales: string[] = [];
  afterEach(async () => {
    for (const d of temporales.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function dirTemporal() {
    const base = await mkdtemp(join(tmpdir(), 'utoh-llaves-'));
    temporales.push(base);
    return join(base, 'secretos');
  }

  it('crea los tres archivos y la llave de datos tiene 32 bytes', async () => {
    const dir = await dirTemporal();
    await generarLlaves(dir, 'desarrollo');
    expect((await leer(join(dir, 'llave-datos.bin'))).length).toBe(32);
    const priv = await leerTexto(join(dir, 'firma-privada.pem'));
    const pub = await leerTexto(join(dir, 'firma-publica.pem'));
    expect(priv).toContain('BEGIN PRIVATE KEY');
    const f = crearFirmadorLocal(priv);
    expect(f.llavePublicaPem().trim()).toBe(pub.trim());
    if (process.platform !== 'win32') {
      expect((await estado(join(dir, 'llave-datos.bin'))).mode & 0o777).toBe(0o600);
    }
  });

  it('la segunda corrida falla y no cambia los archivos', async () => {
    const dir = await dirTemporal();
    await generarLlaves(dir, 'pruebas');
    const antes = await Promise.all(['llave-datos.bin', 'firma-privada.pem', 'firma-publica.pem'].map((n) => leer(join(dir, n))));
    await expect(generarLlaves(dir, 'pruebas')).rejects.toThrow(/Ya existe/);
    const despues = await Promise.all(['llave-datos.bin', 'firma-privada.pem', 'firma-publica.pem'].map((n) => leer(join(dir, n))));
    // eslint-disable-next-line security/detect-object-injection
    despues.forEach((b, i) => expect(b.equals(antes[i]!)).toBe(true));
  });

  it('si existe uno solo de los archivos no modifica ni crea los demás', async () => {
    const dir = await dirTemporal();
    await generarLlaves(dir, 'desarrollo');
    await rm(join(dir, 'firma-publica.pem'));
    await rm(join(dir, 'firma-privada.pem'));
    await expect(generarLlaves(dir, 'desarrollo')).rejects.toThrow(/Ya existe/);
    await expect(estado(join(dir, 'firma-privada.pem'))).rejects.toThrow();
  });

  it('si falla la escritura del segundo archivo, no deja el primero huérfano', async () => {
    const dir = await dirTemporal();
    let n = 0;
    const falla = (async (ruta: string, datos: string | Buffer, op: object) => {
      if (++n === 2) throw new Error('disco lleno');
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      return writeFile(ruta, datos, op);
    }) as unknown as typeof writeFile;
    await expect(generarLlaves(dir, 'desarrollo', falla)).rejects.toThrow('disco lleno');
    await expect(estado(join(dir, 'llave-datos.bin'))).rejects.toThrow();
    await generarLlaves(dir, 'desarrollo');
    expect((await leer(join(dir, 'llave-datos.bin'))).length).toBe(32);
  });

  it('si la escritura falla a medias, no queda ningún archivo y una corrida posterior funciona', async () => {
    const dir = await dirTemporal();
    let n = 0;
    const parcial = (async (ruta: string, datos: string | Buffer, op: object) => {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await writeFile(ruta, datos, op);
      if (++n === 2) throw new Error('ENOSPC simulado');
    }) as unknown as typeof writeFile;
    await expect(generarLlaves(dir, 'desarrollo', parcial)).rejects.toThrow('ENOSPC simulado');
    for (const nombre of ['llave-datos.bin', 'firma-privada.pem', 'firma-publica.pem']) {
      await expect(estado(join(dir, nombre))).rejects.toThrow();
    }
    await generarLlaves(dir, 'desarrollo');
    expect((await leer(join(dir, 'llave-datos.bin'))).length).toBe(32);
  });

  it('se niega con ENTORNO=produccion', async () => {
    const dir = await dirTemporal();
    await expect(generarLlaves(dir, 'produccion')).rejects.toThrow(/KMS/);
    await expect(estado(dir)).rejects.toThrow();
  });
});
