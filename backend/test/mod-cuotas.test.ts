import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbComo } from './ayuda.js';
import { COOKIE, montarEntorno, NO_PERMISO, ORIGEN, type Empresa, type Entorno } from './ayuda-importaciones.js';

const AF = 2090;
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

type Cuerpo = Record<string, unknown>;
interface Cuota {
  id: string;
  empresaId: string;
  empresaNombre: string;
  sustanciaId: string;
  sustanciaNombre: string;
  anio: number;
  limiteTm: number;
  limiteTco2: number | null;
  activo: boolean;
  saldo: Record<string, number | null>;
}
interface Asignacion {
  id: string;
  empresaId: string;
  apartado: string;
  sustanciaId: string;
  sustanciaNombre: string;
  activo: boolean;
}

const patch = (url: string, cuerpo: unknown, token: string) =>
  env.app.inject({
    method: 'PATCH',
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, cookie: `${COOKIE}=${token}` },
    payload: cuerpo as object,
    remoteAddress: `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`,
  });

async function personal(rol: 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing'): Promise<string> {
  return env.entrar(await env.crearUsuario(rol));
}

const bitacoraDe = (empresaId: string, tipo: string) =>
  env.consulta<{ accion: string; apartado: string; usuario_id: string }>(
    sql`select accion, apartado, usuario_id from utoh.bitacora where empresa_id = ${empresaId}::uuid and tipo = ${tipo} order by n`,
  );
const cuotasDe = (empresaId: string) => env.consulta<{ id: string }>(sql`select id from utoh.cuotas where empresa_id = ${empresaId}::uuid`);
const asignacionesDe = (empresaId: string) => env.consulta<{ id: string }>(sql`select id from utoh.asignaciones where empresa_id = ${empresaId}::uuid`);

async function emp(): Promise<Empresa> {
  return env.empresaActiva('1');
}

describe('POST /cuotas: mensajes de validateQuotaData', () => {
  let admin1: string;
  let empresa: Empresa;
  let sus: { id: string; nombre: string };
  let ajena: { id: string; nombre: string };
  beforeAll(async () => {
    admin1 = await personal('admin1');
    empresa = await emp();
    sus = await env.sustancia('1');
    ajena = await env.sustancia('2');
  });
  const base = (extra: Cuerpo = {}): Cuerpo => ({ empresaId: empresa.empresaId, sustanciaId: sus.id, anio: AF, limiteTm: 10, ...extra });

  const casos: [string, () => Cuerpo, string][] = [
    ['empresa inexistente', () => base({ empresaId: randomUUID() }), 'Seleccione una empresa registrada.'],
    ['sustancia de otro apartado', () => base({ sustanciaId: ajena.id }), 'Seleccione una sustancia regulada sujeta a cuota.'],
    ['sustancia inexistente', () => base({ sustanciaId: randomUUID() }), 'Seleccione una sustancia regulada sujeta a cuota.'],
    ['cuota con texto', () => base({ limiteTm: 'abc' }), 'Capture una cuota numérica en toneladas.'],
    ['cuota vacía', () => base({ limiteTm: '  ' }), 'Capture una cuota numérica en toneladas.'],
    ['cuota negativa', () => base({ limiteTm: -1 }), 'La cuota no puede ser negativa.'],
    ['cuota por encima del máximo', () => base({ limiteTm: 10_000_001 }), 'La cuota no puede exceder 10,000,000 TM.'],
    ['cuota con tres decimales', () => base({ limiteTm: 1.234 }), 'La cuota admite máximo 2 decimales.'],
    ['cuota en TCO2 negativa', () => base({ limiteTco2: -1 }), 'La cuota en TCO₂eq debe ser un número mayor o igual a cero.'],
    ['cuota en TCO2 con texto', () => base({ limiteTco2: 'x' }), 'La cuota en TCO₂eq debe ser un número mayor o igual a cero.'],
    // La columna es numeric(14,2): por encima del tope la base desbordaría (antes, un 500).
    ['cuota en TCO2 por encima del máximo', () => base({ limiteTco2: 1e13 }), 'La cuota en TCO₂eq no puede exceder 9,999,999,999.99.'],
    ['cuota en TCO2 apenas por encima del máximo', () => base({ limiteTco2: 10_000_000_000 }), 'La cuota en TCO₂eq no puede exceder 9,999,999,999.99.'],
  ];
  it.each(casos)('%s', async (_n, armar, mensaje) => {
    const r = await env.post('/cuotas', armar(), admin1);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: mensaje });
  });

  it('nada de lo rechazado dejó filas', async () => {
    expect(await cuotasDe(empresa.empresaId)).toHaveLength(0);
  });

  it('un campo de más o un año fuera de rango es 400 con el mensaje genérico', async () => {
    const r1 = await env.post('/cuotas', base({ extra: 1 }), admin1);
    expect(r1.statusCode).toBe(400);
    const r2 = await env.post('/cuotas', base({ anio: 1999 }), admin1);
    expect(r2.statusCode).toBe(400);
  });

  it('empresa o sustancia dadas de baja', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    await env.consulta(sql`update utoh.empresas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${e.empresaId}::uuid`);
    const r = await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: s.id, anio: AF, limiteTm: 1 }, admin1);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'La empresa o la sustancia están dadas de baja. Reactívelas primero.' });
    const e2 = await emp();
    const s2 = await env.sustancia('1');
    await env.consulta(sql`update utoh.sustancias set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${s2.id}::uuid`);
    const r2 = await env.post('/cuotas', { empresaId: e2.empresaId, sustanciaId: s2.id, anio: AF, limiteTm: 1 }, admin1);
    expect(r2.statusCode).toBe(409);
    expect(await cuotasDe(e.empresaId)).toHaveLength(0);
    expect(await cuotasDe(e2.empresaId)).toHaveLength(0);
  });
});

