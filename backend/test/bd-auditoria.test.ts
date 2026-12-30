import { randomBytes, randomInt } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { enTx, falla, importacion, sustancia } from './ayuda-bd.js';
import { cerrarTodas, dbComo, type RolPrueba } from './ayuda.js';

afterAll(cerrarTodas);

// Correcciones de la auditoría de la base (migraciones 0019 a 0023). Los datos base se confirman con un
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

describe('folios: solo el que acaba de emitir siguiente_numero', () => {
  it('la empresa no ocupa un folio futuro de registro', async () => {
    const futuro = new Date().getUTCFullYear() + 1;
    await como(ctxEmpresa(), async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
        values (${`SOL-REG-${futuro}-000001`}, ${F.empresa}::uuid, '3')`, undefined, 'no lo emitió siguiente_numero');
    });
  });

  it('el folio recién emitido sí entra; uno anterior o posterior no', async () => {
    // Un año que ninguna otra prueba confirma: como() revierte, así que los folios empiezan en 1.
    const anio = 2091;
    await como(ctxEmpresa(), async (trx) => {
      await sql`select utoh.siguiente_numero(${`SOL-REG-${anio}`})`.execute(trx);
      const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero(${`SOL-REG-${anio}`})::text as n`.execute(trx);
      const n = Number(rows[0]?.n);
      expect(n).toBe(2);
      const folio = (k: number): string => `SOL-REG-${anio}-${String(k).padStart(6, '0')}`;
      await falla(trx, '23514', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio(n + 1)}, ${F.empresa}::uuid, '3')`);
      await falla(trx, '23514', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio(n - 1)}, ${F.empresa}::uuid, '3')`);
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio(n)}, ${F.empresa}::uuid, '3')`.execute(trx);
    });
  });

  it('la importación tampoco elige su folio', async () => {
    await como(ctxEmpresa(), async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values ('SOL-IMP-2097-M2-000001', ${F.empresa}::uuid, '2', ${F.sustancia2}::uuid, '2903.39.10.00', 1, '2097-06-01')`, undefined, 'no lo emitió siguiente_numero');
      const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero('SOL-IMP-2097-M2')::text as n`.execute(trx);
      await sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
        values (${`SOL-IMP-2097-M2-${String(rows[0]?.n).padStart(6, '0')}`}, ${F.empresa}::uuid, '2', ${F.sustancia2}::uuid, '2903.39.10.00', 1, '2097-06-01')`.execute(trx);
    });
  });

  it('siguiente_numero solo acepta claves de folio', async () => {
    await como(ctxEmpresa(), async (trx) => {
      for (const clave of ['k1', 'SOL-REG-26', 'SOL-IMP-2026-M4', 'SOL-REG-2026-x', '']) {
        await falla(trx, '22023', sql`select utoh.siguiente_numero(${clave})`);
      }
      await falla(trx, '22023', sql`select utoh.siguiente_numero(null)`);
    });
  });

  it('siguiente_numero no pasa de 999999', async () => {
    await enTx(async (trx) => {
      await sql`insert into utoh.consecutivos (clave, ultimo) values ('SOL-IMP-2098-M3', 999998)
        on conflict (clave) do update set ultimo = 999998`.execute(trx);
      const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero('SOL-IMP-2098-M3')::text as n`.execute(trx);
      expect(rows[0]?.n).toBe('999999');
      await falla(trx, '23514', sql`select utoh.siguiente_numero('SOL-IMP-2098-M3')`, undefined, 'Se agotaron los folios');
    });
  });
});

describe('TCO₂eq, PCG y límites finitos', () => {
  it('una aprobación con tco2 NaN, Infinity o negativo se rechaza', async () => {
    await enTx(async (trx) => {
      const emp = F.empresa;
      const s = await sustancia(trx, '1', `Aud-PCG-${SUF}-${randomInt(0, 1e6)}`, 1430);
      for (const tco2 of ['NaN', 'Infinity', '-1']) {
        const id = await importacion(trx, { empresaId: emp, sustanciaId: s, cantidad: 1 });
        await falla(trx, '23514', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(),
          folio_utoh = ${`UTOH-A-${randomInt(0, 1e9)}`}, codigo_autorizacion = ${`COD-A-${randomInt(0, 1e9)}`},
          pcg_aplicado = 1430, tco2 = ${tco2}::numeric where id = ${id}::uuid`);
      }
    });
  });

  it('tco2 debe ser cantidad × PCG aplicado, salvo en filas importadas', async () => {
    await enTx(async (trx) => {
      const s = await sustancia(trx, '1', `Aud-Coh-${SUF}-${randomInt(0, 1e6)}`, 1430);
      const id = await importacion(trx, { empresaId: F.empresa, sustanciaId: s, cantidad: 2 });
      const aprobar = (tco2: string) => sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(),
        folio_utoh = ${`UTOH-C-${randomInt(0, 1e9)}`}, codigo_autorizacion = ${`COD-C-${randomInt(0, 1e9)}`},
        pcg_aplicado = 1430, tco2 = ${tco2}::numeric where id = ${id}::uuid`;
      await falla(trx, '23514', aprobar('1'), 'importaciones_tco2_coherente');
      await aprobar('2860').execute(trx);
    });
  });

  it('PCG de sustancia y límite TCO₂eq de cuota no aceptan NaN ni Infinity', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg) values ('1', ${`Aud-Inf-${SUF}`}, '2903.39.10.00', 'Infinity')`);
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg) values ('1', ${`Aud-NaN-${SUF}`}, '2903.39.10.00', 'NaN')`);
      const s = await sustancia(trx, '1', `Aud-Cuota-${SUF}`, 1430);
      await sql`insert into utoh.anios_fiscales (anio) values (2097) on conflict do nothing`.execute(trx);
      await falla(trx, '23514', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2)
        values (${F.empresa}::uuid, ${s}::uuid, 2097, 1, 'NaN')`, 'cuotas_limite_tco2_finito');
    });
  });
});

