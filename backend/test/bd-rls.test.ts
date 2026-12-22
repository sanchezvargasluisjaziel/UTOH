import { randomBytes, randomInt } from 'node:crypto';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { falla } from './ayuda-bd.js';
import { cerrarTodas, dbComo, type RolPrueba } from './ayuda.js';

afterAll(cerrarTodas);

// Datos de prueba confirmados (no se revierten) para que otra conexión como utoh_app los vea.
// Llevan un sufijo aleatorio para no chocar con otros archivos de prueba ni con las semillas.
const SUF = randomBytes(4).toString('hex');
const ANIO = 2099;

interface Fixture {
  empA: string; empB: string;
  jefe: string; ing: string; ing2: string; admin1: string; admin2: string; usrA: string; usrB: string;
  usuarioJefe: string;
  s1: string; s2: string; s3: string;
  solA: string; solB: string;
  impA: string; impB: string;
  cuoA: string; cuoB: string;
  asiA: string; asiB: string;
  resA: string; resB: string; resNula: string;
  bajA: string; bajB: string;
  bitA: string; bitB: string; bitNula: string;
}
let F: Fixture;

const SISTEMA: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const REVERTIR = new Error('revertir');

const TABLAS_RLS = ['empresas', 'usuarios', 'solicitudes_registro', 'importaciones', 'cuotas', 'asignaciones',
  'resoluciones', 'bajas', 'bitacora'] as const;
type TablaRls = (typeof TABLAS_RLS)[number];

const ctxJefe = (): Contexto => ({ rol: 'jefe', usuarioId: F.jefe, empresaId: null, apartado: null });
const ctxIng = (): Contexto => ({ rol: 'ing', usuarioId: F.ing, empresaId: null, apartado: null });
const ctxAdmin1 = (): Contexto => ({ rol: 'admin1', usuarioId: F.admin1, empresaId: null, apartado: '1' });
const ctxAdmin2 = (): Contexto => ({ rol: 'admin2', usuarioId: F.admin2, empresaId: null, apartado: '2' });
const ctxA = (): Contexto => ({ rol: 'empresa', usuarioId: F.usrA, empresaId: F.empA, apartado: null });
const ctxB = (): Contexto => ({ rol: 'empresa', usuarioId: F.usrB, empresaId: F.empB, apartado: null });