describe('POST /cuotas: alta, duplicados y permisos', () => {
  it('crea la cuota con su saldo, agrega el año fiscal y deja la bitácora', async () => {
    const admin1 = await personal('admin1');
    const e = await emp();
    const s = await env.sustancia('1', 10);
    const r = await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: s.id, anio: AF + 1, limiteTm: 12.5 }, admin1);
    expect(r.statusCode, r.body).toBe(201);
    const c = r.json<Cuota>();
    expect(c).toMatchObject({
      empresaId: e.empresaId, empresaNombre: e.nombre, sustanciaId: s.id, sustanciaNombre: s.nombre, anio: AF + 1, limiteTm: 12.5, limiteTco2: null, activo: true,
    });
    expect(c.saldo).toEqual({ usadoTm: 0, pendienteTm: 0, disponibleTm: 12.5, usadoTco2: 0, pendienteTco2: 0, disponibleTco2: 125 });
    const bit = await bitacoraDe(e.empresaId, 'cuota');
    expect(bit).toHaveLength(1);
    expect(bit[0]).toMatchObject({ apartado: '1', accion: `Asignó nueva cuota a ${e.nombre}: 12.5 Ton de ${s.nombre} (AF ${AF + 1})` });
  });

  it('acepta la cuota y el TCO2 como cadenas numéricas', async () => {
    const jefe = await personal('jefe');
    const e = await emp();
    const s = await env.sustancia('1');
    const r = await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: s.id, anio: AF, limiteTm: ' 3.25 ', limiteTco2: '40' }, jefe);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json<Cuota>()).toMatchObject({ limiteTm: 3.25, limiteTco2: 40 });
  });

  it('una cuota repetida da el mensaje del duplicado y no cambia la existente', async () => {
    const admin1 = await personal('admin1');
    const e = await emp();
    const s = await env.sustancia('1');
    const ok = await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: s.id, anio: AF, limiteTm: 5 }, admin1);
    expect(ok.statusCode).toBe(201);
    const r = await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: s.id, anio: AF, limiteTm: 9 }, admin1);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Ya existe una cuota para esa empresa, sustancia y año.' });
    const filas = await env.consulta<{ limite_tm: string }>(sql`select limite_tm from utoh.cuotas where empresa_id = ${e.empresaId}::uuid`);
    expect(filas).toEqual([{ limite_tm: '5.00' }]);
  });

  it('una cuota dada de baja pide reactivarla en lugar de crear otra', async () => {
    const admin1 = await personal('admin1');
    const e = await emp();
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, AF, 5);
    await env.consulta(sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where empresa_id = ${e.empresaId}::uuid`);
    const r = await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: s.id, anio: AF, limiteTm: 9 }, admin1);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Ya existe una cuota dada de baja para esa empresa, sustancia y año. Reactívela en lugar de crear otra.' });
  });

  it('solo jefe y admin1 escriben cuotas; sin sesión 401', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const cuerpo = { empresaId: e.empresaId, sustanciaId: s.id, anio: AF, limiteTm: 1 };
    for (const rol of ['admin2', 'admin3', 'ing'] as const) {
      const r = await env.post('/cuotas', cuerpo, await personal(rol));
      expect(r.statusCode, rol).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    const re = await env.post('/cuotas', cuerpo, await env.entrar(e));
    expect(re.statusCode).toBe(403);
    expect((await env.post('/cuotas', cuerpo)).statusCode).toBe(401);
    expect(await cuotasDe(e.empresaId)).toHaveLength(0);
  });
});

describe('PATCH /cuotas/:id', () => {
  async function conCuota(limite: number, pcg: number | null = null): Promise<{ e: Empresa; s: { id: string; nombre: string }; id: string; admin1: string }> {
    const e = await emp();
    const s = await env.sustancia('1', pcg);
    const id = await env.cuota(e.empresaId, s.id, AF, limite);
    return { e, s, id, admin1: await personal('admin1') };
  }

  it('actualiza el límite, devuelve el saldo y deja la bitácora', async () => {
    const { e, s, id, admin1 } = await conCuota(10);
    const r = await patch(`/cuotas/${id}`, { limiteTm: 20 }, admin1);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json<Cuota>()).toMatchObject({ id, limiteTm: 20, saldo: { disponibleTm: 20, usadoTm: 0 } });
    const bit = await bitacoraDe(e.empresaId, 'cuota');
    expect(bit).toHaveLength(1);
    expect(bit[0]).toMatchObject({ apartado: '1', accion: `Actualizó cuota de ${e.nombre} (${s.nombre}) a 20 Ton en AF ${AF}` });
  });

  it('omitir limiteTco2 conserva el guardado y null explícito lo borra', async () => {
    const e = await emp();
    const s = await env.sustancia('1', 10);
    const id = await env.cuota(e.empresaId, s.id, AF, 100, 500);
    const admin1 = await personal('admin1');
    const tco2 = async (): Promise<string | null> =>
      (await env.consulta<{ t: string | null }>(sql`select limite_tco2 as t from utoh.cuotas where id = ${id}::uuid`))[0]!.t;
    const omitido = await patch(`/cuotas/${id}`, { limiteTm: 120 }, admin1);
    expect(omitido.statusCode, omitido.body).toBe(200);
    expect(await tco2()).toBe('500.00');
    const nulo = await patch(`/cuotas/${id}`, { limiteTm: 120, limiteTco2: null }, admin1);
    expect(nulo.statusCode, nulo.body).toBe(200);
    expect(await tco2()).toBeNull();
  });

  it('bajar la cuota por debajo de lo aprobado más lo pendiente se rechaza y no cambia nada', async () => {
    const { e, s, id, admin1 } = await conCuota(20);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 5, anio: AF, estado: 'aprobada' });
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 3, anio: AF, estado: 'pendiente' });
    const r = await patch(`/cuotas/${id}`, { limiteTm: 7.99 }, admin1);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'La cuota (7.99 TM) no puede ser menor a lo ya importado o solicitado (8.00 TM).' });
    const igual = await patch(`/cuotas/${id}`, { limiteTm: 8 }, admin1);
    expect(igual.statusCode, igual.body).toBe(200);
    expect(igual.json<Cuota>().saldo).toMatchObject({ usadoTm: 5, pendienteTm: 3, disponibleTm: 0 });
    const filas = await env.consulta<{ limite_tm: string }>(sql`select limite_tm from utoh.cuotas where id = ${id}::uuid`);
    expect(filas[0]?.limite_tm).toBe('8.00');
    expect(await bitacoraDe(e.empresaId, 'cuota')).toHaveLength(1);
  });

  it('el TCO2 por debajo de lo comprometido también se rechaza', async () => {
    const { e, s, id, admin1 } = await conCuota(100, 10);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 5, anio: AF, estado: 'aprobada' });
    const r = await patch(`/cuotas/${id}`, { limiteTm: 100, limiteTco2: 30 }, admin1);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'La cuota en TCO₂eq no puede ser menor a lo ya importado o solicitado (50.00 TCO₂eq).' });
  });

  it('si el PCG bajó y el límite automático ya no cubre lo importado, lo explica en lugar de fallar', async () => {
    const { e, s, id, admin1 } = await conCuota(10, 2000);
    const imp = await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 5, anio: AF, estado: 'aprobada' });
    await sql`alter table utoh.importaciones disable trigger user`.execute(dbComo('super'));
    try {
      await env.consulta(sql`update utoh.importaciones set pcg_aplicado = 2000, tco2 = 10000 where id = ${imp}::uuid`);
    } finally {
      await sql`alter table utoh.importaciones enable trigger user`.execute(dbComo('super'));
    }
    await env.consulta(sql`update utoh.sustancias set pcg = 500 where id = ${s.id}::uuid`);
    const r = await patch(`/cuotas/${id}`, { limiteTm: 15 }, admin1);
    expect(r.statusCode, r.body).toBe(409);
    expect(r.json()).toEqual({ error: 'Con el PCG actual (500), 15.00 TM equivalen a 7,500.00 TCO₂eq, menos de lo ya importado o solicitado (10,000.00 TCO₂eq). Suba más la cuota o capture el límite en TCO₂eq.' });
    // Las dos salidas que ofrece el mensaje funcionan.
    expect((await patch(`/cuotas/${id}`, { limiteTm: 15, limiteTco2: 10000 }, admin1)).statusCode).toBe(200);
    expect((await patch(`/cuotas/${id}`, { limiteTm: 20, limiteTco2: null }, admin1)).statusCode).toBe(200);
  });

  it('la bitácora dice cuándo cambia el límite en TCO₂eq', async () => {
    const { e, s, id, admin1 } = await conCuota(10);
    await patch(`/cuotas/${id}`, { limiteTm: 10, limiteTco2: 1500 }, admin1);
    await patch(`/cuotas/${id}`, { limiteTm: 10, limiteTco2: null }, admin1);
    const base = `Actualizó cuota de ${e.nombre} (${s.nombre}) a 10 Ton en AF ${AF}`;
    expect((await bitacoraDe(e.empresaId, 'cuota')).map((b) => b.accion)).toEqual([
      `${base}; límite de TCO₂eq: de automático a 1,500.00 TCO₂eq`, `${base}; límite de TCO₂eq: de 1,500.00 TCO₂eq a automático`,
    ]);
    const otra = await env.sustancia('1');
    await env.post('/cuotas', { empresaId: e.empresaId, sustanciaId: otra.id, anio: AF, limiteTm: 1, limiteTco2: 40 }, admin1);
    expect((await bitacoraDe(e.empresaId, 'cuota')).at(-1)?.accion).toBe(`Asignó nueva cuota a ${e.nombre}: 1 Ton de ${otra.nombre} (AF ${AF}); límite de TCO₂eq: 40.00 TCO₂eq`);
  });

  it('repite los mensajes de validación del límite', async () => {
    const { id, admin1 } = await conCuota(10);
    const r = await patch(`/cuotas/${id}`, { limiteTm: -1 }, admin1);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'La cuota no puede ser negativa.' });
    const r2 = await patch(`/cuotas/${id}`, { limiteTm: 1.234 }, admin1);
    expect(r2.json()).toEqual({ error: 'La cuota admite máximo 2 decimales.' });
    expect((await patch(`/cuotas/${id}`, { limiteTm: 1, otro: 1 }, admin1)).statusCode).toBe(400);
  });

  it('una cuota dada de baja no se edita; una inexistente es 404; los demás roles 403', async () => {
    const { e, id, admin1 } = await conCuota(10);
    expect((await patch(`/cuotas/${randomUUID()}`, { limiteTm: 1 }, admin1)).statusCode).toBe(404);
    expect((await patch(`/cuotas/${randomUUID()}`, { limiteTm: 1 }, admin1)).json()).toEqual({ error: 'No se encontró la cuota.' });
    for (const rol of ['admin2', 'admin3', 'ing'] as const) {
      expect((await patch(`/cuotas/${id}`, { limiteTm: 1 }, await personal(rol))).statusCode, rol).toBe(403);
    }
    expect((await patch(`/cuotas/${id}`, { limiteTm: 1 }, await env.entrar(e))).statusCode).toBe(403);
    await env.consulta(sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${id}::uuid`);
    const r = await patch(`/cuotas/${id}`, { limiteTm: 4 }, admin1);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Ya existe una cuota dada de baja para esa empresa, sustancia y año. Reactívela en lugar de crear otra.' });
  });

  it('una aprobación concurrente espera el bloqueo de la cuota: nunca queda por debajo de lo aprobado', async () => {
    const { e, s, id, admin1 } = await conCuota(10);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 6, anio: AF, estado: 'aprobada' });
    const rs = await Promise.all([patch(`/cuotas/${id}`, { limiteTm: 6 }, admin1), patch(`/cuotas/${id}`, { limiteTm: 5 }, admin1)]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });
});

