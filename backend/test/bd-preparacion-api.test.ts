import { randomBytes, randomInt } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { recalcularEmpresa } from '../src/modulos/registro/servicio.js';
import { empresa, enTx, falla, folioReg, siguiente, sustancia, usuario } from './ayuda-bd.js';
import { cerrarTodas, dbComo, type RolPrueba } from './ayuda.js';

afterAll(cerrarTodas);

const SUF = randomBytes(4).toString('hex');
const SISTEMA: Contexto = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null };
const REVERTIR = new Error('revertir');

// Folio fuera del rango que usan otros archivos, para los datos que se confirman.
function folioAlto(): string {
  return `SOL-REG-2026-${800000 + randomInt(0, 99999)}`;
}

function rtn(): string {
  return `0801-2099-${String(randomInt(0, 1000000)).padStart(6, '0')}`;
}

interface Fila { [k: string]: unknown }

async function filas<T extends Fila>(trx: Transaction<BD>, consulta: ReturnType<typeof sql<T>>): Promise<T[]> {
  return (await consulta.execute(trx)).rows;
}

async function comoCtx(ctx: Contexto, fn: (trx: Transaction<BD>) => Promise<void>, rol: RolPrueba = ctx.rol === 'sistema' ? 'sistema' : 'app'): Promise<void> {
  try {
    await conContexto(dbComo(rol), ctx, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    });
  } catch (e) {
    if (e !== REVERTIR) throw e;
  }
}

const registrar = (trx: Transaction<BD>, o: { id: string; nombre: string; rtn: string; correo: string; usuario: string; apartados: string[] }) =>
  filas<{ folio: string; apartado: string }>(trx, sql`select * from utoh.registrar_empresa(${o.id}::uuid, ${o.nombre}, ${o.rtn}, ${o.correo},
    'rep-cif', 'tel-cif', 'dir-cif', ${o.usuario}, 'hash-argon', ${o.apartados}::text[], 'peticion-1', 'ip-hmac-1')`);

describe('la base fija la etiqueta de bitácora', () => {
  let empId = '';
  let usrId = '';
  let usrNombre = '';
  beforeAll(async () => {
    await conContexto(dbComo('dueno'), SISTEMA, async (trx) => {
      const e = await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, estado) values (${`Etiqueta ${SUF}`}, ${rtn()}, 'activa') returning id`);
      empId = e[0]?.id as string;
      usrNombre = `empresa_etq_${SUF}`;
      const u = await filas<{ id: string }>(trx, sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id)
        values (${usrNombre}, 'h', 'empresa', ${empId}) returning id`);
      usrId = u[0]?.id as string;
    });
  });

  it('un insert con usuario_etiqueta = Jefe desde contexto empresa queda con el usuario real', async () => {
    await comoCtx({ rol: 'empresa', usuarioId: usrId, empresaId: empId, apartado: null }, async (trx) => {
      await sql`insert into utoh.bitacora (usuario_id, usuario_etiqueta, empresa_id, tipo, accion)
        values (${usrId}, 'Jefe', ${empId}, 'sesion', 'prueba etiqueta')`.execute(trx);
      const r = await filas<{ usuario_etiqueta: string }>(trx, sql`select usuario_etiqueta from utoh.bitacora where accion = 'prueba etiqueta'`);
      expect(r).toHaveLength(1);
      expect(r[0]?.usuario_etiqueta).toBe(usrNombre);
    });
  });

  it('con usuario_id nulo queda Sistema', async () => {
    await enTx(async (trx) => {
      const r = await filas<{ usuario_etiqueta: string }>(trx, sql`insert into utoh.bitacora (usuario_etiqueta, tipo, accion)
        values ('Jefe', 'general', 'sin usuario') returning usuario_etiqueta`);
      expect(r[0]?.usuario_etiqueta).toBe('Sistema');
    });
  });
});

