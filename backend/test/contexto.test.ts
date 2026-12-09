import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import { crearDb } from '../src/db/conexion.js';
import { cerrarTodas, dbComo, urlPruebas } from './ayuda.js';

afterAll(cerrarTodas);

const UUID_U = '11111111-1111-4111-8111-111111111111';
const UUID_E = '22222222-2222-4222-8222-222222222222';

describe('conContexto', () => {
  it('fija los cuatro valores dentro de la transacción', async () => {
    const db = dbComo('app');
    const ctx: Contexto = { usuarioId: UUID_U, rol: 'jefe', empresaId: UUID_E, apartado: '2' };
    const fila = await conContexto(db, ctx, async (trx) => {
      const { rows } = await sql<Record<string, string>>`select
        current_setting('utoh.usuario_id', true) as usuario_id,
        current_setting('utoh.rol', true) as rol,
        current_setting('utoh.empresa_id', true) as empresa_id,
        current_setting('utoh.apartado', true) as apartado`.execute(trx);
      return rows[0];
    });
    expect(fila).toEqual({ usuario_id: UUID_U, rol: 'jefe', empresa_id: UUID_E, apartado: '2' });
  });

  it('usa cadena vacía para los valores nulos', async () => {
    const db = dbComo('app');
    const fila = await conContexto(db, { usuarioId: null, rol: 'sistema', empresaId: null, apartado: null }, async (trx) => {
      const { rows } = await sql<{ e: string; a: string }>`select current_setting('utoh.empresa_id', true) as e, current_setting('utoh.apartado', true) as a`.execute(trx);
      return rows[0];
    });
    expect(fila).toEqual({ e: '', a: '' });
  });

  it('el contexto no sobrevive a la transacción', async () => {
    const db = crearDb(urlPruebas('app'), { max: 1 });
    try {
      await conContexto(db, { usuarioId: UUID_U, rol: 'jefe', empresaId: null, apartado: null }, () => Promise.resolve(undefined));
      const { rows } = await sql<{ rol: string | null }>`select current_setting('utoh.rol', true) as rol`.execute(db);
      expect(['', null]).toContain(rows[0]?.rol);
    } finally {
      await db.destroy();
    }
  });

  it('si fn lanza, se revierte y el error se propaga', async () => {
    // Un pool de 1 conexión garantiza que la consulta posterior usa la misma conexión.
    const db = crearDb(urlPruebas('app'), { max: 1 });
    try {
      const miError = new Error('falla a propósito');
      await expect(
        conContexto(db, { usuarioId: null, rol: 'admin1', empresaId: null, apartado: '1' }, async (trx) => {
          // Ajuste de sesión (no local): solo desaparece si la transacción se revierte. Una tabla
          // temporal no sirve: utoh_app no tiene TEMP, igual que en producción.
          await sql`select set_config('utoh.prueba_rollback', 'si', false)`.execute(trx);
          throw miError;
        }),
      ).rejects.toBe(miError);
      const { rows: marca } = await sql<{ v: string | null }>`select current_setting('utoh.prueba_rollback', true) as v`.execute(db);
      expect(['', null]).toContain(marca[0]?.v);
      const { rows } = await sql<{ rol: string | null }>`select current_setting('utoh.rol', true) as rol`.execute(db);
      expect(['', null]).toContain(rows[0]?.rol);
    } finally {
      await db.destroy();
    }
  });

  it('rechaza un rol fuera de la lista antes de tocar la base', async () => {
    let tocada = false;
    const falsa = { transaction: () => { tocada = true; throw new Error('no debe usarse'); } };
    await expect(
      conContexto(falsa as never, { usuarioId: null, rol: 'hacker' as never, empresaId: null, apartado: null }, () => Promise.resolve(1)),
    ).rejects.toThrow();
    expect(tocada).toBe(false);
  });

  it('rechaza ids que no son uuid y apartados inválidos', async () => {
    const db = dbComo('app');
    await expect(conContexto(db, { usuarioId: 'x', rol: 'jefe', empresaId: null, apartado: null }, () => Promise.resolve(1))).rejects.toThrow();
    await expect(conContexto(db, { usuarioId: null, rol: 'jefe', empresaId: null, apartado: '4' as never }, () => Promise.resolve(1))).rejects.toThrow();
  });
});
