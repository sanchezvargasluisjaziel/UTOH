import { randomInt } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto } from '../src/db/contexto.js';
import { dbComo } from './ayuda.js';
import { COOKIE, hex, montarEntorno, ORIGEN, SISTEMA, type Entorno } from './ayuda-importaciones.js';

let env: Entorno;
const superDb = dbComo('super');

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

const espera = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Espera a que alguna sesión de la base de pruebas esté detenida esperando un candado. */
async function hayEsperaDeCandado(): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await sql<{ n: string }>`select count(*)::text as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`.execute(superDb);
    if (Number(rows[0]?.n) > 0) return;
    await espera(50);
  }
  throw new Error('Ninguna sesión llegó a esperar un candado.');
}

const bitacora = (trx: Parameters<Parameters<typeof conContexto>[2]>[0], empresaId: string, accion: string) =>
  sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion, detalle, id_peticion, ip_hmac)
    values (null, ${empresaId}::uuid, '1', 'registro', ${accion}, '{}'::jsonb, ${`t-${hex()}`}, null)`.execute(trx);

describe('bloqueos entre la fila de la empresa y la cabeza de la cadena de bitácora', () => {
  it('PATCH /empresas/:id no forma un ciclo con quien tiene la cadena y luego referencia a la empresa', async () => {
    const jefe = await env.entrar(await env.crearUsuario('jefe'));
    const e = await env.empresaActiva('1');
    const otra = await env.empresaActiva('1');

    let cadenaTomada!: () => void;
    const tomada = new Promise<void>((r) => (cadenaTomada = r));
    let seguir!: () => void;
    const puedeSeguir = new Promise<void>((r) => (seguir = r));

    // T2: toma la cabeza de la cadena con otra empresa y, cuando el PATCH ya esperaba esa cabeza, referencia a E.
    const sostiene = conContexto(env.dueno, SISTEMA, async (trx) => {
      await bitacora(trx, otra.empresaId, 'Primera fila de T2');
      cadenaTomada();
      await puedeSeguir;
      await bitacora(trx, e.empresaId, 'Segunda fila de T2');
    });
    await tomada;

    const patch = env.app.inject({
      method: 'PATCH',
      url: `/api/v1/empresas/${e.empresaId}`,
      headers: { origin: ORIGEN, cookie: `${COOKIE}=${jefe}` },
      payload: { nombre: `Editada t-bloqueos ${hex(6)}` },
      remoteAddress: `10.${randomInt(0, 250)}.${randomInt(0, 250)}.${1 + randomInt(0, 250)}`,
    });
    await hayEsperaDeCandado();
    seguir();

    const [r] = await Promise.all([patch, sostiene]);
    expect(r.statusCode, r.body).toBe(200);
  });
});
