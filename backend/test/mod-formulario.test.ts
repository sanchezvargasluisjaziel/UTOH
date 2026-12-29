import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto } from '../src/db/contexto.js';
import { falla } from './ayuda-bd.js';
import { COOKIE, conFormulario, formularioPrueba, hex, montarEntorno, SISTEMA, type Empresa, type Entorno } from './ayuda-importaciones.js';

const AF = 2077;
let env: Entorno;
let tokens: { jefe: string; ing: string; admin1: string };

beforeAll(async () => {
  env = await montarEntorno();
  tokens = {
    jefe: await env.entrar(await env.crearUsuario('jefe')),
    ing: await env.entrar(await env.crearUsuario('ing')),
    admin1: await env.entrar(await env.crearUsuario('admin1')),
  };
});

afterAll(async () => {
  await env.cerrar();
});

type Obj = Record<string, unknown>;
interface Importacion extends Obj {
  id: string;
  folioSolicitud: string;
  cantidad: number;
  formulario: Obj | null;
  adjuntos: unknown[];
}
interface Escenario {
  emp: Empresa;
  sus: { id: string; nombre: string };
  token: string;
}

async function preparar(apartado: string, limite?: number): Promise<Escenario> {
  const emp = await env.empresaActiva(apartado);
  const sus = await env.sustancia(apartado);
  if (limite !== undefined) await env.cuota(emp.empresaId, sus.id, AF, limite);
  return { emp, sus, token: await env.entrar(emp) };
}
const cuerpo = (e: Escenario, apartado: string, cantidad: number, extra: Obj = {}): Obj =>
  conFormulario({
    apartado, sustanciaId: e.sus.id, cantidad, fechaOrden: `${AF}-06-15`,
    ...(apartado === '3' ? { descripcion: 'Split', estadoEquipo: 'nuevo', tipoArticulo: 'equipo', marca: 'Carrier', origen: 'México', gasTexto: 'Sin gas' } : {}),
    ...extra,
  });
async function solicitar(e: Escenario, c: Obj): Promise<Importacion> {
  const r = await env.post('/importaciones', c, e.token);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<Importacion>();
}
const envases = (...filas: [number, number][]): Obj[] => filas.map(([cantidad, pesoKg]) => ({ tipo: 'cilindro', descripcion: null, cantidad, pesoKg }));
const conEnvases = (tm: number, ...filas: [number, number][]): Obj => ({ ...formularioPrueba(tm), envases: envases(...filas) });
const deLista = async (token: string, id: string): Promise<Importacion | undefined> =>
  (await env.get('/importaciones?limite=200', token)).json<Importacion[]>().find((i) => i.id === id);

describe('POST /importaciones con el formulario oficial', () => {
  it('sin formulario responde con el primer dato que falta y no deja filas', async () => {
    const e = await preparar('2');
    for (const formulario of [undefined, null, {}]) {
      const r = await env.post('/importaciones', cuerpo(e, '2', 1, { formulario }), e.token);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'Falta: Nombre de la persona autorizada.' });
    }
    expect(await env.consulta(sql`select 1 from utoh.importaciones where empresa_id = ${e.emp.empresaId}::uuid`)).toHaveLength(0);
  });

  it('la fecha prevista de llegada es obligatoria', async () => {
    const e = await preparar('2');
    for (const fechaLlegada of [undefined, null, '']) {
      const r = await env.post('/importaciones', cuerpo(e, '2', 1, { fechaLlegada }), e.token);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'Falta: Fecha prevista de llegada al país.' });
    }
  });

  it('un campo de más dentro del formulario es 400', async () => {
    const e = await preparar('2');
    const r = await env.post('/importaciones', cuerpo(e, '2', 1, { formulario: { ...formularioPrueba(1), otro: 'x' } }), e.token);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Datos inválidos.' });
  });

  it('los datos incorrectos salen con su etiqueta', async () => {
    const e = await preparar('2');
    const f = { ...formularioPrueba(1), dniAutorizada: '12' };
    expect((await env.post('/importaciones', cuerpo(e, '2', 1, { formulario: f }), e.token)).json()).toEqual({ error: 'DNI de la persona autorizada no es válido.' });
  });

  it('la cantidad debe ser la de los envases', async () => {
    const e = await preparar('2');
    const r = await env.post('/importaciones', cuerpo(e, '2', 0.34, { formulario: conEnvases(1, [25, 13.62]) }), e.token);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'La cantidad no coincide con los envases capturados.' });
  });

  it('en el apartado 3 guarda sustancia y envases en null', async () => {
    const e = await preparar('3');
    const i = await solicitar(e, cuerpo(e, '3', 2, { formulario: formularioPrueba(1, '1') }));
    expect(i.formulario).toMatchObject({ sustancia: null, envases: null, paisProcedencia: 'Panamá' });
  });

  it('una importación anterior al formulario sale con formulario null y sin adjuntos', async () => {
    const e = await preparar('1', 10);
    const id = await env.sembrar({ empresaId: e.emp.empresaId, sustanciaId: e.sus.id, cantidad: 1, anio: AF, estado: 'aprobada' });
    expect(await deLista(e.token, id)).toMatchObject({ formulario: null, adjuntos: [] });
    expect(await deLista(tokens.jefe, id)).toMatchObject({ formulario: null, adjuntos: [] });
  });
});