// Estas pruebas corren como dueño con contexto 'sistema'. Desde 0012 ese contexto (el de la
// importación por consola) conserva la fecha que trae la fila y, si no trae ninguna, usa la de la
// base. Que para la API (utoh_app) las fechas las sigue fijando la base lo prueba
// respaldo-importar.test.ts.
describe('las fechas las fija la base, salvo que el contexto sistema traiga la suya', () => {
  const ANTES = '2020-01-01T00:00:00Z';
  const ahora = (col: string) => sql.raw(`abs(extract(epoch from (${col} - now()))) < 1`);

  it('solicitudes_registro: creada_en y vence_en al insertar, resuelta_en al resolver', async () => {
    await enTx(async (trx) => {
      const emp = await empresa(trx, `Fechas SR ${SUF}`);
      const ins = await filas<{ creada: boolean; vence: boolean }>(trx, sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, creada_en, vence_en)
        values (${folioReg()}, ${emp}, '1', ${ANTES}, '2099-01-01T00:00:00Z')
        returning creada_en = ${ANTES}::timestamptz as creada, vence_en = '2099-01-01T00:00:00Z'::timestamptz as vence`);
      expect(ins[0]).toEqual({ creada: true, vence: true });

      // El apartado 1 ya tiene una pendiente; las otras tres resoluciones usan el 2, el 3 y, tras
      // rechazarla, otra vez el 1. Sin fechas: las de la base.
      for (const [apartado, estado, resuelta] of [['2', 'cancelada', ANTES], ['3', 'aprobada', null], ['2', 'rechazada', ANTES]] as const) {
        const s = await filas<{ id: string; creada: boolean; vence: boolean }>(trx, sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
          values (${folioReg()}, ${emp}, ${apartado}) returning id, ${ahora('creada_en')} as creada, vence_en = creada_en + interval '5 days' as vence`);
        expect(s[0]).toMatchObject({ creada: true, vence: true });
        const r = await filas<{ ok: boolean }>(trx, sql`update utoh.solicitudes_registro set estado = ${estado}, resuelta_en = ${resuelta}::timestamptz
          where id = ${s[0]?.id} returning ${resuelta === null ? ahora('resuelta_en') : sql`resuelta_en = ${ANTES}::timestamptz`} as ok`);
        expect(r[0]?.ok, estado).toBe(true);
      }
    });
  });

  it('importaciones: creada_en, resuelta_en y anulada_en', async () => {
    await enTx(async (trx) => {
      const emp = await empresa(trx, `Fechas IMP ${SUF}`);
      const sus = await sustancia(trx, '2', `R-FECHAS-${SUF}`);
      const jefe = await usuario(trx, 'jefe');
      const nueva = async (creada: string | null): Promise<string> => {
        const n = siguiente();
        const r = await filas<{ id: string; ok: boolean }>(trx, sql`insert into utoh.importaciones
          (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, creada_en)
          values (${`SOL-IMP-2026-M2-${String(n).padStart(6, '0')}`}, ${emp}, '2', ${sus}, '2903.39.10.00', 5, '2026-06-15', ${creada}::timestamptz)
          returning id, ${creada === null ? ahora('creada_en') : sql`creada_en = ${creada}::timestamptz`} as ok`);
        expect(r[0]?.ok).toBe(true);
        return r[0]?.id as string;
      };
      const ok = async (consulta: ReturnType<typeof sql<{ ok: boolean }>>): Promise<void> => {
        expect((await filas(trx, consulta))[0]?.ok).toBe(true);
      };

      const rechazada = await nueva(ANTES);
      await ok(sql`update utoh.importaciones set estado = 'rechazada', resuelta_en = ${ANTES} where id = ${rechazada}
        returning resuelta_en = ${ANTES}::timestamptz as ok`);
      const cancelada = await nueva(null);
      await ok(sql`update utoh.importaciones set estado = 'cancelada' where id = ${cancelada} returning ${ahora('resuelta_en')} as ok`);

      const id = await nueva(ANTES);
      const n = siguiente();
      await ok(sql`update utoh.importaciones set estado = 'aprobada', resuelta_en = ${ANTES}, folio_utoh = ${`UTOH-F-${n}`},
        codigo_autorizacion = ${`COD-F-${n}`} where id = ${id}
        returning resuelta_en = ${ANTES}::timestamptz as ok`);
      await ok(sql`update utoh.importaciones set estado = 'anulada', anulada_por = ${jefe}, motivo_anulacion = 'error'
        where id = ${id} returning ${ahora('anulada_en')} as ok`);
    });
  });

  it('importaciones.importada: solo el contexto sistema la pone al insertar y no cambia', async () => {
    await enTx(async (trx) => {
      const emp = await empresa(trx, `Importada ${SUF}`);
      const sus = await sustancia(trx, '2', `R-IMPORTADA-${SUF}`);
      const n = siguiente();
      const r = await filas<{ id: string; importada: boolean }>(trx, sql`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, importada)
        values (${`SOL-IMP-2026-M2-${String(n).padStart(6, '0')}`}, ${emp}, '2', ${sus}, '2903.39.10.00', 5, '2026-06-15', true)
        returning id, importada`);
      expect(r[0]?.importada).toBe(true);
      const u = await filas<{ importada: boolean }>(trx, sql`update utoh.importaciones set importada = false where id = ${r[0]?.id} returning importada`);
      expect(u[0]?.importada).toBe(true);
      // Una importada puede quedar anulada sin usuario (quien la anuló no existe en esta base).
      await filas<{ id: string }>(trx, sql`update utoh.importaciones set estado = 'aprobada', folio_utoh = ${`UTOH-I-${n}`}, codigo_autorizacion = ${`COD-I-${n}`}
        where id = ${r[0]?.id} returning id`);
      const a = await filas<{ estado: string }>(trx, sql`update utoh.importaciones set estado = 'anulada', motivo_anulacion = 'error'
        where id = ${r[0]?.id} returning estado`);
      expect(a[0]?.estado).toBe('anulada');
    });
  });
});

