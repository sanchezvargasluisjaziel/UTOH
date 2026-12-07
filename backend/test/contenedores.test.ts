import { connect } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

// Task 3 moverá esta carga a test/global.ts; por ahora se hace aquí.
try {
  process.loadEnvFile(resolve(fileURLToPath(new URL('..', import.meta.url)), '.env'));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
    throw new Error('Falta backend/.env: copia .env.example a .env y cambia las contraseñas.');
  }
  throw error;
}

// Envía comandos RESP crudos y devuelve todo lo que Redis conteste.
function enviarResp(puerto: number, comandos: string[][]): Promise<string> {
  return new Promise((resolver, rechazar) => {
    const socket = connect({ host: '127.0.0.1', port: puerto });
    let respuesta = '';
    socket.setTimeout(5000, () => {
      socket.destroy();
      rechazar(new Error('Redis no respondió a tiempo'));
    });
    socket.on('error', rechazar);
    socket.on('data', (trozo) => {
      respuesta += trozo.toString('utf8');
      const respuestas = respuesta.split('\r\n').filter((l) => l.startsWith('+') || l.startsWith('-'));
      if (respuestas.length >= comandos.length) socket.end();
    });
    socket.on('close', () => resolver(respuesta));
    socket.on('connect', () => {
      for (const comando of comandos) {
        const partes = comando.map((p) => `$${Buffer.byteLength(p)}\r\n${p}\r\n`).join('');
        socket.write(`*${comando.length}\r\n${partes}`);
      }
    });
  });
}

describe('contenedores locales', () => {
  let cliente: pg.Client;

  beforeAll(async () => {
    cliente = new pg.Client({ connectionString: process.env.DATABASE_URL_APP });
    await cliente.connect();
  });

  afterAll(async () => {
    await cliente.end();
  });

  it('postgres responde como utoh_app', async () => {
    const { rows } = await cliente.query<{ usuario: string }>('select current_user as usuario');
    expect(rows[0]?.usuario).toBe('utoh_app');
  });

  it('utoh_app no puede crear tablas en public', async () => {
    await expect(cliente.query('create table public.x(i int)')).rejects.toMatchObject({ code: '42501' });
  });

  it('redis rechaza al usuario default', async () => {
    const puerto = Number(new URL(process.env.REDIS_URL ?? '').port);
    const conAuth = await enviarResp(puerto, [['AUTH', 'default', 'contrasena-incorrecta']]);
    expect(conAuth).toMatch(/^-(WRONGPASS|NOAUTH)/);
    const sinAuth = await enviarResp(puerto, [['PING']]);
    expect(sinAuth).toMatch(/^-(WRONGPASS|NOAUTH)/);
  });
});