describe('340.5 kg son 0.3405 TM exactas contra la cuota', () => {
  it('se guarda exacta, deja el saldo exacto y los mensajes muestran los decimales', async () => {
    const e = await preparar('1', 1);
    const i = await solicitar(e, cuerpo(e, '1', 0.3405, { formulario: conEnvases(1, [25, 13.62]) }));
    expect(i.cantidad).toBe(0.3405);
    expect(await env.consulta(sql`select cantidad::text as c from utoh.importaciones where id = ${i.id}::uuid`)).toEqual([{ c: '0.34050' }]);
    const saldo = await env.consulta<Obj>(sql`select pendiente_tm::text as p, disponible_tm::text as d from utoh.saldo_cuota(${e.emp.empresaId}::uuid, ${e.sus.id}::uuid, ${AF})`);
    expect(saldo).toEqual([{ p: '0.34050', d: '0.65950' }]);

    // Con 2 decimales, 0.6595 disponibles se verían como 0.66 y esta solicitud pasaría.
    const r = await env.post('/importaciones', cuerpo(e, '1', 0.66), e.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `La cantidad (0.66 TM) supera la cuota restante (0.6595 TM) de ${e.sus.nombre} para ${e.emp.nombre} en el AF ${AF}.` });
    // Un gramaje de más (10 g) no cabe; lo exacto sí, y agota la cuota.
    expect((await env.post('/importaciones', cuerpo(e, '1', 0.65951), e.token)).statusCode).toBe(409);
    await solicitar(e, cuerpo(e, '1', 0.6595));
    const fin = await env.consulta<Obj>(sql`select disponible_tm::text as d from utoh.saldo_cuota(${e.emp.empresaId}::uuid, ${e.sus.id}::uuid, ${AF})`);
    expect(fin).toEqual([{ d: '0.00000' }]);
  });

  // 0.1135 TM (diez cilindros de 11.35 kg) × 1430 = 162.305: redondear cada una dejaba fuera a la última por 0.01.
  it('tres solicitudes que suman justo la cuota se aceptan y se aprueban todas', async () => {
    const emp = await env.empresaActiva('1');
    const sus = await env.sustancia('1', 1430);
    await env.cuota(emp.empresaId, sus.id, AF, 1);
    const token = await env.entrar(emp);
    const enviar = (tm: number) => env.post('/importaciones', conFormulario({ apartado: '1', sustanciaId: sus.id, cantidad: tm, fechaOrden: `${AF}-06-15` }), token);
    const ids: string[] = [];
    for (const tm of [0.1135, 0.773, 0.1135]) {
      const r = await enviar(tm);
      expect(r.statusCode, r.body).toBe(201);
      ids.push(r.json<Importacion>().id);
    }
    expect((await enviar(0.00001)).statusCode).toBe(409);
    const jefe = await env.crearUsuario('jefe');
    let tokenJefe = await env.entrar(jefe);
    // El código confirma la primera firma; las siguientes caben en la misma ventana de 5 minutos.
    await env.conReloj(async () => {
      for (const [n, id] of [ids[0], ids[2], ids[1]].entries()) {
        const r = await env.post(`/importaciones/${id}/resolver`, { decision: 'aprobada', motivo: 'Cumple', ...(n === 0 ? { codigoTotp: env.codigo(jefe) } : {}) }, tokenJefe);
        expect(r.statusCode, r.body).toBe(200);
        tokenJefe = r.cookies.find((c) => c.name === COOKIE)?.value ?? tokenJefe;
      }
    });
    const saldo = await env.consulta<{ tm: number; co2: number }>(sql`select restante_tm::float8 as tm, restante_tco2::float8 as co2 from utoh.saldo_cuota(${emp.empresaId}::uuid, ${sus.id}::uuid, ${AF})`);
    expect(saldo).toEqual([{ tm: 0, co2: 0 }]);
  });

  it('la cuota no se puede bajar por debajo de lo solicitado, sin redondeos', async () => {
    const e = await preparar('1', 5);
    await solicitar(e, cuerpo(e, '1', 0.3405));
    const cuota = (await env.get(`/cuotas?anio=${AF}`, e.token)).json<{ id: string }[]>()[0]!;
    const r = await env.app.inject({
      method: 'PATCH', url: `/api/v1/cuotas/${cuota.id}`, payload: { limiteTm: 0.34 },
      headers: { origin: 'http://127.0.0.1:8080', cookie: `__Host-utoh_sesion=${tokens.jefe}` },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'La cuota (0.34 TM) no puede ser menor a lo ya importado o solicitado (0.3405 TM).' });
  });

  it('la base aplica la misma precisión aunque la API se equivoque', async () => {
    const e = await preparar('1', 1);
    await solicitar(e, cuerpo(e, '1', 0.99999));
    await expect(env.consulta(sql`insert into utoh.importaciones (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden)
      values (${`SOL-IMP-${AF}-M1-999999`}, ${e.emp.empresaId}::uuid, '1', ${e.sus.id}::uuid, '2903.39.10.00', 0.00002, ${`${AF}-06-15`})`)).rejects.toMatchObject({ code: '23514' });
  });
});