describe('registro_preparar y registrar_empresa', () => {
  it('una empresa nueva queda pendiente con su usuario inactivo y una solicitud por apartado', async () => {
    await enTx(async (trx) => {
      const correo = `nueva.${SUF}@ejemplo.hn`;
      const id = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar(${rtn()}, ${correo}) as id`))[0]?.id as string;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      const res = await registrar(trx, { id, nombre: `Nueva ${SUF}`, rtn: '0801-2099-111111', correo, usuario: `nueva.${SUF}`, apartados: ['1', '3', '1', '9'] });
      expect(res).toHaveLength(2);
      for (const r of res) expect(r.folio).toMatch(/^SOL-REG-\d{4}-\d{6}$/);
      expect(res.map((r) => r.apartado)).toEqual(['1', '3']);

      const e = await filas<{ estado: string; correo: string; representante_cifrado: string }>(trx, sql`select estado, correo, representante_cifrado from utoh.empresas where id = ${id}`);
      expect(e).toEqual([{ estado: 'pendiente', correo, representante_cifrado: 'rep-cif' }]);
      const u = await filas<{ rol: string; activo: boolean; hash_contrasena: string }>(trx, sql`select rol, activo, hash_contrasena from utoh.usuarios where empresa_id = ${id}`);
      expect(u).toEqual([{ rol: 'empresa', activo: false, hash_contrasena: 'hash-argon' }]);
      const s = await filas<{ estado: string; apartado: string }>(trx, sql`select estado, apartado from utoh.solicitudes_registro where empresa_id = ${id} order by apartado`);
      expect(s).toEqual([{ estado: 'pendiente', apartado: '1' }, { estado: 'pendiente', apartado: '3' }]);
      const b = await filas<{ tipo: string; usuario_id: string | null; usuario_etiqueta: string; id_peticion: string; ip_hmac: string }>(trx,
        sql`select tipo, usuario_id, usuario_etiqueta, id_peticion, ip_hmac from utoh.bitacora where empresa_id = ${id} order by apartado`);
      expect(b).toEqual([
        { tipo: 'registro', usuario_id: null, usuario_etiqueta: 'Sistema', id_peticion: 'peticion-1', ip_hmac: 'ip-hmac-1' },
        { tipo: 'registro', usuario_id: null, usuario_etiqueta: 'Sistema', id_peticion: 'peticion-1', ip_hmac: 'ip-hmac-1' },
      ]);
    });
  });

  it('reutiliza una empresa sin_registro con el mismo RTN escrito con espacios y su usuario', async () => {
    await enTx(async (trx) => {
      const viejo = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Vieja ${SUF}`}, '08012099222222', ${`vieja.${SUF}@ejemplo.hn`}, 'sin_registro') returning id`))[0]?.id as string;
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa)
        values (${`vieja.${SUF}`}, 'hash-viejo', 'empresa', ${viejo}, false, false)`.execute(trx);

      const id = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar('0801 2099 222222', 'otro@ejemplo.hn') as id`))[0]?.id;
      expect(id).toBe(viejo);
      const res = await registrar(trx, { id: viejo, nombre: `Vieja ${SUF}`, rtn: '0801-2099-222222', correo: `vieja.${SUF}@ejemplo.hn`, usuario: `otro.${SUF}`, apartados: ['2'] });
      expect(res).toHaveLength(1);
      // La empresa y su usuario no cambian: lo propuesto queda guardado con la solicitud.
      const e = await filas<{ estado: string; nombre: string }>(trx, sql`select estado, nombre from utoh.empresas where rtn like '%222222' and id = ${viejo}`);
      expect(e).toEqual([{ estado: 'sin_registro', nombre: `Vieja ${SUF}` }]);
      const u = await filas<{ usuario: string; hash_contrasena: string; activo: boolean }>(trx, sql`select usuario::text as usuario, hash_contrasena, activo from utoh.usuarios where empresa_id = ${viejo}`);
      expect(u).toEqual([{ usuario: `vieja.${SUF}`, hash_contrasena: 'hash-viejo', activo: false }]);
      const p = await filas<{ hash_contrasena: string; usuario: string }>(trx, sql`select p.hash_contrasena, p.usuario::text as usuario from utoh.propuestas_registro p where p.empresa_id = ${viejo}`);
      expect(p).toEqual([{ hash_contrasena: 'hash-argon', usuario: `otro.${SUF}` }]);
      const r = await filas<{ r: boolean }>(trx, sql`select utoh.registro_reutiliza(${viejo}::uuid) as r`);
      expect(r).toEqual([{ r: true }]);
    });
  });

  it('también reutiliza por correo', async () => {
    await enTx(async (trx) => {
      const viejo = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Por Correo ${SUF}`}, '08012099333333', ${`correo.${SUF}@ejemplo.hn`}, 'sin_registro') returning id`))[0]?.id as string;
      const id = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar('0801-2099-999999', ${`CORREO.${SUF}@ejemplo.hn`}) as id`))[0]?.id;
      expect(id).toBe(viejo);
    });
  });

  it('no repite un apartado que ya está aprobado; con una solicitud pendiente rechaza el registro (0009)', async () => {
    await enTx(async (trx) => {
      const correo = `ocupado.${SUF}@ejemplo.hn`;
      const id = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Ocupado ${SUF}`}, '08012099444444', ${correo}, 'sin_registro') returning id`))[0]?.id as string;
      const sol = (await filas<{ id: string }>(trx, sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
        values (${folioReg()}, ${id}, '1') returning id`))[0]?.id as string;
      const datos = { id, nombre: `Ocupado ${SUF}`, rtn: '0801-2099-444444', correo, usuario: `ocupado.${SUF}`, apartados: ['1', '2'] };
      // Pendiente: ya hay un registro en curso para la empresa.
      await falla(trx, 'P0001', sql`select * from utoh.registrar_empresa(${id}::uuid, ${datos.nombre}, ${datos.rtn}, ${correo},
        'r', 't', 'd', ${datos.usuario}, 'h', '{1,2}'::text[], null, null)`, undefined, 'Ya hay una solicitud de registro en curso para esta empresa.');
      await sql`update utoh.solicitudes_registro set estado = 'aprobada' where id = ${sol}`.execute(trx);
      const res = await registrar(trx, datos);
      expect(res.map((r) => r.apartado)).toEqual(['2']);
    });
  });

  it('con una empresa en baja con ese RTN o correo lanza el mensaje exacto', async () => {
    await enTx(async (trx) => {
      await sql`insert into utoh.empresas (nombre, rtn, correo, estado, activo, baja_motivo, baja_en)
        values (${`De Baja ${SUF}`}, '08012099555555', ${`baja.${SUF}@ejemplo.hn`}, 'baja', false, 'cierre', now())`.execute(trx);
      const mensaje = 'Tu empresa está dada de baja. Comunícate con la UTOH.';
      await falla(trx, 'P0001', sql`select utoh.registro_preparar('0801 2099 555555', 'distinto@ejemplo.hn')`, undefined, mensaje);
      await falla(trx, 'P0001', sql`select utoh.registro_preparar('0801-2099-000001', ${`BAJA.${SUF}@ejemplo.hn`})`, undefined, mensaje);
    });
  });

  it('un nombre repetido viola el índice único', async () => {
    await enTx(async (trx) => {
      const a = `repetido.${SUF}@ejemplo.hn`;
      const idA = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar('0801-2099-666666', ${a}) as id`))[0]?.id as string;
      await registrar(trx, { id: idA, nombre: `Repetida ${SUF}`, rtn: '0801-2099-666666', correo: a, usuario: `repetida.${SUF}`, apartados: ['1'] });
      const b = `repetido2.${SUF}@ejemplo.hn`;
      const idB = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar('0801-2099-777777', ${b}) as id`))[0]?.id as string;
      await falla(trx, '23505', sql`select * from utoh.registrar_empresa(${idB}::uuid, ${`  repetida ${SUF}`}, '0801-2099-777777', ${b},
        'r', 't', 'd', ${`repetida2.${SUF}`}, 'h', '{1}'::text[], null, null)`, 'empresas_nombre_unico');
    });
  });

  it('utoh_app ejecuta las funciones sin contexto y utoh_lectura no', async () => {
    const correo = `app.${SUF}@ejemplo.hn`;
    try {
      await dbComo('app').transaction().execute(async (trx) => {
        const id = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar('0801-2099-888888', ${correo}) as id`))[0]?.id as string;
        const res = await registrar(trx, { id, nombre: `Desde App ${SUF}`, rtn: '0801-2099-888888', correo, usuario: `desde.app.${SUF}`, apartados: ['2'] });
        expect(res).toHaveLength(1);
        throw REVERTIR;
      });
    } catch (e) {
      if (e !== REVERTIR) throw e;
    }
    const lectura = dbComo('lectura');
    await expect(sql`select utoh.registro_preparar('0801-2099-888888', 'x@ejemplo.hn')`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select utoh.vencer_solicitudes()`.execute(lectura)).rejects.toMatchObject({ code: '42501' });
  });
});

describe('vencer_solicitudes', () => {
  // La función vence las de toda la base: otro archivo pudo dejar alguna con el plazo cumplido (el orden de
  // los archivos cambia entre corridas) y aquí se cuentan.
  beforeAll(async () => {
    await sql`select utoh.vencer_solicitudes()`.execute(dbComo('app'));
  });

  // Envejece las solicitudes: la base fija las fechas, así que se apagan los disparadores un momento.
  async function envejecer(trx: Transaction<BD>, ids: string[]): Promise<void> {
    await sql`alter table utoh.solicitudes_registro disable trigger user`.execute(trx);
    await sql`update utoh.solicitudes_registro set creada_en = now() - interval '6 days', vence_en = now() - interval '1 day'
      where id = any(${ids}::uuid[])`.execute(trx);
    await sql`alter table utoh.solicitudes_registro enable trigger user`.execute(trx);
  }

  async function sinRegistro(trx: Transaction<BD>, nombre: string, apartados: string[]): Promise<{ id: string; ids: string[]; folios: string[] }> {
    const correo = `${nombre.toLowerCase().replace(/\s+/g, '.')}.${SUF}@ejemplo.hn`;
    const id = (await filas<{ id: string }>(trx, sql`select utoh.registro_preparar(${rtn()}, ${correo}) as id`))[0]?.id as string;
    const res = await registrar(trx, { id, nombre: `${nombre} ${SUF}`, rtn: rtn(), correo, usuario: `${nombre.toLowerCase().replace(/\s+/g, '.')}.${SUF}`, apartados });
    const s = await filas<{ id: string; folio: string }>(trx, sql`select id, folio from utoh.solicitudes_registro where empresa_id = ${id} order by apartado`);
    expect(res).toHaveLength(apartados.length);
    return { id, ids: s.map((x) => x.id), folios: s.map((x) => x.folio) };
  }

  it('vence solo las de plazo cumplido, con una bitácora por cada una', async () => {
    await enTx(async (trx) => {
      const a = await sinRegistro(trx, 'Vence Uno', ['1', '2']);
      const b = await sinRegistro(trx, 'Sigue Pendiente', ['1']);
      await envejecer(trx, [a.ids[0] as string]);

      const n = (await filas<{ n: number }>(trx, sql`select utoh.vencer_solicitudes() as n`))[0]?.n;
      expect(n).toBe(1);
      const est = await filas<{ id: string; estado: string; ok: boolean | null }>(trx, sql`select id, estado,
        abs(extract(epoch from (resuelta_en - now()))) < 1 as ok from utoh.solicitudes_registro where id = any(${[...a.ids, ...b.ids]}::uuid[]) order by folio`);
      const porId = new Map(est.map((x) => [x.id, x]));
      expect(porId.get(a.ids[0] as string)).toMatchObject({ estado: 'vencida', ok: true });
      expect(porId.get(a.ids[1] as string)?.estado).toBe('pendiente');
      expect(porId.get(b.ids[0] as string)?.estado).toBe('pendiente');

      const bit = await filas<{ tipo: string; usuario_etiqueta: string; empresa_id: string }>(trx,
        sql`select tipo, usuario_etiqueta, empresa_id from utoh.bitacora where tipo = 'vencimiento' and detalle ->> 'folio' = ${a.folios[0]}`);
      expect(bit).toEqual([{ tipo: 'vencimiento', usuario_etiqueta: 'Sistema', empresa_id: a.id }]);
      // Todavía tiene una pendiente: su empresa sigue pendiente.
      expect((await filas<{ estado: string }>(trx, sql`select estado from utoh.empresas where id = ${a.id}`))[0]?.estado).toBe('pendiente');
      // Una segunda llamada ya no encuentra nada.
      expect((await filas<{ n: number }>(trx, sql`select utoh.vencer_solicitudes() as n`))[0]?.n).toBe(0);
    });
  });

  it('la empresa sin aprobadas ni pendientes queda sin_registro y su usuario inactivo', async () => {
    await enTx(async (trx) => {
      const a = await sinRegistro(trx, 'Todo Vence', ['1', '2']);
      await envejecer(trx, a.ids);
      expect((await filas<{ n: number }>(trx, sql`select utoh.vencer_solicitudes() as n`))[0]?.n).toBe(2);
      expect((await filas<{ estado: string }>(trx, sql`select estado from utoh.empresas where id = ${a.id}`))[0]?.estado).toBe('sin_registro');
      expect((await filas<{ activo: boolean }>(trx, sql`select activo from utoh.usuarios where empresa_id = ${a.id}`))[0]?.activo).toBe(false);
    });
  });

  it('con un apartado aprobado la empresa queda activa y una en baja no se toca', async () => {
    await enTx(async (trx) => {
      const a = await sinRegistro(trx, 'Con Aprobada', ['1', '2']);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada' where id = ${a.ids[0]}`.execute(trx);
      await envejecer(trx, [a.ids[1] as string]);
      const b = await sinRegistro(trx, 'Ya De Baja', ['1']);
      await sql`update utoh.empresas set estado = 'baja', activo = false, baja_motivo = 'cierre', baja_en = now() where id = ${b.id}`.execute(trx);
      await envejecer(trx, b.ids);

      expect((await filas<{ n: number }>(trx, sql`select utoh.vencer_solicitudes() as n`))[0]?.n).toBe(2);
      expect((await filas<{ estado: string }>(trx, sql`select estado from utoh.empresas where id = ${a.id}`))[0]?.estado).toBe('activa');
      expect((await filas<{ estado: string }>(trx, sql`select estado from utoh.empresas where id = ${b.id}`))[0]?.estado).toBe('baja');
    });
  });

  it('dos llamadas simultáneas no duplican la bitácora', async () => {
    const dueno = dbComo('dueno');
    // Los folios que da la base van muy arriba para no chocar con los fijos de otros archivos.
    await sql`insert into utoh.consecutivos (clave, ultimo) values (${`SOL-REG-${new Date().getUTCFullYear()}`}, 900000)
      on conflict (clave) do update set ultimo = greatest(utoh.consecutivos.ultimo, 900000)`.execute(dueno);
    const ids: string[] = [];
    const folios: string[] = [];
    const empresas: string[] = [];
    await conContexto(dueno, SISTEMA, async (trx) => {
      for (const nombre of ['Carrera Uno', 'Carrera Dos', 'Carrera Tres']) {
        const r = await sinRegistro(trx, nombre, ['1']);
        empresas.push(r.id);
        ids.push(...r.ids);
        folios.push(...r.folios);
      }
    });
    await dbComo('super').transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update utoh.solicitudes_registro set creada_en = now() - interval '6 days', vence_en = now() - interval '1 day'
        where id = any(${ids}::uuid[])`.execute(trx);
    });

    const x = dbComo('app');
    const y = dbComo('app');
    let segunda: Promise<number> | undefined;
    const primera = await x.transaction().execute(async (trx) => {
      const n = Number((await sql<{ n: number }>`select utoh.vencer_solicitudes() as n`.execute(trx)).rows[0]?.n);
      // La primera sigue abierta con sus filas bloqueadas: la segunda espera y, al confirmarse la primera, las reevalúa.
      segunda = sql<{ n: number }>`select utoh.vencer_solicitudes() as n`.execute(y).then((r) => Number(r.rows[0]?.n));
      await new Promise((resolver) => setTimeout(resolver, 500));
      return n;
    });
    const total = primera + (await (segunda as Promise<number>));
    expect(primera).toBe(3);
    expect(total).toBe(3);

    const { rows } = await sql<{ folio: string; n: string }>`select detalle ->> 'folio' as folio, count(*)::text as n from utoh.bitacora
      where tipo = 'vencimiento' and detalle ->> 'folio' = any(${folios}::text[]) group by 1`.execute(dbComo('dueno'));
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.n).toBe('1');
    const { rows: est } = await sql<{ estado: string }>`select distinct estado from utoh.empresas where id = any(${empresas}::uuid[])`.execute(dbComo('dueno'));
    expect(est).toEqual([{ estado: 'sin_registro' }]);
  });

  it('vencer una solicitud mientras el jefe resuelve otra no deja a la empresa pendiente sin solicitudes', async () => {
    const dueno = dbComo('dueno');
    const { id, ids } = await conContexto(dueno, SISTEMA, async (trx) => {
      const r = await sinRegistro(trx, `Carrera Vence ${SUF}`, ['1', '2']);
      await sql`update utoh.empresas set estado = 'pendiente' where id = ${r.id}::uuid`.execute(trx);
      return r;
    });
    await dbComo('super').transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update utoh.solicitudes_registro set creada_en = now() - interval '6 days', vence_en = now() - interval '1 day' where id = ${ids[1]}::uuid`.execute(trx);
    });
    let vence: Promise<unknown> | undefined;
    await conContexto(dueno, SISTEMA, async (trx) => {
      await sql`update utoh.solicitudes_registro set estado = 'rechazada' where id = ${ids[0]}::uuid`.execute(trx);
      await recalcularEmpresa(trx, id);
      vence = sql`select utoh.vencer_solicitudes()`.execute(dbComo('app'));
      await new Promise((resolver) => setTimeout(resolver, 500));
    });
    await vence;
    const { rows } = await sql<{ estado: string }>`select estado from utoh.empresas where id = ${id}::uuid`.execute(dueno);
    expect(rows).toEqual([{ estado: 'sin_registro' }]);
  });
});

