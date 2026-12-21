import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type RawBuilder } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto } from '../src/db/contexto.js';
import { registrarResolucion } from '../src/firma/resoluciones.js';
import { hex, montarEntorno, type Entorno, type Usuario } from './ayuda-importaciones.js';

// Migración 0014: fuera del contexto 'sistema', utoh_app (la API) solo agrega resoluciones firmadas con el
// contrato 2, a nombre del usuario del contexto y sin los campos de las filas históricas.
let env: Entorno;
let jefe: Usuario;

beforeAll(async () => {
  env = await montarEntorno();
  jefe = await env.crearUsuario('jefe');
});

afterAll(async () => {
  await env.cerrar();
});

const codigoCorto = (): string => `FD-${hex(2)}-${hex(2)}-${hex(2)}-${hex(2)}`.toUpperCase();
const REVERTIR = new Error('revertir');

/** Corre la consulta como utoh_app con contexto jefe y devuelve el error de Postgres (o null si pasó). */
async function comoJefe(q: RawBuilder<unknown>): Promise<{ code?: string; message?: string } | null> {
  let error: { code?: string; message?: string } | null = null;
  await conContexto(env.dbApp, { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, async (trx) => {
    try {
      await q.execute(trx);
    } catch (x) {
      error = x as { code?: string; message?: string };
    }
    throw REVERTIR;
  }).catch((x: unknown) => { if (x !== REVERTIR) throw x; });
  return error;
}

interface Campos { importada?: boolean; fechaOriginal?: string | null; usuarioNombre?: string | null; contrato?: number; firmada?: boolean }

function insertar(c: Campos): RawBuilder<unknown> {
  const firmada = c.firmada ?? true;
  return sql`insert into utoh.resoluciones
    (tipo_objeto, objeto_id, decision, motivo, usuario_id, usuario_nombre, contrato_firma, importada, fecha_original, firma, id_llave, confirmado_mfa_en, codigo_corto)
    values ('registro', ${randomUUID()}::uuid, 'aprobada', 'Prueba 0014', ${jefe.id}::uuid, ${c.usuarioNombre === undefined ? jefe.usuario : c.usuarioNombre},
      ${c.contrato ?? 2}, ${c.importada ?? false}, ${c.fechaOriginal ?? null}::timestamptz,
      ${firmada ? randomBytes(64) : null}, ${firmada ? 'llave-0014' : null}, ${firmada ? new Date() : null}, ${codigoCorto()})`;
}

describe('migración 0014: resoluciones que agrega la API', () => {
  it('una fila firmada con el contrato 2 y el nombre del usuario del contexto pasa', async () => {
    expect(await comoJefe(insertar({}))).toBeNull();
  });

  it('una fila importada (histórica, sin firma) se rechaza', async () => {
    const e = await comoJefe(insertar({ importada: true, fechaOriginal: '2025-03-04T10:00:00Z', usuarioNombre: 'ing.antiguo', firmada: false }));
    expect(e?.code).toBe('42501');
  });

  it('importada = true aunque traiga firma se rechaza', async () => {
    const e = await comoJefe(insertar({ importada: true, fechaOriginal: '2025-03-04T10:00:00Z' }));
    expect(e?.code).toBe('42501');
  });

  it('fecha_original se rechaza', async () => {
    const e = await comoJefe(insertar({ fechaOriginal: '2025-03-04T10:00:00Z' }));
    expect(e?.code).toBe('42501');
  });

  it('un usuario_nombre distinto del usuario del contexto se rechaza', async () => {
    expect((await comoJefe(insertar({ usuarioNombre: 'otro.firmante' })))?.code).toBe('42501');
    expect((await comoJefe(insertar({ usuarioNombre: jefe.usuario.toUpperCase() })))?.code).toBe('42501');
  });

  it('el contrato 1 se rechaza', async () => {
    expect((await comoJefe(insertar({ contrato: 1, usuarioNombre: null })))?.code).toBe('42501');
    expect((await comoJefe(insertar({ contrato: 1 })))?.code).toBe('42501');
  });

  it('registrarResolucion (el camino de la API) sigue funcionando como utoh_app con contexto jefe', async () => {
    await conContexto(env.dbApp, { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, (trx) => registrarResolucion(trx, env.firmador, {
      tipoObjeto: 'registro', objetoId: randomUUID(), folio: null, decision: 'rechazada', motivo: 'Prueba 0014', usuarioId: jefe.id, usuarioNombre: jefe.usuario,
      empresaId: null, apartado: null, confirmadoMfaEn: new Date(),
    }));
  });

  it('con contexto sistema (la importación por consola) sí se agrega una fila histórica', async () => {
    const codigo = codigoCorto();
    await env.consulta(sql`insert into utoh.resoluciones
      (tipo_objeto, objeto_id, decision, motivo, importada, fecha_original, usuario_nombre, contrato_firma, codigo_corto)
      values ('registro', ${randomUUID()}::uuid, 'aprobada', 'Histórica 0014', true, '2025-03-04T10:00:00Z', 'ing.antiguo', 2, ${codigo})`);
    const filas = await env.consulta<{ importada: boolean }>(sql`select importada from utoh.resoluciones where codigo_corto = ${codigo}`);
    expect(filas[0]?.importada).toBe(true);
  });

  it('utoh_sistema sin el contexto sistema queda bajo la misma regla', async () => {
    let error: { code?: string } | null = null;
    const { dbComo } = await import('./ayuda.js');
    await conContexto(dbComo('sistema'), { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, async (trx) => {
      try { await insertar({ importada: true, fechaOriginal: '2025-03-04T10:00:00Z', usuarioNombre: 'x', firmada: false }).execute(trx); } catch (x) { error = x as { code?: string }; }
      throw REVERTIR;
    }).catch((x: unknown) => { if (x !== REVERTIR) throw x; });
    expect((error as { code?: string } | null)?.code).toBe('42501');
  });
});