describe('GET /cuotas', () => {
  it('admin1, jefe e ing ven las cuotas con su saldo; admin2 y admin3 reciben lista vacía', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    const id = await env.cuota(e.empresaId, s.id, AF, 10);
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 2, anio: AF, estado: 'aprobada' });
    await env.sembrar({ empresaId: e.empresaId, sustanciaId: s.id, cantidad: 1, anio: AF, estado: 'pendiente' });
    for (const rol of ['admin1', 'jefe', 'ing'] as const) {
      const r = await env.get(`/cuotas?empresa=${e.empresaId}`, await personal(rol));
      expect(r.statusCode, rol).toBe(200);
      const lista = r.json<Cuota[]>();
      expect(lista).toHaveLength(1);
      expect(lista[0]).toMatchObject({ id, limiteTm: 10, saldo: { usadoTm: 2, pendienteTm: 1, disponibleTm: 7 } });
    }
    for (const rol of ['admin2', 'admin3'] as const) {
      const r = await env.get(`/cuotas?empresa=${e.empresaId}`, await personal(rol));
      expect(r.statusCode, rol).toBe(200);
      expect(r.json()).toEqual([]);
    }
  });

  it('la empresa solo ve las suyas, mande lo que mande en el filtro', async () => {
    const a = await emp();
    const b = await emp();
    const s = await env.sustancia('1');
    const idA = await env.cuota(a.empresaId, s.id, AF, 4);
    await env.cuota(b.empresaId, s.id, AF, 8);
    const r = await env.get(`/cuotas?empresa=${b.empresaId}`, await env.entrar(a));
    expect(r.statusCode).toBe(200);
    expect(r.json<Cuota[]>().map((c) => c.id)).toEqual([idA]);
    expect((await env.get('/cuotas')).statusCode).toBe(401);
  });

  it('filtra por año', async () => {
    const e = await emp();
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, AF, 1);
    const otra = await env.cuota(e.empresaId, s.id, AF + 2, 1);
    const r = await env.get(`/cuotas?empresa=${e.empresaId}&anio=${AF + 2}`, await personal('admin1'));
    expect(r.json<Cuota[]>().map((c) => c.id)).toEqual([otra]);
  });
});