describe('totp_restablecer', () => {
  let jefe = ''; let ing = ''; let admin = ''; let empUsr = ''; let ing2 = '';

  beforeAll(async () => {
    await conContexto(dbComo('dueno'), SISTEMA, async (trx) => {
      const emp = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, estado) values (${`Totp ${SUF}`}, ${rtn()}, 'activa') returning id`))[0]?.id as string;
      const usr = async (nombre: string, rol: string, empresaId: string | null = null): Promise<string> => {
        const u = (await filas<{ id: string }>(trx, sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa)
          values (${`${nombre}_${SUF}`}, 'h', ${rol}, ${empresaId}, ${rol !== 'empresa'}) returning id`))[0]?.id as string;
        await sql`insert into utoh.mfa_totp (usuario_id, secreto_cifrado) values (${u}, 'secreto')`.execute(trx);
        return u;
      };
      jefe = await usr('tr_jefe', 'jefe');
      ing = await usr('tr_ing', 'ing');
      ing2 = await usr('tr_ing2', 'ing');
      admin = await usr('tr_admin', 'admin2');
      empUsr = await usr('tr_emp', 'empresa', emp);
    });
  });

  const tiene = async (trx: Transaction<BD>, id: string): Promise<boolean> =>
    (await filas(trx, sql<Fila>`select * from utoh.totp_obtener(${id}::uuid)`)).length === 1;

  it('el ing sobre un jefe da 42501 y sobre un admin o una empresa funciona', async () => {
    await comoCtx({ rol: 'ing', usuarioId: ing, empresaId: null, apartado: null }, async (trx) => {
      await falla(trx, '42501', sql`select utoh.totp_restablecer(${jefe}::uuid)`);
      await falla(trx, '42501', sql`select utoh.totp_restablecer(${ing2}::uuid)`);
      expect(await tiene(trx, jefe)).toBe(true);
      await sql`select utoh.totp_restablecer(${admin}::uuid)`.execute(trx);
      expect(await tiene(trx, admin)).toBe(false);
      await sql`select utoh.totp_restablecer(${empUsr}::uuid)`.execute(trx);
      expect(await tiene(trx, empUsr)).toBe(false);
    });
  });

  it('el jefe restablece al ing pero no a otro jefe ajeno; el sistema a cualquiera', async () => {
    await comoCtx({ rol: 'jefe', usuarioId: jefe, empresaId: null, apartado: null }, async (trx) => {
      await sql`select utoh.totp_restablecer(${ing}::uuid)`.execute(trx);
      expect(await tiene(trx, ing)).toBe(false);
    });
    await comoCtx(SISTEMA, async (trx) => {
      await sql`select utoh.totp_restablecer(${jefe}::uuid)`.execute(trx);
      expect(await tiene(trx, jefe)).toBe(false);
    });
  });

  it('una empresa, un admin ajeno o sin contexto da 42501; un usuario inexistente también', async () => {
    await comoCtx({ rol: 'empresa', usuarioId: empUsr, empresaId: null, apartado: null }, async (trx) => {
      await falla(trx, '42501', sql`select utoh.totp_restablecer(${admin}::uuid)`);
    });
    await comoCtx({ rol: 'admin2', usuarioId: admin, empresaId: null, apartado: '2' }, async (trx) => {
      await falla(trx, '42501', sql`select utoh.totp_restablecer(${ing}::uuid)`);
    });
    await comoCtx({ rol: 'ing', usuarioId: ing, empresaId: null, apartado: null }, async (trx) => {
      await falla(trx, '42501', sql`select utoh.totp_restablecer('00000000-0000-0000-0000-000000000000'::uuid)`);
    });
    await dbComo('app').transaction().execute(async (trx) => {
      await falla(trx, '42501', sql`select utoh.totp_restablecer(${admin}::uuid)`);
      throw REVERTIR;
    }).catch((e: unknown) => { if (e !== REVERTIR) throw e; });
    await expect(sql`select utoh.totp_restablecer(${admin}::uuid)`.execute(dbComo('lectura'))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('permisos de las funciones nuevas', () => {
  it('ninguna función security definer se puede ejecutar por PUBLIC', async () => {
    // Una ACL nula equivale a la de omisión, que da EXECUTE a PUBLIC (grantee 0).
    const { rows } = await sql<{ f: string }>`select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'utoh' and p.prosecdef
        and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))`
      .execute(dbComo('dueno'));
    expect(rows).toEqual([]);
  });

  it('las cuatro funciones existen como security definer y solo utoh_app las ejecuta', async () => {
    const { rows } = await sql<{ f: string; app: boolean; lectura: boolean }>`select p.proname as f,
        has_function_privilege('utoh_app', p.oid, 'execute') as app,
        has_function_privilege('utoh_lectura', p.oid, 'execute') as lectura
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'utoh' and p.prosecdef
        and p.proname in ('registro_preparar', 'registrar_empresa', 'vencer_solicitudes', 'totp_restablecer')
      order by 1`.execute(dbComo('dueno'));
    expect(rows).toEqual([
      { f: 'registrar_empresa', app: true, lectura: false },
      { f: 'registro_preparar', app: true, lectura: false },
      { f: 'totp_restablecer', app: true, lectura: false },
      { f: 'vencer_solicitudes', app: true, lectura: false },
    ]);
  });
});

describe('endurecimiento de registrar_empresa y vencer_solicitudes', () => {
  const llamar = (trx: Transaction<BD>, id: string, nombre: string, r: string, correo: string, apartados: string): ReturnType<typeof filas> =>
    filas(trx, sql<Fila>`select * from utoh.registrar_empresa(${id}::uuid, ${nombre}, ${r}, ${correo}, 'r', 't', 'd', ${`u.${siguiente()}.${SUF}`}, 'h', ${apartados}::text[], null, null)`);

  it('un id ajeno no sobrescribe a otra empresa sin_registro', async () => {
    await enTx(async (trx) => {
      const ajena = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Ajena ${SUF}`}, '08012099121212', ${`ajena.${SUF}@ejemplo.hn`}, 'sin_registro') returning id`))[0]?.id as string;
      await sql`insert into utoh.usuarios (usuario, correo, hash_contrasena, rol, empresa_id, activo, requiere_mfa)
        values (${`ajena.${SUF}`}, ${`ajena.${SUF}@ejemplo.hn`}, 'hash-ajeno', 'empresa', ${ajena}, false, false)`.execute(trx);
      await falla(trx, '22023', sql`select * from utoh.registrar_empresa(${ajena}::uuid, ${`Intruso ${SUF}`}, '0801-2099-343434', ${`intruso.${SUF}@ejemplo.hn`},
        'r', 't', 'd', ${`intruso.${SUF}`}, 'hash-intruso', '{1}'::text[], null, null)`);
      const e = await filas<{ nombre: string; estado: string }>(trx, sql`select nombre, estado from utoh.empresas where id = ${ajena}`);
      expect(e).toEqual([{ nombre: `Ajena ${SUF}`, estado: 'sin_registro' }]);
      const u = await filas<{ hash_contrasena: string; correo: string }>(trx, sql`select hash_contrasena, correo::text as correo from utoh.usuarios where empresa_id = ${ajena}`);
      expect(u).toEqual([{ hash_contrasena: 'hash-ajeno', correo: `ajena.${SUF}@ejemplo.hn` }]);
    });
  });

  it('un uuid nuevo con RTN de una sin_registro existente se rechaza; con datos nuevos se permite', async () => {
    await enTx(async (trx) => {
      await sql`insert into utoh.empresas (nombre, rtn, correo, estado) values (${`Dup ${SUF}`}, '08012099131313', ${`dup.${SUF}@ejemplo.hn`}, 'sin_registro')`.execute(trx);
      await falla(trx, '22023', sql`select * from utoh.registrar_empresa(gen_random_uuid(), ${`Dup Otra ${SUF}`}, '0801-2099-131313', ${`otra.${SUF}@ejemplo.hn`},
        'r', 't', 'd', ${`dup.otra.${SUF}`}, 'h', '{1}'::text[], null, null)`);
      const res = await llamar(trx, (await filas<{ id: string }>(trx, sql`select gen_random_uuid() as id`))[0]?.id as string, `Libre ${SUF}`, '0801-2099-141414', `libre.${SUF}@ejemplo.hn`, '{2}');
      expect(res).toHaveLength(1);
    });
  });

  it('con una empresa en baja por RTN, registrar_empresa directo da el mensaje exacto', async () => {
    await enTx(async (trx) => {
      await sql`insert into utoh.empresas (nombre, rtn, correo, estado, activo, baja_motivo, baja_en)
        values (${`Baja Directa ${SUF}`}, '08012099151515', ${`bd.${SUF}@ejemplo.hn`}, 'baja', false, 'cierre', now())`.execute(trx);
      await falla(trx, 'P0001', sql`select * from utoh.registrar_empresa(gen_random_uuid(), ${`Nueva ${SUF}`}, '0801 2099 151515', 'x@ejemplo.hn',
        'r', 't', 'd', ${`bd.u.${SUF}`}, 'h', '{1}'::text[], null, null)`, undefined, 'Tu empresa está dada de baja. Comunícate con la UTOH.');
    });
  });

  it('sin apartados utilizables se revierte todo', async () => {
    await enTx(async (trx) => {
      const ocupada = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Ocupada ${SUF}`}, '08012099161616', ${`oc.${SUF}@ejemplo.hn`}, 'sin_registro') returning id`))[0]?.id as string;
      // Aprobada (no pendiente: una pendiente ya rechazaría el registro antes de mirar los apartados).
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${ocupada}, '1')`.execute(trx);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada' where empresa_id = ${ocupada}`.execute(trx);
      for (const ap of ['{}', '{9}']) {
        await falla(trx, '22023', sql`select * from utoh.registrar_empresa(gen_random_uuid(), ${`Vacia ${SUF}`}, '0801-2099-171717', ${`v.${SUF}@ejemplo.hn`},
          'r', 't', 'd', ${`vacia.${SUF}`}, 'h', ${ap}::text[], null, null)`, undefined, 'Elige al menos un apartado');
        expect(await filas(trx, sql<Fila>`select 1 from utoh.empresas where nombre = ${`Vacia ${SUF}`}`)).toHaveLength(0);
        expect(await filas(trx, sql<Fila>`select 1 from utoh.usuarios where usuario = ${`vacia.${SUF}`}`)).toHaveLength(0);
      }
      await falla(trx, '22023', sql`select * from utoh.registrar_empresa(${ocupada}::uuid, ${`Ocupada ${SUF}`}, '0801-2099-161616', ${`oc.${SUF}@ejemplo.hn`},
        'r', 't', 'd', ${`oc.u.${SUF}`}, 'nuevo-hash', '{1}'::text[], null, null)`, undefined, 'Elige al menos un apartado');
      expect((await filas<{ estado: string }>(trx, sql`select estado from utoh.empresas where id = ${ocupada}`))[0]?.estado).toBe('sin_registro');
      expect(await filas(trx, sql<Fila>`select 1 from utoh.usuarios where empresa_id = ${ocupada}`)).toHaveLength(0);
    });
  });

  it('utoh_app sin contexto: vencer con usuario activo y reuso con usuario activo funcionan', async () => {
    // Empresa pendiente con usuario activo y una única solicitud vencida.
    let empId = ''; let solId = ''; let reusoId = '';
    await conContexto(dbComo('dueno'), SISTEMA, async (trx) => {
      empId = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Activa Vence ${SUF}`}, ${rtn()}, ${`av.${SUF}@ejemplo.hn`}, 'pendiente') returning id`))[0]?.id as string;
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa)
        values (${`av.${SUF}`}, 'h', 'empresa', ${empId}, true, false)`.execute(trx);
      solId = (await filas<{ id: string }>(trx, sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
        values (${folioAlto()}, ${empId}, '1') returning id`))[0]?.id as string;
      reusoId = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, correo, estado)
        values (${`Reuso Activo ${SUF}`}, '08012099181818', ${`ra.${SUF}@ejemplo.hn`}, 'sin_registro') returning id`))[0]?.id as string;
      await sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa)
        values (${`ra.${SUF}`}, 'h-viejo', 'empresa', ${reusoId}, true, false)`.execute(trx);
    });
    await dbComo('super').transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update utoh.solicitudes_registro set creada_en = now() - interval '6 days', vence_en = now() - interval '1 day' where id = ${solId}`.execute(trx);
    });

    // Reuso (en una transacción que se revierte), sin contexto.
    await dbComo('app').transaction().execute(async (trx) => {
      const res = await filas<{ folio: string }>(trx, sql`select * from utoh.registrar_empresa(${reusoId}::uuid, ${`Reuso Activo ${SUF}`}, '0801-2099-181818', ${`ra.${SUF}@ejemplo.hn`},
        'r', 't', 'd', 'ignorado', 'h-nuevo', '{1}'::text[], null, null)`);
      expect(res).toHaveLength(1);
      throw REVERTIR;
    }).catch((e: unknown) => { if (e !== REVERTIR) throw e; });

    const n = Number((await sql<{ n: number }>`select utoh.vencer_solicitudes() as n`.execute(dbComo('app'))).rows[0]?.n);
    expect(n).toBeGreaterThanOrEqual(1);
    const { rows } = await sql<{ estado: string; activo: boolean }>`select e.estado, u.activo from utoh.empresas e join utoh.usuarios u on u.empresa_id = e.id where e.id = ${empId}`.execute(dbComo('dueno'));
    expect(rows).toEqual([{ estado: 'sin_registro', activo: false }]);
  });

  it('utoh_app no puede cambiar usuarios.activo por su cuenta ni hacerse utoh_dueno', async () => {
    let emp = ''; let usr = '';
    await conContexto(dbComo('dueno'), SISTEMA, async (trx) => {
      emp = (await filas<{ id: string }>(trx, sql`insert into utoh.empresas (nombre, rtn, estado) values (${`Directo ${SUF}`}, ${rtn()}, 'activa') returning id`))[0]?.id as string;
      usr = (await filas<{ id: string }>(trx, sql`insert into utoh.usuarios (usuario, hash_contrasena, rol, empresa_id, requiere_mfa)
        values (${`directo.${SUF}`}, 'h', 'empresa', ${emp}, false) returning id`))[0]?.id as string;
    });
    await comoCtx({ rol: 'empresa', usuarioId: usr, empresaId: emp, apartado: null }, async (trx) => {
      await falla(trx, '42501', sql`update utoh.usuarios set activo = false where id = ${usr}`);
    });
    expect((await sql<{ m: boolean }>`select pg_has_role('utoh_app', 'utoh_dueno', 'member') as m`.execute(dbComo('dueno'))).rows[0]?.m).toBe(false);
    await dbComo('app').transaction().execute(async (trx) => {
      await falla(trx, '42501', sql`set local role utoh_dueno`);
      throw REVERTIR;
    }).catch((e: unknown) => { if (e !== REVERTIR) throw e; });
  });
});
