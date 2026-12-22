import { sql, type Transaction } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { cerrarTodas, dbComo } from './ayuda.js';

afterAll(cerrarTodas);

const CTX: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const REVERTIR = new Error('revertir');

// Cada prueba corre en una transacción que siempre se revierte.
async function enTx(fn: (trx: Transaction<BD>) => Promise<void>): Promise<void> {
  try {
    await conContexto(dbComo('dueno'), CTX, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

// Espera que la consulta falle con el código de Postgres dado, sin abortar la transacción.
async function falla(trx: Transaction<BD>, codigo: string, consulta: ReturnType<typeof sql>, nombre?: string, mensaje?: string): Promise<void> {
  await sql`savepoint antes`.execute(trx);
  let error: { code?: string; constraint?: string; message?: string } | undefined;
  try {
    await consulta.execute(trx);
  } catch (e) {
    error = e as { code?: string; constraint?: string; message?: string };
  }
  await sql`rollback to savepoint antes`.execute(trx);
  expect(error, 'se esperaba un error').toBeDefined();
  expect(error?.code).toBe(codigo);
  if (nombre) expect(error?.constraint).toBe(nombre);
  if (mensaje) expect(error?.message).toContain(mensaje);
}

let contadorRtn = 0;
function rtnUnico(): string {
  contadorRtn += 1;
  return `0801-2000-${String(contadorRtn).padStart(6, '0')}`;
}

async function empresa(trx: Transaction<BD>, nombre: string, rtn: string | null, estado = 'activa', correo: string | null = null): Promise<string> {
  const rtnFinal = rtn ?? rtnUnico();
  const { rows } = await sql<{ id: string }>`insert into utoh.empresas (nombre, rtn, estado, correo) values (${nombre}, ${rtnFinal}, ${estado}, ${correo}) returning id`.execute(trx);
  return rows[0]?.id as string;
}

async function sustancia(trx: Transaction<BD>, apartado: string, nombre: string): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into utoh.sustancias (apartado, nombre, fraccion) values (${apartado}, ${nombre}, '2903.39.10.00') returning id`.execute(trx);
  return rows[0]?.id as string;
}

describe('funciones', () => {
  it('anio_fiscal: el año fiscal termina el 1 de enero', async () => {
    await enTx(async (trx) => {
      const { rows } = await sql<{ a: number; b: number; c: number }>`select
        utoh.anio_fiscal('2027-01-01') as a, utoh.anio_fiscal('2027-01-02') as b, utoh.anio_fiscal('2026-12-31') as c`.execute(trx);
      expect(rows[0]).toEqual({ a: 2026, b: 2027, c: 2026 });
    });
  });

  it('siguiente_numero da 1, 2, 3 para la misma clave y 1 para otra', async () => {
    await enTx(async (trx) => {
      // Solo acepta claves de folio (0020): se usan las de un año que ninguna otra prueba usa.
      await sql`delete from utoh.consecutivos where clave in ('SOL-IMP-2093-M1', 'SOL-IMP-2093-M2')`.execute(trx);
      const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero('SOL-IMP-2093-M1') as n union all select utoh.siguiente_numero('SOL-IMP-2093-M1')
        union all select utoh.siguiente_numero('SOL-IMP-2093-M1') union all select utoh.siguiente_numero('SOL-IMP-2093-M2')`.execute(trx);
      expect(rows.map((r) => r.n)).toEqual(['1', '2', '3', '1']);
    });
  });

  it('siguiente_numero no repite con 20 llamadas concurrentes', async () => {
    const db = dbComo('dueno');
    const clave = 'SOL-IMP-2094-M3';
    await sql`delete from utoh.consecutivos where clave = ${clave}`.execute(db);
    try {
      const resultados = await Promise.all(
        Array.from({ length: 20 }, () =>
          conContexto(db, CTX, async (trx) => {
            const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero(${clave}) as n`.execute(trx);
            return rows[0]?.n as string;
          }),
        ),
      );
      expect(resultados.map(Number).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    } finally {
      await sql`delete from utoh.consecutivos where clave = ${clave}`.execute(db);
    }
  });
});

describe('empresas', () => {
  it('nombre de empresa único sin mayúsculas entre todas', async () => {
    await enTx(async (trx) => {
      await empresa(trx, 'FrioMax S.A.', null, 'sin_registro');
      await falla(trx, '23505', sql`insert into utoh.empresas (nombre, rtn) values ('friomax s.a.', '0801-2000-999999')`, 'empresas_nombre_unico');
    });
  });

  it('RTN único por dígitos solo entre pendiente/activa/baja', async () => {
    await enTx(async (trx) => {
      const primera = await empresa(trx, 'Uno', '0801-1990-100001');
      await falla(trx, '23505', sql`insert into utoh.empresas (nombre, rtn, estado) values ('Dos', '0801 1990 100001', 'pendiente')`, 'empresas_rtn_unico');
      await falla(trx, '23505', sql`insert into utoh.empresas (nombre, rtn, estado) values ('Dos', '08011990100001', 'baja')`, 'empresas_rtn_unico');
      await sql`update utoh.empresas set estado = 'sin_registro' where id = ${primera}`.execute(trx);
      await empresa(trx, 'Dos', '0801 1990 100001', 'activa');
    });
  });

  it('correo único sin mayúsculas solo entre pendiente/activa/baja', async () => {
    await enTx(async (trx) => {
      const primera = await empresa(trx, 'Uno', null, 'activa', 'contacto@friomax.demo');
      await falla(trx, '23505', sql`insert into utoh.empresas (nombre, rtn, correo, estado) values ('Dos', '0801-2000-999998', 'Contacto@FrioMax.demo', 'pendiente')`, 'empresas_correo_unico');
      await sql`update utoh.empresas set estado = 'sin_registro' where id = ${primera}`.execute(trx);
      await empresa(trx, 'Dos', null, 'activa', 'Contacto@FrioMax.demo');
      // Varias empresas sin correo no chocan.
      await empresa(trx, 'Tres', null);
      await empresa(trx, 'Cuatro', null);
    });
  });

  it('RTN debe tener 14 dígitos', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn) values ('Uno', '0801-1990-10000')`, 'empresas_rtn_14_digitos');
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn) values ('Uno', 'abc0801-1990-100001x')`, 'empresas_rtn_caracteres');
      await falla(trx, '23502', sql`insert into utoh.empresas (nombre) values ('Uno')`);
    });
  });

  it('nombre, estado y baja se validan', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn) values ('A', '0801-2000-999997')`, 'empresas_nombre_largo');
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn, estado) values ('Uno', '0801-2000-999997', 'rara')`, 'empresas_estado_valido');
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn, activo) values ('Uno', '0801-2000-999997', false)`, 'empresas_baja_completa');
      await sql`insert into utoh.empresas (nombre, rtn, activo, baja_motivo, baja_en) values ('Uno', '0801-2000-999997', false, 'cierre', now())`.execute(trx);
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn, correo) values ('Dos', '0801-2000-999996', '')`, 'empresas_correo_limpio');
      await falla(trx, '23514', sql`insert into utoh.empresas (nombre, rtn, correo) values ('Dos', '0801-2000-999996', ' a@b.demo')`, 'empresas_correo_limpio');
    });
  });
});

describe('usuarios', () => {
  it('rol empresa exige empresa_id y los demás roles lo prohíben', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('u1', 'h', 'empresa', false)`, 'usuarios_rol_empresa');
      await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa) values ('u1', 'h', 'jefe', ${e}, true)`, 'usuarios_rol_empresa');
      await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('u1', 'h', 'otro', true)`, 'usuarios_rol_valido');
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa) values ('u1', 'h', 'empresa', ${e}, false)`.execute(trx);
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('u2', 'h', 'jefe', true)`.execute(trx);
    });
  });

  it('el personal exige segundo factor; la empresa puede no tenerlo (spec §7)', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Mfa', null);
      for (const rol of ['jefe', 'admin1', 'admin2', 'admin3', 'ing']) {
        await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol) values (${`sin_mfa_${rol}`}, 'h', ${rol})`, 'usuarios_mfa_personal');
      }
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id) values ('empresa_sin_mfa', 'h', 'empresa', ${e})`.execute(trx);
      const { rows } = await sql<{ id: string }>`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('ing_mfa', 'h', 'ing', true) returning id`.execute(trx);
      await falla(trx, '23514', sql`update utoh.usuarios set requiere_mfa = false where id = ${rows[0]?.id}`, 'usuarios_mfa_personal');
    });
  });

  it('usuario y correo de usuario únicos sin mayúsculas', async () => {
    await enTx(async (trx) => {
      await sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, requiere_mfa) values ('Julian', 'j@utoh.demo', 'h', 'jefe', true)`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('JULIAN', 'h', 'jefe', true)`, 'usuarios_usuario_unico');
      await falla(trx, '23505', sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, requiere_mfa) values ('otro', 'J@UTOH.demo', 'h', 'jefe', true)`, 'usuarios_correo_unico');
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('sin1', 'h', 'jefe', true)`.execute(trx);
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values ('sin2', 'h', 'jefe', true)`.execute(trx);
    });
  });

  it('correo de usuario sin vacío ni espacios en los extremos', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, requiere_mfa) values ('u1', '', 'h', 'jefe', true)`, 'usuarios_correo_limpio');
      await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, requiere_mfa) values ('u1', 'a@b.demo ', 'h', 'jefe', true)`, 'usuarios_correo_limpio');
    });
  });

  it('mfa_totp referencia a un usuario existente', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23503', sql`insert into utoh.mfa_totp (usuario_id, secreto_cifrado) values (gen_random_uuid(), 'v1:x')`);
    });
  });
});

describe('sustancias', () => {
  it('única por apartado sin mayúsculas', async () => {
    await enTx(async (trx) => {
      await sustancia(trx, '1', 'R-22');
      await falla(trx, '23505', sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('1', ' r-22 ', '2903.39.10.00')`, 'sustancias_nombre_unico');
      await sustancia(trx, '2', 'R-22');
    });
  });

  it('fracción con formato 0000.00.00.00', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23502', sql`insert into utoh.sustancias (apartado, nombre) values ('1', 'X0')`);
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('1', 'X1', '2903.39')`, 'sustancias_fraccion_formato');
      await sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('1', 'X1', '2903.39.10.00')`.execute(trx);
    });
  });

  it('pcg > 0 si existe', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg) values ('1', 'X1', '2903.39.10.00', 0)`, 'sustancias_pcg_positivo');
      await sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg) values ('1', 'X1', '2903.39.10.00', 1810)`.execute(trx);
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg) values ('3', 'X2', '2903.39.10.00', 5)`, 'sustancias_pcg_no_apartado_3');
    });
  });

  it('tipo solo en apartado 3 y con valores válidos', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, tipo) values ('1', 'X1', '2903.39.10.00', 'equipo')`, 'sustancias_tipo_solo_apartado_3');
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, tipo) values ('3', 'X1', '2903.39.10.00', 'otro')`, 'sustancias_tipo_valido');
      await sql`insert into utoh.sustancias (apartado, nombre, fraccion, tipo) values ('3', 'X1', '2903.39.10.00', 'equipo')`.execute(trx);
    });
  });

  it('apartado, nombre y refrigerante se validan', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('4', 'X1', '2903.39.10.00')`, 'sustancias_apartado_valido');
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('1', 'X', '2903.39.10.00')`, 'sustancias_nombre_largo');
      await falla(trx, '23514', sql`insert into utoh.sustancias (apartado, nombre, fraccion, refrigerante) values ('3', 'X1', '2903.39.10.00', ${'r'.repeat(101)})`, 'sustancias_refrigerante_largo');
    });
  });
});

describe('años fiscales y cuotas', () => {
  it('anios_fiscales entre 2000 y 2100', async () => {
    await enTx(async (trx) => {
      await falla(trx, '23514', sql`insert into utoh.anios_fiscales (anio) values (1999)`, 'anios_fiscales_rango');
      await falla(trx, '23514', sql`insert into utoh.anios_fiscales (anio) values (2101)`, 'anios_fiscales_rango');
      await sql`insert into utoh.anios_fiscales (anio) values (2000), (2100)`.execute(trx);
    });
  });

  it('cuota única, límites ≥ 0 y sustancia del apartado 1', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      const s1 = await sustancia(trx, '1', 'R-22');
      const s2 = await sustancia(trx, '2', 'R-134a');
      await sql`insert into utoh.anios_fiscales (anio) values (2026)`.execute(trx);
      await sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2) values (${e}, ${s1}, 2026, 10, null)`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2026, 5)`, 'cuotas_unica');
      await falla(trx, '23514', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2026, -1)`, 'cuotas_limite_tm_rango');
      await falla(trx, '23514', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2026, 10000000.01)`, 'cuotas_limite_tm_rango');
      await falla(trx, '23514', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2) values (${e}, ${s1}, 2026, 1, -1)`, 'cuotas_limite_tco2_no_negativo');
      await falla(trx, '23503', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2050, 1)`);
      // El disparador rechaza sustancias de otro apartado (errcode check_violation).
      await falla(trx, '23514', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s2}, 2026, 1)`, undefined, 'apartado 1');
    });
  });
});