describe('POST /asignaciones: mensajes de validateAssignmentData', () => {
  let admin3: string;
  let jefe: string;
  let empresa: Empresa;
  let eq: { id: string; nombre: string };
  let otraSus: { id: string; nombre: string };
  beforeAll(async () => {
    admin3 = await personal('admin3');
    jefe = await personal('jefe');
    empresa = await emp();
    eq = await env.sustancia('3');
    otraSus = await env.sustancia('2');
  });
  const base = (extra: Cuerpo = {}): Cuerpo => ({ empresaId: empresa.empresaId, apartado: '3', sustanciaId: eq.id, ...extra });

  it('empresa inexistente', async () => {
    const r = await env.post('/asignaciones', base({ empresaId: randomUUID() }), admin3);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Seleccione una empresa registrada.' });
  });

  it('apartado 1: no admite asignaciones (el jefe llega al mensaje)', async () => {
    const r = await env.post('/asignaciones', base({ apartado: '1' }), jefe);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Seleccione un apartado sin cuota o de equipos.' });
  });

  it('equipo que no es del catálogo del apartado 3', async () => {
    const r = await env.post('/asignaciones', base({ sustanciaId: otraSus.id }), admin3);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Seleccione un equipo del catálogo.' });
  });

  it('sustancia que no es del catálogo del apartado 2', async () => {
    const r = await env.post('/asignaciones', base({ apartado: '2', sustanciaId: eq.id }), await personal('admin2'));
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Seleccione una sustancia del catálogo.' });
  });

  it('empresa dada de baja', async () => {
    const e = await emp();
    await env.consulta(sql`update utoh.empresas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${e.empresaId}::uuid`);
    const r = await env.post('/asignaciones', base({ empresaId: e.empresaId }), admin3);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'La empresa está dada de baja.' });
  });

  it('sustancia dada de baja en el catálogo', async () => {
    const s = await env.sustancia('3');
    await env.consulta(sql`update utoh.sustancias set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${s.id}::uuid`);
    const r = await env.post('/asignaciones', base({ sustanciaId: s.id }), admin3);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: `"${s.nombre}" está dada de baja en el catálogo.` });
  });

  it('asignación repetida y asignación dada de baja', async () => {
    const e = await emp();
    const ok = await env.post('/asignaciones', base({ empresaId: e.empresaId }), admin3);
    expect(ok.statusCode, ok.body).toBe(201);
    const r = await env.post('/asignaciones', base({ empresaId: e.empresaId }), admin3);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `"${e.nombre}" ya está asignada a "${eq.nombre}" en "Equipos y aparatos regulados".` });
    await env.consulta(sql`update utoh.asignaciones set activo = false, baja_motivo = 'prueba', baja_en = now() where empresa_id = ${e.empresaId}::uuid`);
    const r2 = await env.post('/asignaciones', base({ empresaId: e.empresaId }), admin3);
    expect(r2.statusCode).toBe(409);
    expect(r2.json()).toEqual({ error: `"${e.nombre}" tiene esa asignación dada de baja. Reactívela en lugar de crear otra.` });
    expect(await asignacionesDe(e.empresaId)).toHaveLength(1);
  });

  it('nada de lo rechazado dejó filas', async () => {
    expect(await asignacionesDe(empresa.empresaId)).toHaveLength(0);
  });
});