// Transacción como el rol dado, con contexto, que siempre se revierte. El contexto sistema solo
// vale con la conexión utoh_sistema (o el dueño), así que por omisión se usa esa.
async function como(ctx: Contexto, fn: (trx: Transaction<BD>) => Promise<void>,
  rol: RolPrueba = ctx.rol === 'sistema' ? 'sistema' : 'app'): Promise<void> {
  try {
    await conContexto(dbComo(rol), ctx, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

// Transacción sin contexto, o con valores crudos que conContexto rechazaría (utoh_app por omisión).
async function crudo(valores: Record<string, string>, fn: (trx: Transaction<BD>) => Promise<void>, rol: RolPrueba = 'app'): Promise<void> {
  try {
    await dbComo(rol).transaction().execute(async (trx) => {
      for (const [k, v] of Object.entries(valores)) {
        await sql`select set_config(${k}, ${v}, true)`.execute(trx);
      }
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

interface FilaRls { id: string; empresa_id?: string | null; apartado?: string | null }

async function filas(trx: Transaction<BD>, tabla: TablaRls): Promise<FilaRls[]> {
  // utoh_app solo lee algunas columnas de usuarios (0022: sin hash_contrasena).
  const columnas = tabla === 'usuarios' ? sql`id, empresa_id` : sql`*`;
  const { rows } = await sql<FilaRls>`select ${columnas} from ${sql.table(`utoh.${tabla}`)}`.execute(trx);
  return rows;
}

async function ids(trx: Transaction<BD>, tabla: TablaRls): Promise<string[]> {
  return (await filas(trx, tabla)).map((f) => f.id);
}

async function afectadas(trx: Transaction<BD>, consulta: RawBuilder<unknown>): Promise<bigint> {
  const r = await consulta.execute(trx);
  return r.numAffectedRows ?? 0n;
}

async function verificarVacio(trx: Transaction<BD>): Promise<boolean> {
  const { rows } = await sql`select * from utoh.verificar_cadena('bitacora')`.execute(trx);
  return rows.length === 0;
}

// Fuera de sistema la base exige el folio que acaba de emitir siguiente_numero (0020): se pide en
// la misma sentencia. En el contexto sistema (los datos base) no se revisa.
function folio(prefijo: string): RawBuilder<unknown> {
  return sql`(select ${prefijo}::text || '-' || lpad(utoh.siguiente_numero(${prefijo})::text, 6, '0'))`;
}

function codigoCorto(): string {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return `FD-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function insertarImportacion(empresaId: string, apartado: string, sustanciaId: string): RawBuilder<unknown> {
  return sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
    values (${folio(`SOL-IMP-${ANIO}-M${apartado}`)}, ${empresaId}, ${apartado}, ${sustanciaId}, '2903.39.10.00', 5, ${`${ANIO}-06-15`})`;
}

beforeAll(async () => {
  F = await conContexto(dbComo('dueno'), SISTEMA, async (trx) => {
    const uno = async (q: RawBuilder<unknown>): Promise<string> => {
      const { rows } = await q.execute(trx);
      return (rows[0] as { id: string }).id;
    };
    const rtn = (): string => `0801-2099-${String(randomInt(0, 1000000)).padStart(6, '0')}`;
    const empA = await uno(sql`insert into utoh.empresas (nombre, rtn, estado) values (${`Empresa A ${SUF}`}, ${rtn()}, 'activa') returning id`);
    const empB = await uno(sql`insert into utoh.empresas (nombre, rtn, estado) values (${`Empresa B ${SUF}`}, ${rtn()}, 'activa') returning id`);
    const usr = (nombre: string, rol: string, empresa: string | null = null) =>
      uno(sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa)
        values (${nombre}, 'h', ${rol}, ${empresa}, ${rol !== 'empresa'}) returning id`);
    const usuarioJefe = `jefe_${SUF}`;
    const jefe = await usr(usuarioJefe, 'jefe');
    const ing = await usr(`ing_${SUF}`, 'ing');
    const ing2 = await usr(`ing2_${SUF}`, 'ing');
    const admin1 = await usr(`admin1_${SUF}`, 'admin1');
    const admin2 = await usr(`admin2_${SUF}`, 'admin2');
    const usrA = await usr(`empresa_a_${SUF}`, 'empresa', empA);
    const usrB = await usr(`empresa_b_${SUF}`, 'empresa', empB);
    const s1 = await uno(sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('1', ${`R-RLS1-${SUF}`}, '2903.39.10.00') returning id`);
    const s2 = await uno(sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('2', ${`R-RLS2-${SUF}`}, '2903.39.10.00') returning id`);
    const s3 = await uno(sql`insert into utoh.sustancias (apartado, nombre, fraccion, tipo) values ('3', ${`R-RLS3-${SUF}`}, '8415.10.10.00', 'equipo') returning id`);
    await sql`insert into utoh.anios_fiscales (anio) values (${ANIO}) on conflict do nothing`.execute(trx);

    const sol = async (empresa: string, apartado: string): Promise<string> => {
      const id = await uno(sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio('SOL-REG-2026')}, ${empresa}, ${apartado}) returning id`);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now(), resuelta_por = ${jefe} where id = ${id}`.execute(trx);
      return id;
    };
    const solA = await sol(empA, '1');
    const solB = await sol(empB, '2');
    // La base exige cuota para solicitar en el apartado 1: cuoA cubre las importaciones de A.
    const cuoA = await uno(sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${empA}, ${s1}, ${ANIO}, 100) returning id`);
    const cuoB = await uno(sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${empB}, ${s1}, ${ANIO}, 100) returning id`);
    const impA = await uno(sql`${insertarImportacion(empA, '1', s1)} returning id`);
    const impB = await uno(sql`${insertarImportacion(empB, '2', s2)} returning id`);
    const asiA = await uno(sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${empA}, '2', ${s2}) returning id`);
    const asiB = await uno(sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${empB}, '2', ${s2}) returning id`);
    const res = (empresa: string | null, apartado: string | null) =>
      uno(sql`insert into utoh.resoluciones (tipo_objeto, objeto_id, decision, motivo, usuario_id, empresa_id, apartado, firma, id_llave, codigo_corto, confirmado_mfa_en)
        values ('importacion', gen_random_uuid(), 'aprobada', 'Cumple', ${jefe}, ${empresa}, ${apartado}, ${randomBytes(64)}, 'llave', ${codigoCorto()}, now()) returning id`);
    const resA = await res(empA, '1');
    const resB = await res(empB, '2');
    const resNula = await res(null, null);
    const baj = (empresa: string, apartado: string) =>
      uno(sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('cuota', gen_random_uuid(), 'baja', 'Fin de cuota', ${jefe}, ${empresa}, ${apartado}) returning id`);
    const bajA = await baj(empA, '1');
    const bajB = await baj(empB, '2');
    const bit = (empresa: string | null, apartado: string | null, tipo: string) =>
      uno(sql`insert into utoh.bitacora (empresa_id, apartado, tipo, accion) values (${empresa}, ${apartado}, ${tipo}, 'prueba rls') returning id`);
    const bitA = await bit(empA, '1', 'solicitud');
    const bitB = await bit(empB, '2', 'solicitud');
    const bitNula = await bit(null, null, 'sesion');
    return { empA, empB, jefe, ing, ing2, admin1, admin2, usrA, usrB, usuarioJefe, s1, s2, s3, solA, solB, impA, impB, cuoA, cuoB,
      asiA, asiB, resA, resB, resNula, bajA, bajB, bitA, bitB, bitNula };
  });
});

// Filas de la empresa A y de la B en cada tabla con empresa_id.
function deA(t: TablaRls): string {
  return new Map<TablaRls, string>([['solicitudes_registro', F.solA], ['importaciones', F.impA], ['cuotas', F.cuoA],
    ['asignaciones', F.asiA], ['resoluciones', F.resA], ['bajas', F.bajA], ['bitacora', F.bitA]]).get(t) as string;
}
function deB(t: TablaRls): string {
  return new Map<TablaRls, string>([['solicitudes_registro', F.solB], ['importaciones', F.impB], ['cuotas', F.cuoB],
    ['asignaciones', F.asiB], ['resoluciones', F.resB], ['bajas', F.bajB], ['bitacora', F.bitB]]).get(t) as string;
}
const CON_EMPRESA = ['solicitudes_registro', 'importaciones', 'cuotas', 'asignaciones', 'resoluciones', 'bajas', 'bitacora'] as const;

describe('sin contexto o con un rol desconocido no se ve nada', () => {
  it('sin contexto: 0 filas en cada tabla, insertar falla y las funciones de contexto dan null', async () => {
    await crudo({}, async (trx) => {
      for (const t of TABLAS_RLS) {
        const { rows } = await sql<{ c: string }>`select count(*) as c from ${sql.table(`utoh.${t}`)}`.execute(trx);
        expect(rows[0]?.c, t).toBe('0');
      }
      await falla(trx, '42501', insertarImportacion(F.empA, '1', F.s1));
      const { rows } = await sql<Record<string, string | null>>`select utoh.ctx_usuario() as u, utoh.ctx_rol() as r,
        utoh.ctx_empresa() as e, utoh.ctx_apartado() as a`.execute(trx);
      expect(rows[0]).toEqual({ u: null, r: null, e: null, a: null });
    });
  });

  it('contexto con cadenas vacías: las funciones de contexto dan null', async () => {
    await crudo({ 'utoh.usuario_id': '', 'utoh.rol': '', 'utoh.empresa_id': '', 'utoh.apartado': '' }, async (trx) => {
      const { rows } = await sql<Record<string, string | null>>`select utoh.ctx_usuario() as u, utoh.ctx_rol() as r,
        utoh.ctx_empresa() as e, utoh.ctx_apartado() as a`.execute(trx);
      expect(rows[0]).toEqual({ u: null, r: null, e: null, a: null });
    });
  });

  it('verificar_cadena sin contexto lanza el error de la guarda', async () => {
    await crudo({}, async (trx) => {
      for (const t of ['bitacora', 'resoluciones', 'bajas']) {
        await falla(trx, '42501', sql`select * from utoh.verificar_cadena(${t})`, undefined, 'verificar_cadena requiere rol jefe, ing o sistema');
      }
    });
    await crudo({ 'utoh.rol': 'otro' }, async (trx) => {
      await falla(trx, '42501', sql`select * from utoh.verificar_cadena('bitacora')`, undefined, 'verificar_cadena requiere rol jefe, ing o sistema');
    });
  });

  it("utoh_app con rol 'sistema' no ve nada, no crea un jefe y ctx_rol() da null", async () => {
    await crudo({ 'utoh.rol': 'sistema' }, async (trx) => {
      const { rows } = await sql<{ r: string | null }>`select utoh.ctx_rol() as r`.execute(trx);
      expect(rows[0]?.r).toBeNull();
      for (const t of TABLAS_RLS) {
        expect(await ids(trx, t), t).toEqual([]);
      }
      await falla(trx, '42501', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${`falso_jefe_${SUF}`}, 'h', 'jefe', true)`);
      await falla(trx, '42501', sql`insert into utoh.empresas (nombre, rtn) values (${`Falsa ${SUF}`}, '0801-2099-999998')`);
      await falla(trx, '42501', sql`select utoh.totp_guardar(${F.jefe}, 'secreto-falso')`);
      await falla(trx, '42501', sql`select * from utoh.verificar_cadena('bitacora')`);
    });
    // Igual con conContexto: la API puede pedir 'sistema', pero la base no se lo concede.
    await como(SISTEMA, async (trx) => {
      expect(await ids(trx, 'usuarios')).toEqual([]);
      await falla(trx, '42501', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${`falso_jefe2_${SUF}`}, 'h', 'jefe', true)`);
    }, 'app');
  });

  it("utoh_lectura con rol 'sistema' tampoco ve nada", async () => {
    await crudo({ 'utoh.rol': 'sistema' }, async (trx) => {
      const { rows } = await sql<{ r: string | null }>`select utoh.ctx_rol() as r`.execute(trx);
      expect(rows[0]?.r).toBeNull();
      // utoh_lectura no tiene permiso sobre usuarios: las demás tablas, sin filas.
      for (const t of TABLAS_RLS.filter((x) => x !== 'usuarios')) {
        expect(await ids(trx, t), t).toEqual([]);
      }
      await falla(trx, '42501', sql`select * from utoh.verificar_cadena('bitacora')`);
    }, 'lectura');
  });

  it("utoh_sistema con rol 'sistema' sí ve todo y crea un jefe", async () => {
    await como(SISTEMA, async (trx) => {
      const { rows } = await sql<{ r: string | null; u: string }>`select utoh.ctx_rol() as r, session_user as u`.execute(trx);
      expect(rows[0]).toEqual({ r: 'sistema', u: 'utoh_sistema' });
      expect(await ids(trx, 'usuarios')).toEqual(expect.arrayContaining([F.jefe, F.ing, F.usrA, F.usrB]));
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${`jefe_nuevo_${SUF}`}, 'h', 'jefe', true)`.execute(trx);
      expect(await verificarVacio(trx)).toBe(true);
    }, 'sistema');
  });

  it("rol 'otro' no ve nada ni inserta, aunque traiga empresa, usuario y apartado", async () => {
    await crudo({ 'utoh.rol': 'otro', 'utoh.empresa_id': F.empA, 'utoh.usuario_id': F.usrA, 'utoh.apartado': '1' }, async (trx) => {
      for (const t of TABLAS_RLS) {
        expect(await ids(trx, t), t).toEqual([]);
      }
      await falla(trx, '42501', insertarImportacion(F.empA, '1', F.s1));
      await falla(trx, '42501', sql`insert into utoh.bitacora (tipo, accion) values ('general', 'x')`);
    });
  });
});

describe('empresa A', () => {
  it('ve solo su empresa, su usuario y sus filas', async () => {
    await como(ctxA(), async (trx) => {
      expect(await ids(trx, 'empresas')).toEqual([F.empA]);
      expect(await ids(trx, 'usuarios')).toEqual([F.usrA]);
      for (const t of CON_EMPRESA) {
        const fs = await filas(trx, t);
        expect(fs.map((f) => f.id), t).toContain(deA(t));
        expect(fs.every((f) => f.empresa_id === F.empA), t).toBe(true);
      }
    });
  });

  it('no inserta importaciones de B ni en un apartado sin registro aprobado; sí en el suyo', async () => {
    await como(ctxA(), async (trx) => {
      await falla(trx, '42501', insertarImportacion(F.empB, '2', F.s2), undefined, 'row-level security');
      await falla(trx, '42501', insertarImportacion(F.empA, '2', F.s2), undefined, 'row-level security');
      await insertarImportacion(F.empA, '1', F.s1).execute(trx);
    });
  });

  it('solo inserta solicitudes de registro de su empresa', async () => {
    await como(ctxA(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio('SOL-REG-2026')}, ${F.empB}, '3')`);
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio('SOL-REG-2026')}, ${F.empA}, '3')`.execute(trx);
    });
  });

  it('actualizar filas de B afecta 0 filas; cancelar la suya afecta 1', async () => {
    await como(ctxA(), async (trx) => {
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now() where id = ${F.impB}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.empresas set nombre = 'tomada' where id = ${F.empB}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'x' where id = ${F.usrB}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now() where id = ${F.impA}`)).toBe(1n);
    });
  });

  it('no escribe cuotas, asignaciones, resoluciones, bajas ni empresas', async () => {
    await como(ctxA(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${F.empA}, ${F.s1}, ${ANIO}, 999)`);
      await falla(trx, '42501', sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${F.empA}, '2', ${F.s2})`);
      await falla(trx, '42501', sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('cuota', gen_random_uuid(), 'baja', 'x', ${F.usrA}, ${F.empA}, '1')`);
      await falla(trx, '42501', sql`insert into utoh.empresas (nombre, rtn) values (${`Nueva ${SUF}`}, '0801-2099-999999')`);
      expect(await afectadas(trx, sql`update utoh.cuotas set limite_tm = 999 where id = ${F.cuoA}`)).toBe(0n);
    });
  });

  it('en la bitácora solo agrega filas de su empresa, a su nombre', async () => {
    await como(ctxA(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, tipo, accion) values (${F.usrA}, ${F.empB}, 'general', 'x')`);
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, tipo, accion) values (${F.usrA}, null, 'general', 'x')`);
      // Falsificar la autoría del jefe, con o sin empresa.
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, usuario_etiqueta, apartado, tipo, accion)
        values (${F.jefe}, 'Jefe', '1', 'resolucion', 'Aprobó importación')`);
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, tipo, accion) values (${F.jefe}, ${F.empA}, 'general', 'x')`);
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, tipo, accion) values (null, ${F.empA}, 'general', 'x')`);
      // Solo los tipos que la empresa escribe por la API; nunca una resolución ni una fila de seguridad.
      for (const tipo of ['sesion', 'registro', 'solicitud', 'cancelacion']) {
        await sql`insert into utoh.bitacora (usuario_id, empresa_id, tipo, accion) values (${F.usrA}, ${F.empA}, ${tipo}, 'x')`.execute(trx);
      }
      for (const tipo of ['resolucion', 'general', 'seguridad', 'baja', 'cuota', 'edicion', 'vencimiento']) {
        await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion) values (${F.usrA}, ${F.empA}, '1', ${tipo}, 'x')`);
      }
    });
  });

  it('cancela su solicitud pendiente, pero no la aprueba ni la rechaza (importaciones y registros)', async () => {
    await como(ctxA(), async (trx) => {
      const n = randomInt(100000, 1000000);
      await falla(trx, '42501', sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(),
        folio_utoh = ${`UTOH-${n}`}, codigo_autorizacion = ${`COD-${n}`} where id = ${F.impA}`, undefined, 'row-level security');
      await falla(trx, '42501', sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = now() where id = ${F.impA}`, undefined, 'row-level security');
      await falla(trx, '42501', sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now(), resuelta_por = ${F.jefe} where id = ${F.impA}`, undefined, 'row-level security');
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now() where id = ${F.impA}`)).toBe(1n);
      // Ya cancelada deja de ser pendiente: no la puede volver a tocar.
      expect(await afectadas(trx, sql`update utoh.importaciones set resuelta_en = now() where id = ${F.impA}`)).toBe(0n);

      const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
        values (${folio('SOL-REG-2026')}, ${F.empA}, '3') returning id`.execute(trx);
      const sol = rows[0]?.id as string;
      await falla(trx, '42501', sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now() where id = ${sol}`, undefined, 'row-level security');
      await falla(trx, '42501', sql`update utoh.solicitudes_registro set estado = 'rechazada', resuelta_en = now() where id = ${sol}`, undefined, 'row-level security');
      expect(await afectadas(trx, sql`update utoh.solicitudes_registro set estado = 'cancelada', resuelta_en = now() where id = ${sol}`)).toBe(1n);
      // Una solicitud aprobada (de alta por el jefe) tampoco la toca.
      expect(await afectadas(trx, sql`update utoh.solicitudes_registro set estado = 'cancelada', resuelta_en = now() where id = ${F.solA}`)).toBe(0n);
    });
  });

  it('no mueve una fila propia a la empresa B', async () => {
    await como(ctxA(), async (trx) => {
      // El disparador de 0002 o la política lo rechazan; en ningún caso queda en B.
      for (const consulta of [
        sql`update utoh.importaciones set empresa_id = ${F.empB} where id = ${F.impA}`,
        sql`update utoh.importaciones set empresa_id = ${F.empB}, estado = 'cancelada', resuelta_en = now() where id = ${F.impA}`,
        sql`update utoh.usuarios set empresa_id = ${F.empB} where id = ${F.usrA}`,
      ]) {
        await sql`savepoint mover`.execute(trx);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- los comparadores asimétricos de vitest devuelven any
        await expect(consulta.execute(trx)).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|23514)$/) });
        await sql`rollback to savepoint mover`.execute(trx);
      }
      expect(await afectadas(trx, sql`update utoh.solicitudes_registro set empresa_id = ${F.empB} where id = ${F.solA}`)).toBe(0n);
    });
    await como(SISTEMA, async (trx) => {
      const { rows } = await sql<{ e: string }>`select empresa_id as e from utoh.importaciones where id = ${F.impA}`.execute(trx);
      expect(rows[0]?.e).toBe(F.empA);
    });
  });

  it('saldo_cuota como empresa B sobre la cuota de A devuelve cuota_id null', async () => {
    await como(ctxB(), async (trx) => {
      const { rows } = await sql<{ cuota_id: string | null }>`select cuota_id from utoh.saldo_cuota(${F.empA}, ${F.s1}, ${ANIO})`.execute(trx);
      expect(rows).toEqual([{ cuota_id: null }]);
    });
    await como(ctxA(), async (trx) => {
      const { rows } = await sql<{ cuota_id: string | null }>`select cuota_id from utoh.saldo_cuota(${F.empA}, ${F.s1}, ${ANIO})`.execute(trx);
      expect(rows).toEqual([{ cuota_id: F.cuoA }]);
    });
  });
});

describe('administradores', () => {
  it('admin1 ve todas las empresas, ningún usuario ajeno y solo el apartado 1', async () => {
    await como(ctxAdmin1(), async (trx) => {
      const empresas = await ids(trx, 'empresas');
      expect(empresas).toEqual(expect.arrayContaining([F.empA, F.empB]));
      // Solo su propia fila (para cambiar su contraseña); ningún otro usuario.
      expect(await ids(trx, 'usuarios')).toEqual([F.admin1]);
      for (const t of ['solicitudes_registro', 'importaciones', 'resoluciones', 'bajas', 'bitacora'] as const) {
        const fs = await filas(trx, t);
        expect(fs.map((f) => f.id), t).toContain(deA(t));
        expect(fs.map((f) => f.id), t).not.toContain(deB(t));
        expect(fs.every((f) => f.apartado === '1'), t).toBe(true);
      }
      // Bitácora y resoluciones sin apartado (sesión, seguridad) no.
      expect(await ids(trx, 'bitacora')).not.toContain(F.bitNula);
      expect(await ids(trx, 'resoluciones')).not.toContain(F.resNula);
      // Cuotas (apartado 1): todas; asignaciones (apartados 2 y 3): ninguna.
      expect(await ids(trx, 'cuotas')).toEqual(expect.arrayContaining([F.cuoA, F.cuoB]));
      expect(await ids(trx, 'asignaciones')).toEqual([]);
    });
  });

  it('admin1 sin usuario en el contexto no ve ningún usuario', async () => {
    await como({ ...ctxAdmin1(), usuarioId: null }, async (trx) => {
      expect(await ids(trx, 'usuarios')).toEqual([]);
    });
  });

  it('admin2 no ve cuotas y ve las asignaciones del apartado 2', async () => {
    await como(ctxAdmin2(), async (trx) => {
      expect(await ids(trx, 'cuotas')).toEqual([]);
      expect(await ids(trx, 'asignaciones')).toEqual(expect.arrayContaining([F.asiA, F.asiB]));
      const imps = await filas(trx, 'importaciones');
      expect(imps.map((f) => f.id)).toContain(F.impB);
      expect(imps.every((f) => f.apartado === '2')).toBe(true);
    });
  });

  it('un admin con un apartado que no es el suyo no ve nada, ni empresas', async () => {
    await como({ ...ctxAdmin1(), apartado: '2' }, async (trx) => {
      for (const t of [...CON_EMPRESA, 'empresas'] as const) {
        expect(await ids(trx, t), t).toEqual([]);
      }
    });
  });

  it('un admin no cambia el apartado de una asignación suya', async () => {
    await como(ctxAdmin2(), async (trx) => {
      // Con una sustancia del apartado 3 el disparador de 0001 pasa: la rechaza la política.
      await falla(trx, '42501', sql`update utoh.asignaciones set apartado = '3', sustancia_id = ${F.s3} where id = ${F.asiA}`, undefined, 'row-level security');
      await falla(trx, '42501', sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${F.empA}, '3', ${F.s3})`);
    });
  });

  it('bajas rechaza un usuario_id ajeno', async () => {
    await como(ctxAdmin1(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('cuota', ${F.cuoA}, 'baja', 'x', ${F.jefe}, ${F.empA}, '1')`);
    });
    await como(ctxJefe(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('cuota', ${F.cuoA}, 'baja', 'x', ${F.admin1}, ${F.empA}, '1')`);
      await falla(trx, '42501', sql`insert into utoh.resoluciones (tipo_objeto, objeto_id, decision, motivo, usuario_id, firma, id_llave, codigo_corto, confirmado_mfa_en)
        values ('importacion', gen_random_uuid(), 'aprobada', 'x', ${F.ing}, ${randomBytes(64)}, 'llave', ${codigoCorto()}, now())`);
      await sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('cuota', ${F.cuoA}, 'baja', 'x', ${F.jefe}, ${F.empA}, '1')`.execute(trx);
    });
  });

  it('los admins no insertan solicitudes ni importaciones ni resoluciones', async () => {
    await como(ctxAdmin1(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio('SOL-REG-2026')}, ${F.empA}, '3')`);
      await falla(trx, '42501', insertarImportacion(F.empA, '1', F.s1));
      await falla(trx, '42501', sql`insert into utoh.resoluciones (tipo_objeto, objeto_id, decision, motivo, usuario_id, empresa_id, apartado, firma, id_llave, codigo_corto, confirmado_mfa_en)
        values ('importacion', gen_random_uuid(), 'aprobada', 'x', ${F.admin1}, ${F.empA}, '1', ${randomBytes(64)}, 'llave', ${codigoCorto()}, now())`);
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now() where id = ${F.impA}`)).toBe(0n);
    });
  });

  it('admin1 escribe cuotas; admin2 escribe asignaciones de su apartado; cada uno da bajas solo de su apartado', async () => {
    await como(ctxAdmin1(), async (trx) => {
      expect(await afectadas(trx, sql`update utoh.cuotas set limite_tm = 200 where id = ${F.cuoA}`)).toBe(1n);
      await falla(trx, '42501', sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${F.empA}, '2', ${F.s2})`);
      await sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('cuota', ${F.cuoA}, 'baja', 'x', ${F.admin1}, ${F.empA}, '1')`.execute(trx);
      await falla(trx, '42501', sql`insert into utoh.bajas (tipo_objeto, objeto_id, accion, motivo, usuario_id, empresa_id, apartado)
        values ('asignacion', ${F.asiA}, 'baja', 'x', ${F.admin1}, ${F.empA}, '2')`);
    });
    await como(ctxAdmin2(), async (trx) => {
      await falla(trx, '42501', sql`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm) values (${F.empA}, ${F.s1}, ${ANIO}, 1)`);
      expect(await afectadas(trx, sql`update utoh.cuotas set limite_tm = 1 where id = ${F.cuoA}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.asignaciones set activo = false, baja_motivo = 'x', baja_en = now() where id = ${F.asiA}`)).toBe(1n);
    });
  });

  it('en la bitácora un admin agrega filas de su apartado o sin apartado, no de otro', async () => {
    await como(ctxAdmin1(), async (trx) => {
      await sql`insert into utoh.bitacora (usuario_id, apartado, tipo, accion) values (${F.admin1}, '1', 'general', 'x')`.execute(trx);
      await sql`insert into utoh.bitacora (usuario_id, apartado, tipo, accion) values (${F.admin1}, null, 'sesion', 'x')`.execute(trx);
      await sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion) values (${F.admin1}, ${F.empA}, '1', 'cuota', 'x')`.execute(trx);
      // Sin apartado, solo sin empresa: si no, la fila saldría en el historial de esa empresa.
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion) values (${F.admin1}, ${F.empA}, null, 'resolucion', 'x')`);
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion) values (${F.admin1}, ${F.empB}, null, 'sesion', 'x')`);
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, apartado, tipo, accion) values (${F.admin1}, '2', 'general', 'x')`);
      // A nombre de otro usuario, no.
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, apartado, tipo, accion) values (${F.jefe}, '1', 'general', 'x')`);
      await falla(trx, '42501', sql`insert into utoh.bitacora (usuario_id, apartado, tipo, accion) values (null, '1', 'general', 'x')`);
    });
  });

  it('verificar_cadena como admin1 lanza un error', async () => {
    await como(ctxAdmin1(), async (trx) => {
      await falla(trx, '42501', sql`select * from utoh.verificar_cadena('bitacora')`, undefined, 'verificar_cadena requiere rol jefe, ing o sistema');
    });
    await como(ctxA(), async (trx) => {
      await falla(trx, '42501', sql`select * from utoh.verificar_cadena('bitacora')`, undefined, 'verificar_cadena requiere rol jefe, ing o sistema');
    });
    await crudo({}, async (trx) => {
      await falla(trx, '42501', sql`select * from utoh.verificar_cadena('bitacora')`, undefined, 'verificar_cadena requiere rol jefe, ing o sistema');
    });
  });
});