describe('datos de la persona autorizada', () => {
  let e: Escenario;
  let i: Importacion;
  let persona: string;
  let dni: string;
  beforeAll(async () => {
    e = await preparar('1', 100);
    persona = `Persona ${hex(6)}`;
    dni = `0801-${hex(5)}`;
    i = await solicitar(e, cuerpo(e, '1', 1, { formulario: { ...formularioPrueba(1), personaAutorizada: ` ${persona} `, dniAutorizada: dni } }));
  });

  it('la empresa dueña, el jefe y el encargado del apartado los ven; el ing recibe null con el resto del formulario', async () => {
    expect(i.formulario).toMatchObject({ personaAutorizada: persona, dniAutorizada: dni });
    for (const token of [e.token, tokens.jefe, tokens.admin1]) {
      expect((await deLista(token, i.id))!.formulario).toEqual({ ...formularioPrueba(1), personaAutorizada: persona, dniAutorizada: dni });
    }
    for (const token of [tokens.ing]) {
      expect((await deLista(token, i.id))!.formulario).toEqual({ ...formularioPrueba(1), personaAutorizada: null, dniAutorizada: null });
    }
  });

  it('en la base van cifrados con el contexto de su fila y no aparecen en claro', async () => {
    const [f] = await env.consulta<{ fila: string; p: string; d: string }>(sql`select to_jsonb(i)::text as fila, persona_autorizada_cifrado as p, dni_autorizada_cifrado as d
      from utoh.importaciones i where id = ${i.id}::uuid`);
    expect(f!.fila).not.toContain(persona);
    expect(f!.fila).not.toContain(dni);
    expect(env.cifrador.descifrar(f!.p, `importaciones.persona_autorizada.${i.id}`)).toBe(persona);
    expect(env.cifrador.descifrar(f!.d, `importaciones.dni_autorizada.${i.id}`)).toBe(dni);
    expect(() => env.cifrador.descifrar(f!.p, `importaciones.persona_autorizada.${randomUUID()}`)).toThrow();
  });

  it('no salen en la bitácora ni en las exportaciones, que sí llevan las columnas del formulario', async () => {
    const filas = await env.consulta<{ t: string }>(sql`select to_jsonb(b)::text as t from utoh.bitacora b where empresa_id = ${e.emp.empresaId}::uuid`);
    expect(filas.some((f) => f.t.includes(i.folioSolicitud))).toBe(true);
    for (const f of filas) {
      expect(f.t).not.toContain(persona);
      expect(f.t).not.toContain(dni);
    }
    for (const [token, tipo] of [[tokens.jefe, 'respaldo'], [tokens.admin1, 'importaciones-1']] as const) {
      const libro = new ExcelJS.Workbook();
      const res = await env.get(`/exportar/${tipo}`, token);
      await libro.xlsx.load(res.rawPayload as unknown as Parameters<typeof libro.xlsx.load>[0]);
      let vista = false;
      for (const hoja of libro.worksheets) {
        hoja.eachRow((r) => {
          r.eachCell((c) => {
            expect(c.text).not.toContain(persona);
            expect(c.text).not.toContain(dni);
          });
          if (hoja.name === 'Sujetas a cuota' && r.getCell(1).value === i.folioSolicitud) {
            vista = true;
            expect([17, 18, 19, 20].map((n) => r.getCell(n).value)).toEqual(['Proveedor Uno S.A.', 'F-001', 'Marítimo', 'Puerto Cortés']);
          }
        });
      }
      expect(vista).toBe(true);
    }
  });

  it('un dato que no se puede descifrar sale null sin tirar la lista', async () => {
    const x = await preparar('2');
    const id = randomUUID();
    await env.consulta(sql`insert into utoh.importaciones (id, folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden,
        formulario, persona_autorizada_cifrado, dni_autorizada_cifrado)
      select ${id}::uuid, ${`SOL-IMP-${AF}-M2-999998`}, ${x.emp.empresaId}::uuid, '2', ${x.sus.id}::uuid, fraccion, 1, fecha_orden, formulario,
        persona_autorizada_cifrado, dni_autorizada_cifrado from utoh.importaciones where id = ${i.id}::uuid`);
    expect((await deLista(x.token, id))!.formulario).toMatchObject({ personaAutorizada: null, dniAutorizada: null, paisProcedencia: 'Panamá' });
  });

  it('nada del formulario cambia después del alta, ni al resolver', async () => {
    await conContexto(env.dueno, SISTEMA, async (trx) => {
      const m = 'no se pueden modificar';
      for (const set of [
        sql`formulario = jsonb_set(formulario, '{proveedor,factura}', '"F-002"')`,
        sql`formulario = null, persona_autorizada_cifrado = null, dni_autorizada_cifrado = null`,
        sql`persona_autorizada_cifrado = 'v1.a.b.c'`,
        sql`dni_autorizada_cifrado = 'v1.a.b.c'`,
        sql`estado = 'rechazada', formulario = jsonb_set(formulario, '{proveedor,factura}', '"F-002"')`,
      ]) await falla(trx, '23514', sql`update utoh.importaciones set ${set} where id = ${i.id}::uuid`, undefined, m);
    });
  });

  it('la base no acepta el formulario a medias, los datos personales en claro ni un valor sin cifrar', async () => {
    const x = await preparar('2');
    const alta = (f: unknown, p: string | null, d: string | null) => sql`insert into utoh.importaciones
      (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, formulario, persona_autorizada_cifrado, dni_autorizada_cifrado)
      values (${`SOL-IMP-${AF}-M2-999997`}, ${x.emp.empresaId}::uuid, '2', ${x.sus.id}::uuid, '2903.39.10.00', 1, ${`${AF}-06-15`},
        ${f === null ? null : JSON.stringify(f)}::jsonb, ${p}, ${d})`;
    await conContexto(env.dueno, SISTEMA, async (trx) => {
      await falla(trx, '23514', alta({ a: 1 }, null, null), 'importaciones_formulario_completo');
      await falla(trx, '23514', alta(null, 'v1.a.b.c', 'v1.a.b.c'), 'importaciones_formulario_completo');
      await falla(trx, '23514', alta({ personaAutorizada: 'Ana' }, 'v1.a.b.c', 'v1.a.b.c'), 'importaciones_formulario_forma');
      await falla(trx, '23514', alta([1], 'v1.a.b.c', 'v1.a.b.c'), 'importaciones_formulario_forma');
      await falla(trx, '23514', alta({ a: 1 }, 'Ana', 'v1.a.b.c'), 'importaciones_persona_cifrada');
      await falla(trx, '23514', alta({ a: 1 }, 'v1.a.b.c', '0801'), 'importaciones_dni_cifrado');
    });
  });
});