describe('/asignaciones: permisos, alta y lectura', () => {
  it('admin3 asigna en el apartado 3 y no en el 2; admin2 al revés; jefe en ambos', async () => {
    const e = await emp();
    const eq = await env.sustancia('3');
    const sinCuota = await env.sustancia('2');
    const admin3 = await personal('admin3');
    const ok = await env.post('/asignaciones', { empresaId: e.empresaId, apartado: '3', sustanciaId: eq.id }, admin3);
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json<Asignacion>()).toMatchObject({ empresaId: e.empresaId, apartado: '3', sustanciaId: eq.id, sustanciaNombre: eq.nombre, activo: true });
    const no = await env.post('/asignaciones', { empresaId: e.empresaId, apartado: '2', sustanciaId: sinCuota.id }, admin3);
    expect(no.statusCode).toBe(403);
    expect(no.json()).toEqual({ error: NO_PERMISO });
    expect(await asignacionesDe(e.empresaId)).toHaveLength(1);
    const admin2 = await personal('admin2');
    expect((await env.post('/asignaciones', { empresaId: e.empresaId, apartado: '2', sustanciaId: sinCuota.id }, admin2)).statusCode).toBe(201);
    const otro = await env.sustancia('2');
    expect((await env.post('/asignaciones', { empresaId: e.empresaId, apartado: '2', sustanciaId: otro.id }, await personal('jefe'))).statusCode).toBe(201);
    const bit = await bitacoraDe(e.empresaId, 'asignacion');
    expect(bit).toHaveLength(3);
    const acciones = bit.map((b) => `${b.apartado}|${b.accion}`);
    expect(acciones).toContain(`3|Asignó a ${e.nombre} en "Equipos y aparatos regulados": ${eq.nombre}`);
    expect(acciones).toContain(`2|Asignó a ${e.nombre} en "Sustancias reguladas sin cuota": ${sinCuota.nombre}`);
  });

  it('ing y empresa no escriben; sin sesión 401; campo de más 400', async () => {
    const e = await emp();
    const eq = await env.sustancia('3');
    const cuerpo = { empresaId: e.empresaId, apartado: '3', sustanciaId: eq.id };
    expect((await env.post('/asignaciones', cuerpo, await personal('ing'))).statusCode).toBe(403);
    expect((await env.post('/asignaciones', cuerpo, await env.entrar(e))).statusCode).toBe(403);
    expect((await env.post('/asignaciones', cuerpo)).statusCode).toBe(401);
    expect((await env.post('/asignaciones', { ...cuerpo, extra: 1 }, await personal('admin3'))).statusCode).toBe(400);
    expect((await env.post('/asignaciones', { ...cuerpo, apartado: '9' }, await personal('admin3'))).statusCode).toBe(400);
    expect(await asignacionesDe(e.empresaId)).toHaveLength(0);
  });

  it('GET: cada admin ve las de su apartado, la empresa las suyas, y el filtro por apartado funciona', async () => {
    const e = await emp();
    const otra = await emp();
    const eq = await env.sustancia('3');
    const sc = await env.sustancia('2');
    await env.consulta(sql`insert into utoh.asignaciones (empresa_id, apartado, sustancia_id) values (${e.empresaId}::uuid, '3', ${eq.id}::uuid), (${e.empresaId}::uuid, '2', ${sc.id}::uuid), (${otra.empresaId}::uuid, '3', ${eq.id}::uuid)`);
    const ver = async (token: string, q = ''): Promise<Asignacion[]> => (await env.get(`/asignaciones?empresa=${e.empresaId}${q}`, token)).json<Asignacion[]>();
    expect((await ver(await personal('admin3'))).map((a) => a.apartado)).toEqual(['3']);
    expect((await ver(await personal('admin2'))).map((a) => a.apartado)).toEqual(['2']);
    expect((await ver(await personal('admin1')))).toEqual([]);
    expect((await ver(await personal('jefe'))).map((a) => a.apartado).sort()).toEqual(['2', '3']);
    expect((await ver(await personal('jefe'), '&apartado=2')).map((a) => a.apartado)).toEqual(['2']);
    const propia = await env.get(`/asignaciones?empresa=${otra.empresaId}`, await env.entrar(e));
    expect(propia.json<Asignacion[]>().map((a) => a.empresaId).sort()).toEqual([e.empresaId, e.empresaId]);
    expect((await env.get('/asignaciones')).statusCode).toBe(401);
  });
});