describe('asignaciones', () => {
  it('única por empresa+apartado+sustancia; apartado igual al de la sustancia y solo 2 o 3', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      const s1 = await sustancia(trx, '1', 'R-22');
      const s2 = await sustancia(trx, '2', 'R-134a');
      const s3 = await sustancia(trx, '3', 'Equipo X');
      await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '2', ${s2})`.execute(trx);
      await falla(trx, '23505', sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '2', ${s2})`, 'asignaciones_unica');
      // Apartado distinto al de la sustancia: lo rechaza el disparador.
      await falla(trx, '23514', sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '3', ${s2})`, undefined, 'mismo que el de la sustancia');
      // Apartado 1 no es válido en asignaciones.
      await falla(trx, '23514', sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '1', ${s1})`, 'asignaciones_apartado_valido');
      await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '3', ${s3})`.execute(trx);
    });
  });
});

describe('rutas UPDATE de los disparadores', () => {
  it('update de cuotas.sustancia_id a una sustancia de otro apartado', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      const s1 = await sustancia(trx, '1', 'R-22');
      const s2 = await sustancia(trx, '2', 'R-134a');
      await sql`insert into utoh.anios_fiscales (anio) values (2026)`.execute(trx);
      await sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2026, 1)`.execute(trx);
      await falla(trx, '23514', sql`update utoh.cuotas set sustancia_id = ${s2}`, undefined, 'apartado 1');
    });
  });

  it('update de asignaciones a una combinación inválida', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      const s2 = await sustancia(trx, '2', 'R-134a');
      const s3 = await sustancia(trx, '3', 'Equipo X');
      await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '2', ${s2})`.execute(trx);
      await falla(trx, '23514', sql`update utoh.asignaciones set apartado = '3'`, undefined, 'mismo que el de la sustancia');
      await falla(trx, '23514', sql`update utoh.asignaciones set sustancia_id = ${s3}`, undefined, 'mismo que el de la sustancia');
    });
  });

  it('no se puede cambiar el apartado de una sustancia con cuotas o con asignaciones', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      const s1 = await sustancia(trx, '1', 'R-22');
      const s2 = await sustancia(trx, '2', 'R-134a');
      const libre = await sustancia(trx, '1', 'R-410A');
      await sql`insert into utoh.anios_fiscales (anio) values (2026)`.execute(trx);
      await sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2026, 1)`.execute(trx);
      await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '2', ${s2})`.execute(trx);
      await falla(trx, '23514', sql`update utoh.sustancias set apartado = '2' where id = ${s1}`, undefined, 'ya tiene cuotas o asignaciones');
      await falla(trx, '23514', sql`update utoh.sustancias set apartado = '3' where id = ${s2}`, undefined, 'ya tiene cuotas o asignaciones');
      await sql`update utoh.sustancias set apartado = '2' where id = ${libre}`.execute(trx);
    });
  });
});

describe('bajas', () => {
  it('cuotas, sustancias y asignaciones exigen motivo y fecha al darse de baja', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Uno', null);
      const s1 = await sustancia(trx, '1', 'R-22');
      const s2 = await sustancia(trx, '2', 'R-134a');
      await sql`insert into utoh.anios_fiscales (anio) values (2026)`.execute(trx);
      await sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${e}, ${s1}, 2026, 1)`.execute(trx);
      await sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e}, '2', ${s2})`.execute(trx);
      await falla(trx, '23514', sql`update utoh.cuotas set activo = false`, 'cuotas_baja_completa');
      await falla(trx, '23514', sql`update utoh.sustancias set activo = false, baja_motivo = 'x'`, 'sustancias_baja_completa');
      await falla(trx, '23514', sql`update utoh.asignaciones set activo = false, baja_en = now()`, 'asignaciones_baja_completa');
      await sql`update utoh.cuotas set activo = false, baja_motivo = 'x', baja_en = now()`.execute(trx);
      await sql`update utoh.sustancias set activo = false, baja_motivo = 'x', baja_en = now() where id = ${s1}`.execute(trx);
      await sql`update utoh.asignaciones set activo = false, baja_motivo = 'x', baja_en = now()`.execute(trx);
    });
  });
});

describe('permisos', () => {
  it('utoh_app no tiene DELETE ni TRUNCATE en ninguna tabla ni permiso alguno en mfa_totp y cadena_cabeza', async () => {
    await enTx(async (trx) => {
      // Todas las tablas del esquema, no una lista fija: una tabla nueva también queda revisada.
      const { rows: tablas } = await sql<{ t: string }>`select c.relname as t from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'utoh' and c.relkind in ('r', 'p') order by 1`.execute(trx);
      expect(tablas.map((r) => r.t)).toEqual(expect.arrayContaining(['empresas', 'usuarios', 'mfa_totp', 'importaciones', 'bitacora', 'cadena_cabeza']));
      for (const { t } of tablas) {
        for (const p of ['DELETE', 'TRUNCATE']) {
          const { rows } = await sql<{ d: boolean }>`select has_table_privilege('utoh_app', ${`utoh.${t}`}, ${p}) as d`.execute(trx);
          expect(rows[0]?.d, `${p} en ${t}`).toBe(false);
        }
      }
      for (const t of ['mfa_totp', 'cadena_cabeza']) {
        for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
          const { rows } = await sql<{ d: boolean }>`select has_table_privilege('utoh_app', ${`utoh.${t}`}, ${p}) as d`.execute(trx);
          expect(rows[0]?.d, `${p} en ${t}`).toBe(false);
        }
        const { rows } = await sql<{ d: boolean }>`select has_any_column_privilege('utoh_app', ${`utoh.${t}`}, 'SELECT, INSERT, UPDATE, REFERENCES') as d`.execute(trx);
        expect(rows[0]?.d, `permisos por columna en ${t}`).toBe(false);
      }
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const { rows } = await sql<{ d: boolean }>`select has_table_privilege('utoh_lectura', 'utoh.mfa_totp', ${p}) as d`.execute(trx);
        expect(rows[0]?.d, `${p} de utoh_lectura en mfa_totp`).toBe(false);
      }
      const { rows } = await sql<{ s: boolean; u: boolean }>`select has_table_privilege('utoh_app', 'utoh.empresas', 'SELECT') as s, has_table_privilege('utoh_lectura', 'utoh.usuarios', 'SELECT') as u`.execute(trx);
      expect(rows[0]).toEqual({ s: true, u: false });
    });
  });
});
