import { randomBytes, randomInt } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { enTx, falla } from './ayuda-bd.js';
import { cerrarTodas, dbComo, type RolPrueba } from './ayuda.js';

afterAll(cerrarTodas);

// Correcciones de la auditoría de la base (migración 0019). Los datos base se confirman con un
// sufijo aleatorio para que la conexión de utoh_app los vea.
const SUF = randomBytes(4).toString('hex');
const SISTEMA: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const REVERTIR = new Error('revertir');

interface Fixture {
  empresa: string;
  usrEmpresa: string;
  jefe: string;
  admin2: string;
  sustancia2: string;
}
let F: Fixture;

const ctxEmpresa = (): Contexto => ({ rol: 'empresa', usuarioId: F.usrEmpresa, empresaId: F.empresa, apartado: null });

async function como(ctx: Contexto, fn: (trx: Transaction<BD>) => Promise<void>, rol: RolPrueba = 'app'): Promise<void> {
  try {
    await conContexto(dbComo(rol), ctx, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

async function problemasCadena(tabla: 'bitacora' | 'resoluciones' | 'bajas'): Promise<unknown[]> {
  return conContexto(dbComo('dueno'), SISTEMA, async (trx) => (await sql`select * from utoh.verificar_cadena(${tabla})`.execute(trx)).rows);
}

beforeAll(async () => {
  F = await conContexto(dbComo('dueno'), SISTEMA, async (trx) => {
    const uno = async (q: ReturnType<typeof sql>): Promise<string> => ((await q.execute(trx)).rows[0] as { id: string }).id;
    const empresa = await uno(sql`insert into utoh.empresas (nombre, rtn, estado)
      values (${`Auditoria ${SUF}`}, ${`0801-2095-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`}, 'activa') returning id`);
    const usr = (nombre: string, rol: string, empresaId: string | null = null) =>
      uno(sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa, debe_cambiar_contrasena)
        values (${nombre}, 'h-original', ${rol}, ${empresaId}, ${rol !== 'empresa'}, true) returning id`);
    const usrEmpresa = await usr(`aud_empresa_${SUF}`, 'empresa', empresa);
    const jefe = await usr(`aud_jefe_${SUF}`, 'jefe');
    const admin2 = await usr(`aud_admin2_${SUF}`, 'admin2');
    // Registro aprobado en el apartado 2: la política deja a la empresa solicitar importaciones ahí.
    const solicitud = await uno(sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
      values (${`SOL-REG-2095-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`}, ${empresa}::uuid, '2') returning id`);
    await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_por = ${jefe}::uuid where id = ${solicitud}::uuid`.execute(trx);
    const sustancia2 = await uno(sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('2', ${`Aud-S2-${SUF}`}, '2903.39.10.00') returning id`);
    return { empresa, usrEmpresa, jefe, admin2, sustancia2 };
  });
});

describe('cadena: una sentencia no mueve la cabeza más que las filas que guarda', () => {
  it('dos filas con el mismo id y ON CONFLICT DO NOTHING se rechazan y la cadena sigue íntegra', async () => {
    await como(ctxEmpresa(), async (trx) => {
      const id = (await sql<{ id: string }>`select gen_random_uuid()::text as id`.execute(trx)).rows[0]?.id as string;
      await falla(trx, '23505', sql`insert into utoh.bitacora (id, usuario_id, empresa_id, tipo, accion)
        values (${id}::uuid, ${F.usrEmpresa}::uuid, ${F.empresa}::uuid, 'sesion', 'x'),
               (${id}::uuid, ${F.usrEmpresa}::uuid, ${F.empresa}::uuid, 'sesion', 'x')
        on conflict do nothing`, undefined, 'no coincide con las filas guardadas');
      // Una fila normal después sigue entrando.
      await sql`insert into utoh.bitacora (usuario_id, empresa_id, tipo, accion) values (${F.usrEmpresa}::uuid, ${F.empresa}::uuid, 'sesion', 'normal')`.execute(trx);
    });
    expect(await problemasCadena('bitacora')).toEqual([]);
  });

  it('una fila que choca con una existente seguida de una nueva tampoco pasa', async () => {
    await enTx(async (trx) => {
      const { rows } = await sql<{ id: string }>`insert into utoh.bitacora (tipo, accion) values ('general', 'previa') returning id`.execute(trx);
      const previa = rows[0]?.id as string;
      await falla(trx, '23505', sql`insert into utoh.bitacora (id, tipo, accion)
        values (${previa}::uuid, 'general', 'choca'), (gen_random_uuid(), 'general', 'nueva') on conflict do nothing`);
      const { rows: baja } = await sql<{ id: string }>`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id)
        values ('cuota', gen_random_uuid(), 'baja', 'previa', ${F.jefe}::uuid) returning id`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.bajas (id, tipo_objeto, objeto_id, accion, motivo, usuario_id)
        values (${baja[0]?.id}::uuid, 'cuota', gen_random_uuid(), 'baja', 'choca', ${F.jefe}::uuid) on conflict do nothing`);
      const { rows: cabeza } = await sql<{ ok: boolean }>`select c.n = (select max(n) from utoh.bitacora) as ok
        from utoh.cadena_cabeza c where c.tabla = 'bitacora'`.execute(trx);
      expect(cabeza[0]?.ok).toBe(true);
    });
  });

  it('varias filas en una sentencia siguen encadenando', async () => {
    await enTx(async (trx) => {
      await sql`insert into utoh.bitacora (tipo, accion) values ('general', 'a'), ('general', 'b'), ('general', 'c')`.execute(trx);
      await sql`insert into utoh.bitacora (tipo, accion) select 'general', 'vacía' where false`.execute(trx);
      expect((await sql`select * from utoh.verificar_cadena('bitacora')`.execute(trx)).rows).toEqual([]);
    });
  });
});