describe('detalles de las cuotas', () => {
  let jefe: string;
  let e: Empresa;
  beforeAll(async () => {
    jefe = await personal('jefe');
    e = await emp();
  });

  it('un tercer decimal, por pequeño que sea, se rechaza en toneladas y en TCO₂eq', async () => {
    const s = await env.sustancia('1', 10);
    const base = { empresaId: e.empresaId, sustanciaId: s.id, anio: AF };
    const casos: [Cuerpo, string][] = [
      [{ limiteTm: 10.000000005 }, 'La cuota admite máximo 2 decimales.'],
      [{ limiteTm: 10.001 }, 'La cuota admite máximo 2 decimales.'],
      [{ limiteTm: 10, limiteTco2: 100.005 }, 'La cuota en TCO₂eq admite máximo 2 decimales.'],
    ];
    for (const [cuerpo, mensaje] of casos) {
      const r = await env.post('/cuotas', { ...base, ...cuerpo }, jefe);
      expect(r.statusCode, r.body).toBe(400);
      expect(r.json()).toEqual({ error: mensaje });
    }
    const r = await env.post('/cuotas', { ...base, limiteTm: 1234567.89, limiteTco2: '98765432.1' }, jefe);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ limiteTm: 1234567.89, limiteTco2: 98765432.1 });
  });

  it('guardar la misma cuota no deja movimiento en la bitácora', async () => {
    const s = await env.sustancia('1', 10);
    const id = await env.cuota(e.empresaId, s.id, AF, 20.5, 205);
    const antes = await bitacoraDe(e.empresaId, 'cuota');
    for (const cuerpo of [{ limiteTm: 20.5 }, { limiteTm: '20.50', limiteTco2: 205 }]) {
      const r = await patch(`/cuotas/${id}`, cuerpo, jefe);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toMatchObject({ limiteTm: 20.5, limiteTco2: 205 });
    }
    expect(await bitacoraDe(e.empresaId, 'cuota')).toEqual(antes);
  });
});
