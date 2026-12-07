import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearLimitador } from '../src/auth/intentos.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv } from './ayuda.js';

let redis: Redis;
let ahora = 1_800_000_000_000;
const reloj = (): number => ahora;
const limitador = (): ReturnType<typeof crearLimitador> => crearLimitador(redis, reloj);
const clave = (): string => `cuenta:prueba-${randomUUID()}`;

async function fallar(l: ReturnType<typeof crearLimitador>, k: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) await l.registrarFallo(k);
}

beforeAll(() => {
  cargarEnv();
  redis = crearRedis(process.env.REDIS_URL ?? '');
});
afterAll(async () => {
  await redis.quit();
});

describe('limitador de intentos', () => {
  it('4 fallos no bloquean y el quinto bloquea 60 s', async () => {
    const l = limitador();
    const k = clave();
    await fallar(l, k, 4);
    expect(await l.bloqueadoPor(k)).toBe(0);
    await l.registrarFallo(k);
    expect(await l.bloqueadoPor(k)).toBe(60);
    ahora += 30_000;
    expect(await l.bloqueadoPor(k)).toBe(30);
    ahora += 30_000;
    expect(await l.bloqueadoPor(k)).toBe(0);
  });

  it('los fallos fuera de la ventana de 15 min no suman', async () => {
    const l = limitador();
    const k = clave();
    await fallar(l, k, 4);
    ahora += 15 * 60_000 + 1000;
    await l.registrarFallo(k);
    expect(await l.bloqueadoPor(k)).toBe(0);
  });

  it('el bloqueo se duplica hasta el tope de 3600 s', async () => {
    const l = limitador();
    const k = clave();
    const esperados = [60, 120, 240, 480, 960, 1920, 3600, 3600];
    for (const esperado of esperados) {
      await fallar(l, k, 5);
      expect(await l.bloqueadoPor(k)).toBe(esperado);
      ahora += esperado * 1000 + 1;
    }
  });

  it('los fallos mientras está bloqueado no escalan el nivel', async () => {
    const l = limitador();
    const k = clave();
    await fallar(l, k, 20);
    expect(await l.bloqueadoPor(k)).toBe(60);
    ahora += 60_001;
    await fallar(l, k, 5);
    expect(await l.bloqueadoPor(k)).toBe(120);
  });

  it('limpiar reinicia el conteo y el nivel', async () => {
    const l = limitador();
    const k = clave();
    await fallar(l, k, 5);
    ahora += 61_000;
    await fallar(l, k, 5);
    expect(await l.bloqueadoPor(k)).toBe(120);
    await l.limpiar(k);
    expect(await l.bloqueadoPor(k)).toBe(0);
    await fallar(l, k, 5);
    expect(await l.bloqueadoPor(k)).toBe(60);
    ahora += 61_000;
  });

  it('el nivel se olvida 24 h después del último fallo', async () => {
    const l = limitador();
    const k = clave();
    await fallar(l, k, 5);
    ahora += 24 * 3600_000 + 1000;
    await fallar(l, k, 5);
    expect(await l.bloqueadoPor(k)).toBe(60);
    ahora += 61_000;
  });

  it('las claves llevan el prefijo y expiran en Redis (ttl > 0)', async () => {
    const l = limitador();
    const k = clave();
    await fallar(l, k, 5);
    const llave = `utoh:intentos:${k}`;
    expect(await redis.ttl(llave)).toBeGreaterThan(0);
    await l.limpiar(k);
    expect(await redis.exists(llave)).toBe(0);
    ahora += 61_000;
  });

  it('fallos concurrentes no se saltan el umbral', async () => {
    const l = limitador();
    const k = clave();
    await Promise.all(Array.from({ length: 5 }, () => l.registrarFallo(k)));
    expect(await l.bloqueadoPor(k)).toBe(60);
    ahora += 61_000;
  });

  it('claves distintas son independientes', async () => {
    const l = limitador();
    const a = clave();
    await fallar(l, a, 5);
    expect(await l.bloqueadoPor(clave())).toBe(0);
    ahora += 61_000;
  });
});