describe('jefe e ing', () => {
  for (const [nombre, ctx] of [['jefe', ctxJefe], ['ing', ctxIng]] as const) {
    it(`${nombre} ve todo`, async () => {
      await como(ctx(), async (trx) => {
        expect(await ids(trx, 'empresas')).toEqual(expect.arrayContaining([F.empA, F.empB]));
        expect(await ids(trx, 'usuarios')).toEqual(expect.arrayContaining([F.jefe, F.ing, F.admin1, F.usrA, F.usrB]));
        for (const t of CON_EMPRESA) {
          expect(await ids(trx, t), t).toEqual(expect.arrayContaining([deA(t), deB(t)]));
        }
        expect(await ids(trx, 'bitacora')).toContain(F.bitNula);
        expect(await ids(trx, 'resoluciones')).toContain(F.resNula);
        const { rows } = await sql<{ problema: string }>`select * from utoh.verificar_cadena('bitacora')`.execute(trx);
        expect(rows).toEqual([]);
      });
    });
  }

  it('ing no inserta ni actualiza solicitudes, importaciones ni resoluciones', async () => {
    await como(ctxIng(), async (trx) => {
      await falla(trx, '42501', insertarImportacion(F.empA, '1', F.s1));
      await falla(trx, '42501', sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folio('SOL-REG-2026')}, ${F.empA}, '3')`);
      await falla(trx, '42501', sql`insert into utoh.resoluciones (tipo_objeto, objeto_id, decision, motivo, usuario_id, firma, id_llave, codigo_corto, confirmado_mfa_en)
        values ('importacion', gen_random_uuid(), 'aprobada', 'x', ${F.ing}, ${randomBytes(64)}, 'llave', ${codigoCorto()}, now())`);
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'cancelada', resuelta_en = now() where id = ${F.impA}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.solicitudes_registro set motivo = 'x' where id = ${F.solA}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.cuotas set limite_tm = 1 where id = ${F.cuoA}`)).toBe(0n);
      expect(await afectadas(trx, sql`update utoh.empresas set nombre = 'x' where id = ${F.empA}`)).toBe(0n);
    });
  });

  it('jefe resuelve: inserta resoluciones y actualiza importaciones', async () => {
    await como(ctxJefe(), async (trx) => {
      await sql`insert into utoh.resoluciones (tipo_objeto, objeto_id, decision, motivo, usuario_id, usuario_nombre, contrato_firma, empresa_id, apartado, firma, id_llave, codigo_corto, confirmado_mfa_en)
        values ('importacion', ${F.impA}, 'rechazada', 'x', ${F.jefe}, ${F.usuarioJefe}, 2, ${F.empA}, '1', ${randomBytes(64)}, 'llave', ${codigoCorto()}, now())`.execute(trx);
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = now(), resuelta_por = ${F.jefe} where id = ${F.impA}`)).toBe(1n);
      await falla(trx, '42501', insertarImportacion(F.empA, '1', F.s1));
    });
  });

  it('el jefe resuelve y anula solo a su nombre (resuelta_por y anulada_por)', async () => {
    await como(ctxJefe(), async (trx) => {
      const rls = 'row-level security';
      // Importaciones: a nombre de otro, o sin nombre, no.
      await falla(trx, '42501', sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = now(), resuelta_por = ${F.ing} where id = ${F.impA}`, undefined, rls);
      await falla(trx, '42501', sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = now() where id = ${F.impA}`, undefined, rls);
      const n = randomInt(100000, 1000000);
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = now(), resuelta_por = ${F.jefe},
        folio_utoh = ${`UTOH-${n}`}, codigo_autorizacion = ${`COD-${n}`} where id = ${F.impA}`)).toBe(1n);
      await falla(trx, '42501', sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), anulada_por = ${F.ing}, motivo_anulacion = 'x' where id = ${F.impA}`, undefined, rls);
      expect(await afectadas(trx, sql`update utoh.importaciones set estado = 'anulada', anulada_en = now(), anulada_por = ${F.jefe}, motivo_anulacion = 'x' where id = ${F.impA}`)).toBe(1n);
    });
    // Una solicitud de registro pendiente creada por la empresa A, resuelta por el jefe.
    await como(SISTEMA, async (trx) => {
      const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
        values (${folio('SOL-REG-2026')}, ${F.empA}, '3') returning id`.execute(trx);
      const sol = rows[0]?.id as string;
      await sql`select set_config('utoh.rol', 'jefe', true), set_config('utoh.usuario_id', ${F.jefe}, true)`.execute(trx);
      await falla(trx, '42501', sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now(), resuelta_por = ${F.ing} where id = ${sol}`, undefined, 'row-level security');
      await falla(trx, '42501', sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now() where id = ${sol}`, undefined, 'row-level security');
      expect(await afectadas(trx, sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now(), resuelta_por = ${F.jefe} where id = ${sol}`)).toBe(1n);
    });
  });
});

describe('usuarios: cambios permitidos', () => {
  it('cualquier rol cambia su propia contraseña, pero no su usuario, rol, empresa, activo ni segundo factor', async () => {
    await como(ctxA(), async (trx) => {
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'nuevo', debe_cambiar_contrasena = false where id = ${F.usrA}`)).toBe(1n);
      for (const cambio of [sql`usuario = 'otro_nombre'`, sql`rol = 'jefe', empresa_id = null`, sql`empresa_id = ${F.empB}`, sql`activo = false`, sql`requiere_mfa = true`]) {
        await falla(trx, '42501', sql`update utoh.usuarios set ${cambio} where id = ${F.usrA}`);
      }
    });
    await como(ctxAdmin1(), async (trx) => {
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'nuevo' where id = ${F.admin1}`)).toBe(1n);
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'admin2' where id = ${F.admin1}`);
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'x' where id = ${F.admin2}`)).toBe(0n);
    });
  });

  it('ing restablece contraseña y activo de empresas y admins', async () => {
    await como(ctxIng(), async (trx) => {
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'temp', debe_cambiar_contrasena = true where id = ${F.usrA}`)).toBe(1n);
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'temp', debe_cambiar_contrasena = true where id = ${F.admin1}`)).toBe(1n);
      expect(await afectadas(trx, sql`update utoh.usuarios set activo = false where id = ${F.admin2}`)).toBe(1n);
      // Su propia contraseña, sí.
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'nuevo' where id = ${F.ing}`)).toBe(1n);
    });
  });

  it('ing no crea usuarios, no toca a otro ing ni al jefe, no asciende a nadie ni cambia su rol', async () => {
    await como(ctxIng(), async (trx) => {
      for (const rol of ['admin3', 'ing', 'jefe']) {
        await falla(trx, '42501', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${`nuevo_${rol}_${SUF}`}, 'h', ${rol}, true)`);
      }
      await falla(trx, '42501', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id) values (${`nuevo_emp_${SUF}`}, 'h', 'empresa', ${F.empA})`);
      await falla(trx, '42501', sql`update utoh.usuarios set hash_contrasena = 'temp' where id = ${F.ing2}`, undefined, 'El ing solo restablece');
      await falla(trx, '42501', sql`update utoh.usuarios set activo = false where id = ${F.ing2}`, undefined, 'El ing solo restablece');
      await falla(trx, '42501', sql`update utoh.usuarios set hash_contrasena = 'temp' where id = ${F.jefe}`, undefined, 'jefe');
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'ing', hash_contrasena = 'temp' where id = ${F.admin1}`);
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'jefe' where id = ${F.admin1}`, undefined, 'jefe');
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'admin1' where id = ${F.admin2}`);
      await falla(trx, '42501', sql`update utoh.usuarios set empresa_id = ${F.empB} where id = ${F.usrA}`);
      await falla(trx, '42501', sql`update utoh.usuarios set requiere_mfa = true where id = ${F.usrA}`);
      await falla(trx, '42501', sql`update utoh.usuarios set correo = ${`tomada_${SUF}@ejemplo.demo`} where id = ${F.usrA}`, undefined, 'El ing solo restablece');
      await falla(trx, '42501', sql`update utoh.usuarios set correo = ${`tomada2_${SUF}@ejemplo.demo`} where id = ${F.admin1}`, undefined, 'El ing solo restablece');
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'jefe' where id = ${F.ing}`);
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'admin1' where id = ${F.ing}`);
      await falla(trx, '42501', sql`update utoh.usuarios set activo = false where id = ${F.ing}`);
    });
  });

  it('el jefe crea personal pero no jefes', async () => {
    await como(ctxJefe(), async (trx) => {
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${`admin3_${SUF}`}, 'h', 'admin3', true)`.execute(trx);
      // El personal no puede quedar sin segundo factor (spec §7).
      await falla(trx, '23514', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol) values (${`admin3b_${SUF}`}, 'h', 'admin3')`, 'usuarios_mfa_personal');
      await falla(trx, '23514', sql`update utoh.usuarios set requiere_mfa = false where id = ${F.ing}`, 'usuarios_mfa_personal');
      await falla(trx, '42501', sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, requiere_mfa) values (${`jefe2_${SUF}`}, 'h', 'jefe', true)`, undefined, 'jefe');
      await falla(trx, '42501', sql`update utoh.usuarios set rol = 'jefe' where id = ${F.admin1}`, undefined, 'jefe');
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'temp' where id = ${F.ing}`)).toBe(1n);
    });
  });

  it('solo jefe, sistema y cada admin en su apartado escriben sustancias; siguiente_numero sirve a todos', async () => {
    const insertar = (apartado: string, tipo: string | null = null): RawBuilder<unknown> =>
      sql`insert into utoh.sustancias (apartado, nombre, fraccion, tipo) values (${apartado}, ${`S-${randomBytes(4).toString('hex')}`}, '2903.39.10.00', ${tipo})`;
    for (const ctx of [ctxA(), ctxIng()]) {
      await como(ctx, async (trx) => {
        await falla(trx, '42501', insertar('1'), undefined, 'sustancias');
        await falla(trx, '42501', sql`update utoh.sustancias set pcg_nota = 'x' where id = ${F.s1}`, undefined, 'sustancias');
        // Los folios los piden los flujos de solicitud de la empresa (por siguiente_numero, definer).
        await sql`select utoh.siguiente_numero('SOL-IMP-2092-M2')`.execute(trx);
      });
    }
    await como(ctxAdmin2(), async (trx) => {
      const { rows } = await sql<{ id: string }>`${insertar('2')} returning id`.execute(trx);
      const nueva = rows[0]?.id as string;
      expect(await afectadas(trx, sql`update utoh.sustancias set pcg_nota = 'x' where id = ${F.s2}`)).toBe(1n);
      await falla(trx, '42501', insertar('1'), undefined, 'sustancias');
      await falla(trx, '42501', sql`update utoh.sustancias set pcg_nota = 'x' where id = ${F.s1}`, undefined, 'sustancias');
      // No puede llevarse una sustancia suya (sin cuotas ni asignaciones) a otro apartado.
      await falla(trx, '42501', sql`update utoh.sustancias set apartado = '1' where id = ${nueva}`, undefined, 'sustancias');
    });
    await como({ ...ctxAdmin1(), apartado: '2' }, async (trx) => {
      await falla(trx, '42501', insertar('2'), undefined, 'sustancias');
    });
    await como(ctxJefe(), async (trx) => {
      await insertar('3', 'equipo').execute(trx);
      expect(await afectadas(trx, sql`update utoh.sustancias set pcg_nota = 'x' where id = ${F.s1}`)).toBe(1n);
    });
  });

  it('el jefe cambia su propia contraseña pero no sus datos; sistema sí puede modificar al jefe', async () => {
    await como(ctxJefe(), async (trx) => {
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'nuevo' where id = ${F.jefe}`)).toBe(1n);
      await falla(trx, '42501', sql`update utoh.usuarios set activo = false where id = ${F.jefe}`);
    });
    await como(SISTEMA, async (trx) => {
      expect(await afectadas(trx, sql`update utoh.usuarios set hash_contrasena = 'recuperado', debe_cambiar_contrasena = true where id = ${F.jefe}`)).toBe(1n);
    });
  });
});

