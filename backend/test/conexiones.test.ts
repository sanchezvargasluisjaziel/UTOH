import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearDb } from '../src/db/conexion.js';
import { crearRedis } from '../src/redis.js';

// Un servidor que acepta la conexión y nunca contesta: lo que pasa cuando la base o Redis se cuelgan
// sin cerrar el puerto. Sin un tiempo límite, cada petición a la API se quedaría esperando para siempre.
let mudo: Server;
let puerto: number;
const abiertos = new Set<Socket>();

beforeAll(async () => {
  mudo = createServer((s) => {
    abiertos.add(s);
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => mudo.listen(0, '127.0.0.1', r));
  puerto = (mudo.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const s of abiertos) s.destroy();
  await new Promise((r) => mudo.close(r));
});

/** Falla la prueba si la promesa no termina a tiempo, en lugar de colgarla. */
const antesDe = <T>(ms: number, p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('siguió esperando')), ms))]);

describe('una base o un Redis que no contesta no deja esperando a la API', () => {
  it('la conexión a la base se rinde', async () => {
    const db = crearDb(`postgres://u:p@127.0.0.1:${puerto}/x`, { esperaConexionMs: 200 });
    await expect(antesDe(3000, sql`select 1`.execute(db))).rejects.toThrow(/timeout/i);
  });

  it('un comando de Redis se rinde', async () => {
    const redis = crearRedis(`redis://:p@127.0.0.1:${puerto}`, undefined, { esperaComandoMs: 200 });
    try {
      await expect(antesDe(3000, redis.get('x'))).rejects.toThrow(/timed out/i);
    } finally {
      redis.disconnect();
    }
  });
});