describe('usuarios', () => {
  const ctxJefe = (): Contexto => ({ rol: 'jefe', usuarioId: F.jefe, empresaId: null, apartado: null });

  it('utoh_app no lee hash_contrasena ni con contexto jefe; credencial_propia da solo la propia', async () => {
    await como(ctxJefe(), async (trx) => {
      await falla(trx, '42501', sql`select hash_contrasena from utoh.usuarios`);
      await falla(trx, '42501', sql`select * from utoh.usuarios`);
      const { rows } = await sql<{ id: string; usuario: string }>`select id, usuario::text from utoh.usuarios where id = ${F.usrEmpresa}::uuid`.execute(trx);
      expect(rows).toHaveLength(1);
      const { rows: propia } = await sql<{ hash_contrasena: string; activo: boolean }>`select * from utoh.credencial_propia()`.execute(trx);
      expect(propia).toEqual([{ hash_contrasena: 'h-original', activo: true }]);
    });
    // Sin contexto no hay credencial.
    const { rows } = await sql`select * from utoh.credencial_propia()`.execute(dbComo('app'));
    expect(rows).toEqual([]);
  });

  it('nadie se quita el cambio obligatorio de contraseña sin una contraseña nueva', async () => {
    await como(ctxEmpresa(), async (trx) => {
      await falla(trx, '42501', sql`update utoh.usuarios set debe_cambiar_contrasena = false where id = ${F.usrEmpresa}::uuid`);
      await sql`update utoh.usuarios set hash_contrasena = 'h-nuevo', debe_cambiar_contrasena = false where id = ${F.usrEmpresa}::uuid`.execute(trx);
    });
  });
});

describe('permisos sobrantes', () => {
  const ctxJefe = (): Contexto => ({ rol: 'jefe', usuarioId: F.jefe, empresaId: null, apartado: null });
  const ctxAdmin2 = (): Contexto => ({ rol: 'admin2', usuarioId: F.admin2, empresaId: null, apartado: '2' });

  it('utoh_app no cambia años fiscales, pero sí los agrega', async () => {
    await como(ctxJefe(), async (trx) => {
      await falla(trx, '42501', sql`update utoh.anios_fiscales set anio = 2000 where anio = 2099`);
      await sql`insert into utoh.anios_fiscales (anio) values (2096) on conflict do nothing`.execute(trx);
    });
  });

  it('un admin no asienta bajas de empresa; sí las de su apartado', async () => {
    await como(ctxAdmin2(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('empresa', ${F.empresa}::uuid, 'baja', 'falsa', ${F.admin2}::uuid, ${F.empresa}::uuid, '2')`);
      await sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('asignacion', gen_random_uuid(), 'baja', 'fin', ${F.admin2}::uuid, ${F.empresa}::uuid, '2')`.execute(trx);
    });
  });
});

describe('eventos de seguridad', () => {
  it('registrar_evento_seguridad agrega una fila de seguridad sin usuario y solo acepta eventos conocidos', async () => {
    await como({ rol: 'empresa', usuarioId: null, empresaId: null, apartado: null }, async (trx) => {
      await sql`select utoh.registrar_evento_seguridad('bloqueo_entrada', '{"alcance":"cuenta"}'::jsonb, 'peticion-1', 'ip')`.execute(trx);
      await falla(trx, '22023', sql`select utoh.registrar_evento_seguridad('otro', null, null, null)`);
      await falla(trx, '22023', sql`select utoh.registrar_evento_seguridad('bloqueo_entrada', '[1]'::jsonb, null, null)`);
    });
    await enTx(async (trx) => {
      await sql`select utoh.registrar_evento_seguridad('accesos_rechazados', null, 'p', 'ip')`.execute(trx);
      const { rows } = await sql<{ tipo: string; usuario_id: string | null; usuario_etiqueta: string }>`select tipo, usuario_id, usuario_etiqueta
        from utoh.bitacora order by n desc limit 1`.execute(trx);
      expect(rows[0]).toEqual({ tipo: 'seguridad', usuario_id: null, usuario_etiqueta: 'Sistema' });
    });
  });
});

describe('bitácora por usuario y correo único', () => {
  it('la bitácora tiene un índice que empieza por usuario_id', async () => {
    const { rows } = await sql<{ indexdef: string }>`select indexdef from pg_indexes where schemaname = 'utoh' and tablename = 'bitacora'
      and indexdef like '%(usuario_id, creada_en DESC)%'`.execute(dbComo('dueno'));
    expect(rows).toHaveLength(1);
  });

  it('cambiar el correo de un usuario no espera a quien solo lo referencia', async () => {
    await conContexto(dbComo('dueno'), SISTEMA, async (otro) => {
      // Lo que toma una llave foránea al insertar una fila que apunta al usuario.
      await sql`select 1 from utoh.usuarios where id = ${F.usrEmpresa}::uuid for key share`.execute(otro);
      await como(SISTEMA, async (trx) => {
        await sql`set local lock_timeout = '500ms'`.execute(trx);
        const { rows } = await sql`update utoh.usuarios set correo = ${`aud.${SUF}@utoh.test`} where id = ${F.usrEmpresa}::uuid returning id`.execute(trx);
        expect(rows).toHaveLength(1);
      }, 'sistema');
    });
  });
});