describe('segundo factor e inicio de sesión', () => {
  it('select directo a mfa_totp como utoh_app da 42501 con cualquier rol', async () => {
    for (const ctx of [SISTEMA, ctxJefe(), ctxIng(), ctxAdmin1(), ctxA()]) {
      await como(ctx, async (trx) => {
        await falla(trx, '42501', sql`select * from utoh.mfa_totp`);
        await falla(trx, '42501', sql`insert into utoh.mfa_totp (usuario_id, secreto_cifrado) values (${F.usrA}, 'x')`);
      });
    }
    await crudo({}, async (trx) => {
      await falla(trx, '42501', sql`select * from utoh.mfa_totp`);
    });
  });

  it('totp_guardar, totp_obtener y totp_marcar_paso: el mismo paso no se acepta dos veces', async () => {
    // La empresa inscribe su propio secreto; obtener y marcar corren antes del contexto (inicio de sesión).
    await como(ctxA(), async (trx) => {
      await sql`select utoh.totp_guardar(${F.usrA}, 'secreto-cifrado')`.execute(trx);
      const { rows } = await sql<{ secreto_cifrado: string; ultimo_paso: string | null }>`select * from utoh.totp_obtener(${F.usrA})`.execute(trx);
      expect(rows).toEqual([{ secreto_cifrado: 'secreto-cifrado', ultimo_paso: null }]);
      const marcar = async (paso: number): Promise<boolean> => {
        const { rows: r } = await sql<{ ok: boolean }>`select utoh.totp_marcar_paso(${F.usrA}, ${paso}) as ok`.execute(trx);
        return r[0]?.ok as boolean;
      };
      expect(await marcar(5)).toBe(true);
      expect(await marcar(5)).toBe(false);
      expect(await marcar(4)).toBe(false);
      expect(await marcar(6)).toBe(true);
      const { rows: despues } = await sql<{ ultimo_paso: string }>`select ultimo_paso from utoh.totp_obtener(${F.usrA})`.execute(trx);
      expect(despues).toEqual([{ ultimo_paso: '6' }]);
      // Reinscribir cambia el secreto y reinicia el último paso.
      await sql`select utoh.totp_guardar(${F.usrA}, 'otro-secreto')`.execute(trx);
      const { rows: nuevo } = await sql<{ secreto_cifrado: string; ultimo_paso: string | null }>`select * from utoh.totp_obtener(${F.usrA})`.execute(trx);
      expect(nuevo).toEqual([{ secreto_cifrado: 'otro-secreto', ultimo_paso: null }]);
      // Sin secreto inscrito: no hay fila y no se marca.
      expect((await sql`select * from utoh.totp_obtener(${F.usrB})`.execute(trx)).rows).toEqual([]);
      const { rows: sinFila } = await sql<{ ok: boolean }>`select utoh.totp_marcar_paso(${F.usrB}, 1) as ok`.execute(trx);
      expect(sinFila[0]?.ok).toBe(false);
    });
  });

  it('totp_guardar: cada quien inscribe el suyo; ing y jefe restablecen a quien les toca; al jefe solo sistema', async () => {
    const guardar = (u: string): RawBuilder<unknown> => sql`select utoh.totp_guardar(${u}, 'secreto-nuevo')`;
    const M = 'totp_guardar';
    // Sin contexto, nadie.
    await crudo({}, async (trx) => {
      await falla(trx, '42501', guardar(F.jefe), undefined, M);
      await falla(trx, '42501', guardar(F.usrA), undefined, M);
    });
    // La empresa: solo el suyo, nunca el del jefe ni el de otra empresa.
    await como(ctxA(), async (trx) => {
      await falla(trx, '42501', guardar(F.jefe), undefined, M);
      await falla(trx, '42501', guardar(F.usrB), undefined, M);
      await guardar(F.usrA).execute(trx);
    });
    // Un usuario con el contexto de otro rol no inscribe su fila (el contexto debe ser coherente).
    await como({ ...ctxA(), rol: 'admin1', empresaId: null, apartado: '1' }, async (trx) => {
      await falla(trx, '42501', guardar(F.usrA), undefined, M);
    });
    // ing: empresas y admins; no al jefe, no a otro ing.
    await como(ctxIng(), async (trx) => {
      await falla(trx, '42501', guardar(F.jefe), undefined, M);
      await falla(trx, '42501', guardar(F.ing2), undefined, M);
      await guardar(F.usrA).execute(trx);
      await guardar(F.admin1).execute(trx);
      await guardar(F.ing).execute(trx);
    });
    // jefe: el suyo, el del ing (spec §7), admins y empresas.
    await como(ctxJefe(), async (trx) => {
      await guardar(F.jefe).execute(trx);
      await guardar(F.ing).execute(trx);
      await guardar(F.admin2).execute(trx);
      await guardar(F.usrB).execute(trx);
    });
    // Un admin no restablece a nadie más.
    await como(ctxAdmin1(), async (trx) => {
      await falla(trx, '42501', guardar(F.usrA), undefined, M);
      await falla(trx, '42501', guardar(F.jefe), undefined, M);
      await guardar(F.admin1).execute(trx);
    });
    // Solo sistema (utoh_sistema) toca el del jefe sin ser el jefe.
    await como(SISTEMA, async (trx) => {
      await guardar(F.jefe).execute(trx);
    });
    // Un usuario inactivo no se inscribe a sí mismo.
    await como(SISTEMA, async (trx) => {
      await sql`update utoh.usuarios set activo = false where id = ${F.usrB}`.execute(trx);
      await sql`select set_config('utoh.rol', 'empresa', true), set_config('utoh.usuario_id', ${F.usrB}, true), set_config('utoh.empresa_id', ${F.empB}, true)`.execute(trx);
      await falla(trx, '42501', guardar(F.usrB), undefined, M);
    });
  });

  it('totp_marcar_paso no acepta un paso del futuro lejano (no puede bloquear el segundo factor de nadie)', async () => {
    await crudo({}, async (trx) => {
      const { rows } = await sql<{ p: string }>`select (floor(extract(epoch from now()) / 30))::bigint::text as p`.execute(trx);
      const actual = BigInt(rows[0]?.p as string);
      await falla(trx, '22023', sql`select utoh.totp_marcar_paso(${F.usrA}, ${(actual + 1000n).toString()})`);
      await sql`select utoh.totp_marcar_paso(${F.usrA}, ${(actual + 1n).toString()})`.execute(trx);
    });
  });

  it('las funciones del segundo factor rechazan valores nulos', async () => {
    await crudo({}, async (trx) => {
      await falla(trx, '22004', sql`select utoh.totp_guardar(null, 'x')`);
      await falla(trx, '22004', sql`select utoh.totp_guardar(${F.usrA}, null)`);
      await falla(trx, '22004', sql`select * from utoh.totp_obtener(null)`);
      await falla(trx, '22004', sql`select utoh.totp_marcar_paso(${F.usrA}, null)`);
      await falla(trx, '22004', sql`select * from utoh.usuario_para_login(null)`);
    });
  });

  it('usuario_para_login encuentra al usuario sin importar mayúsculas y no requiere contexto', async () => {
    await crudo({}, async (trx) => {
      const { rows } = await sql<{ id: string; rol: string; hash_contrasena: string }>`select * from utoh.usuario_para_login(${F.usuarioJefe.toUpperCase()})`.execute(trx);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: F.jefe, rol: 'jefe', hash_contrasena: 'h', activo: true, requiere_mfa: true, debe_cambiar_contrasena: true, empresa_id: null });
      const { rows: nada } = await sql`select * from utoh.usuario_para_login(${`no_existe_${SUF}`})`.execute(trx);
      expect(nada).toEqual([]);
    });
  });

  it('utoh_lectura no ejecuta usuario_para_login ni las funciones del segundo factor', async () => {
    const lectura = dbComo('lectura');
    await expect(sql`select * from utoh.usuario_para_login('jefe')`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select * from utoh.totp_obtener(${F.usrA})`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select utoh.totp_marcar_paso(${F.usrA}, 1)`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select utoh.totp_guardar(${F.usrA}, 'x')`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
  });

  it('ninguna función security definer se puede ejecutar por PUBLIC', async () => {
    // Una ACL nula equivale a la de omisión, que da EXECUTE a PUBLIC (grantee 0).
    const { rows } = await sql<{ f: string }>`select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'utoh' and p.prosecdef
        and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))`
      .execute(dbComo('dueno'));
    expect(rows).toEqual([]);
  });
});

describe('consecutivos', () => {
  it('utoh_app no escribe consecutivos con ningún contexto: solo siguiente_numero los avanza', async () => {
    for (const ctx of [SISTEMA, ctxJefe(), ctxIng(), ctxAdmin1(), ctxA()]) {
      await como(ctx, async (trx) => {
        // siguiente_numero solo acepta claves de folio (0020); cada vuelta se revierte.
        const clave = 'SOL-IMP-2092-M1';
        const { rows } = await sql<{ n: string }>`select utoh.siguiente_numero(${clave})::text as n`.execute(trx);
        expect(rows[0]?.n, ctx.rol).toBe('1');
        await falla(trx, '42501', sql`insert into utoh.consecutivos (clave, ultimo) values (${`${clave}-b`}, 1)`);
        await falla(trx, '42501', sql`update utoh.consecutivos set ultimo = 0 where clave = ${clave}`);
        await falla(trx, '42501', sql`insert into utoh.consecutivos (clave, ultimo) values (${clave}, 1) on conflict (clave) do update set ultimo = 0`);
      });
    }
  });
});

describe('permisos de la base de pruebas', () => {
  it('como en producción (00-roles.sh): PUBLIC no tiene TEMP ni CONNECT y nadie crea en public', async () => {
    const { rows } = await sql<{ temp_app: boolean; temp_publico: boolean; crear_publico: boolean }>`select
        has_database_privilege('utoh_app', current_database(), 'TEMP') as temp_app,
        exists (select 1 from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
                 where d.datname = current_database() and a.grantee = 0) as temp_publico,
        has_schema_privilege('utoh_app', 'public', 'CREATE') as crear_publico`.execute(dbComo('dueno'));
    expect(rows[0]).toEqual({ temp_app: false, temp_publico: false, crear_publico: false });
  });
});

describe('catálogo común', () => {
  it('sustancias, anios_fiscales y consecutivos se leen con cualquier rol válido', async () => {
    for (const ctx of [SISTEMA, ctxJefe(), ctxIng(), ctxAdmin1(), ctxAdmin2(), ctxA()]) {
      await como(ctx, async (trx) => {
        const { rows } = await sql<{ id: string }>`select id from utoh.sustancias where id = ${F.s1}`.execute(trx);
        expect(rows, ctx.rol).toHaveLength(1);
        const { rows: anios } = await sql`select anio from utoh.anios_fiscales where anio = ${ANIO}`.execute(trx);
        expect(anios, ctx.rol).toHaveLength(1);
        await sql`select clave from utoh.consecutivos`.execute(trx);
      });
    }
  });
});
