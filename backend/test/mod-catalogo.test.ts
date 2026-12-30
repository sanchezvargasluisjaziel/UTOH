import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto } from '../src/db/contexto.js';
import { conFormulario, COOKIE, hex, montarEntorno, NO_PERMISO, ORIGEN, type Entorno } from './ayuda-importaciones.js';

let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  // Quita los años que esta prueba creó (nada los referencia) para no dejar basura compartida.
  for (const a of aniosCreados) {
    await env.consulta(sql`delete from utoh.anios_fiscales where anio = ${a} and not exists (select 1 from utoh.cuotas where anio = ${a})`);
  }
  await env.cerrar();
});

type Cuerpo = Record<string, unknown>;
interface Sustancia {
  id: string;
  apartado: string;
  fraccion: string;
  nombre: string;
  pcg: number | null;
  pcgConfirmado: boolean;
  pcgNota: string | null;
  refrigerante: string | null;
  activo: boolean;
}

const patch = (url: string, cuerpo: unknown, token: string) =>
  env.app.inject({
    method: 'PATCH',
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, cookie: `${COOKIE}=${token}` },
    payload: cuerpo as object,
    remoteAddress: `10.${randomInt(0, 250)}.${randomInt(0, 250)}.${randomInt(1, 250)}`,
  });

async function personal(rol: 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing'): Promise<string> {
  return env.entrar(await env.crearUsuario(rol));
}

const nombreNuevo = (): string => `Cat t12 ${hex(6)}`;
const base = (extra: Cuerpo = {}): Cuerpo => ({ nombre: nombreNuevo(), fraccion: '2903.39.10.00', apartado: '1', ...extra });
const bitacoraDe = (sustanciaId: string) =>
  env.consulta<{ accion: string; apartado: string | null; usuario_id: string; tipo: string }>(
    sql`select accion, apartado, usuario_id, tipo from utoh.bitacora where detalle->>'sustancia' = ${sustanciaId} order by n`,
  );
const filaSustancia = async (id: string) =>
  (await env.consulta<{ apartado: string; nombre: string; pcg: string | null }>(sql`select apartado, nombre, pcg from utoh.sustancias where id = ${id}::uuid`))[0];

const aniosCreados = new Set<number>();

/**
 * Un año fiscal al azar dentro de 2062-2089, rango que ningún otro archivo de prueba usa (los demás
 * usan 2000, 2001, 2012, 2020, 2026, 2027, 2030, 2048, 2050 y 2090-2099; este archivo usa 2061 fijo).
 * Se anota para borrarlo al final.
 */
async function anioLibre(): Promise<number> {
  for (;;) {
    const a = randomInt(2062, 2090);
    const usado = await env.consulta(sql`select 1 from utoh.anios_fiscales where anio = ${a}`);
    if (usado.length === 0) {
      aniosCreados.add(a);
      return a;
    }
  }
}

describe('POST /sustancias: mensajes de validateSubstanceData', () => {
  let jefe: string;
  beforeAll(async () => {
    jefe = await personal('jefe');
  });

  const casos: [string, () => Cuerpo, string][] = [
    ['nombre corto', () => base({ nombre: ' a ' }), 'El nombre es obligatorio (mínimo 2 caracteres).'],
    ['nombre largo', () => base({ nombre: 'x'.repeat(151) }), 'El nombre no puede exceder 150 caracteres.'],
    ['clasificación inválida', () => base({ apartado: '4' }), 'Seleccione una clasificación válida.'],
    ['fracción con otro formato', () => base({ fraccion: '2903.39.10' }), 'La fracción arancelaria debe tener el formato 0000.00.00.00.'],
    ['factor cero', () => base({ pcg: 0 }), 'El factor TCO₂eq debe ser un número mayor a cero.'],
    ['factor negativo', () => base({ pcg: -3 }), 'El factor TCO₂eq debe ser un número mayor a cero.'],
    ['factor con texto', () => base({ pcg: 'abc' }), 'El factor TCO₂eq debe ser un número mayor a cero.'],
    ['refrigerante largo', () => base({ refrigerante: 'r'.repeat(101) }), 'El refrigerante no puede exceder 100 caracteres.'],
  ];
  it.each(casos)('%s', async (_n, armar, mensaje) => {
    const r = await env.post('/sustancias', armar(), jefe);
    expect(r.statusCode, r.body).toBe(400);
    expect(r.json()).toEqual({ error: mensaje });
  });

  it('un campo de más es 400 con el mensaje genérico', async () => {
    const r = await env.post('/sustancias', base({ activo: false }), jefe);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Datos inválidos.' });
  });

  it('el nombre repetido en el mismo apartado es 409 (sin distinguir mayúsculas); en otro apartado vale', async () => {
    const existente = await env.sustancia('1');
    const r = await env.post('/sustancias', base({ nombre: `  ${existente.nombre.toUpperCase()} ` }), jefe);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `Ya existe "${existente.nombre.toUpperCase()}" en "Sustancias reguladas sujetas a cuota".` });
    const otro = await env.post('/sustancias', base({ nombre: existente.nombre, apartado: '2' }), jefe);
    expect(otro.statusCode, otro.body).toBe(201);
  });
});

describe('POST /sustancias y GET /sustancias', () => {
  it('el jefe crea una sustancia con factor y deja la bitácora de edición', async () => {
    const jefe = await env.crearUsuario('jefe');
    const token = await env.entrar(jefe);
    const nombre = nombreNuevo();
    const r = await env.post('/sustancias', { nombre: `  ${nombre} `, fraccion: ' 2903.39.10.00 ', apartado: '1', pcg: 1430, refrigerante: ' R-134a ' }, token);
    expect(r.statusCode, r.body).toBe(201);
    const s = r.json<Sustancia>();
    expect(s).toMatchObject({ apartado: '1', fraccion: '2903.39.10.00', nombre, pcg: 1430, refrigerante: 'R-134a', activo: true });
    const bit = await bitacoraDe(s.id);
    expect(bit).toHaveLength(1);
    expect(bit[0]).toMatchObject({ tipo: 'edicion', apartado: '1', usuario_id: jefe.id });
    expect(bit[0]?.accion).toBe(`Agregó sustancia/equipo ${nombre} (2903.39.10.00) en "Sustancias reguladas sujetas a cuota"; PCG 1430`);
  });

  it('en el apartado 3 el factor se ignora', async () => {
    const jefe = await personal('jefe');
    const r = await env.post('/sustancias', base({ apartado: '3', pcg: 5 }), jefe);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json<Sustancia>().pcg).toBeNull();
  });

  it('admin1 crea en el apartado 1 y no en el 2', async () => {
    const admin1 = await personal('admin1');
    const ok = await env.post('/sustancias', base(), admin1);
    expect(ok.statusCode, ok.body).toBe(201);
    const nombre = nombreNuevo();
    const no = await env.post('/sustancias', base({ nombre, apartado: '2' }), admin1);
    expect(no.statusCode).toBe(403);
    expect(no.json()).toEqual({ error: NO_PERMISO });
    expect(await env.consulta(sql`select 1 from utoh.sustancias where nombre = ${nombre}`)).toHaveLength(0);
  });

  it('cualquier sesión completa lee el catálogo con los filtros apartado y activas; sin sesión es 401', async () => {
    const jefe = await personal('jefe');
    const a = await env.sustancia('2');
    const b = await env.sustancia('2');
    await env.consulta(sql`update utoh.sustancias set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${b.id}::uuid`);
    const empresa = await env.entrar(await env.empresaActiva('1'));
    const todas = await env.get('/sustancias?apartado=2', empresa);
    expect(todas.statusCode, todas.body).toBe(200);
    const ids = todas.json<Sustancia[]>().map((s) => s.id);
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);
    expect(todas.json<Sustancia[]>().every((s) => s.apartado === '2')).toBe(true);
    const activas = (await env.get('/sustancias?apartado=2&activas=true', jefe)).json<Sustancia[]>();
    expect(activas.map((s) => s.id)).toContain(a.id);
    expect(activas.map((s) => s.id)).not.toContain(b.id);
    const inactivas = (await env.get('/sustancias?activas=false', jefe)).json<Sustancia[]>();
    expect(inactivas.map((s) => s.id)).toContain(b.id);
    expect(inactivas.every((s) => !s.activo)).toBe(true);
    expect((await env.get('/sustancias')).statusCode).toBe(401);
    expect((await env.get('/sustancias?apartado=9', jefe)).statusCode).toBe(400);
  });

  it('la empresa y el ing no escriben: 403', async () => {
    const empresa = await env.entrar(await env.empresaActiva('1'));
    const ing = await personal('ing');
    const nombre = nombreNuevo();
    for (const token of [empresa, ing]) {
      const r = await env.post('/sustancias', base({ nombre }), token);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    const s = await env.sustancia('1');
    expect((await patch(`/sustancias/${s.id}`, { nombre: nombreNuevo() }, empresa)).statusCode).toBe(403);
    expect(await env.consulta(sql`select 1 from utoh.sustancias where nombre = ${nombre}`)).toHaveLength(0);
  });

  it('aunque se salte la ruta, la base rechaza la escritura de la empresa con utoh_app', async () => {
    const e = await env.empresaActiva('1');
    const s = await env.sustancia('1');
    const ctx = { usuarioId: e.id, rol: 'empresa', empresaId: e.empresaId, apartado: null } as const;
    await expect(
      conContexto(env.dbApp, ctx, async (trx) => {
        await sql`insert into utoh.sustancias (apartado, nombre, fraccion) values ('1', ${nombreNuevo()}, '2903.39.10.00')`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      conContexto(env.dbApp, ctx, async (trx) => {
        await sql`update utoh.sustancias set nombre = ${nombreNuevo()} where id = ${s.id}::uuid`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('PATCH /sustancias/:id', () => {
  it('admin1 edita una del apartado 1 y deja la bitácora; no una del 2', async () => {
    const admin1 = await env.crearUsuario('admin1');
    const token = await env.entrar(admin1);
    const propia = await env.sustancia('1');
    const nombre = nombreNuevo();
    const r = await patch(`/sustancias/${propia.id}`, { nombre, pcg: 2.5, refrigerante: 'R-32' }, token);
    expect(r.statusCode, r.body).toBe(200);
    // El PCG nuevo que captura un admin queda por confirmar: solo el jefe lo confirma.
    expect(r.json<Sustancia>()).toMatchObject({ id: propia.id, nombre, pcg: 2.5, refrigerante: 'R-32', apartado: '1', pcgConfirmado: false });
    const bit = await bitacoraDe(propia.id);
    expect(bit).toHaveLength(1);
    expect(bit[0]).toMatchObject({ tipo: 'edicion', apartado: '1', usuario_id: admin1.id });
    expect(bit[0]?.accion).toMatch(/; PCG: de sin dato a 2\.5$/);
    // Sin cambio de PCG no se menciona.
    await patch(`/sustancias/${propia.id}`, { refrigerante: 'R-33' }, token);
    expect((await bitacoraDe(propia.id)).at(-1)?.accion).not.toContain('PCG');

    const ajena = await env.sustancia('2');
    for (const cuerpo of [{ nombre: nombreNuevo() }, {}, { apartado: '2' }]) {
      const no = await patch(`/sustancias/${ajena.id}`, cuerpo, token);
      expect(no.statusCode, JSON.stringify(cuerpo)).toBe(403);
      expect(no.json()).toEqual({ error: NO_PERMISO });
    }
    expect((await filaSustancia(ajena.id))?.nombre).toBe(ajena.nombre);
    expect(await bitacoraDe(ajena.id)).toHaveLength(0);
  });

  it('admin1 no puede mover una sustancia del 1 al 2 ni una del 2 al 1; el jefe sí si no tiene uso', async () => {
    const admin1 = await personal('admin1');
    const jefe = await personal('jefe');
    const s = await env.sustancia('1');
    const mover = await patch(`/sustancias/${s.id}`, { apartado: '2' }, admin1);
    expect(mover.statusCode).toBe(403);
    expect((await filaSustancia(s.id))?.apartado).toBe('1');
    const t = await env.sustancia('2');
    expect((await patch(`/sustancias/${t.id}`, { apartado: '1' }, admin1)).statusCode).toBe(403);
    expect((await filaSustancia(t.id))?.apartado).toBe('2');
    const ok = await patch(`/sustancias/${s.id}`, { apartado: '2' }, jefe);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<Sustancia>().apartado).toBe('2');
  });

  it('el jefe no cambia el apartado de una sustancia con cuotas', async () => {
    const jefe = await personal('jefe');
    const e = await env.empresaActiva('1');
    const s = await env.sustancia('1');
    await env.cuota(e.empresaId, s.id, 2061, 5);
    const r = await patch(`/sustancias/${s.id}`, { apartado: '2' }, jefe);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `"${s.nombre}" ya tiene 1 cuota(s), 0 asignación(es) y 0 importación(es) registradas.` });
    expect((await filaSustancia(s.id))?.apartado).toBe('1');
  });

  it('valida con los datos resultantes y excluye la propia fila del nombre repetido', async () => {
    const jefe = await personal('jefe');
    const a = await env.sustancia('1');
    const b = await env.sustancia('1');
    const mismo = await patch(`/sustancias/${a.id}`, { nombre: a.nombre.toUpperCase() }, jefe);
    expect(mismo.statusCode, mismo.body).toBe(200);
    const choque = await patch(`/sustancias/${a.id}`, { nombre: b.nombre }, jefe);
    expect(choque.statusCode).toBe(409);
    expect(choque.json()).toEqual({ error: `Ya existe "${b.nombre}" en "Sustancias reguladas sujetas a cuota".` });
    const fraccion = await patch(`/sustancias/${a.id}`, { fraccion: 'x' }, jefe);
    expect(fraccion.json()).toEqual({ error: 'La fracción arancelaria debe tener el formato 0000.00.00.00.' });
    const pcg = await patch(`/sustancias/${a.id}`, { pcg: 0 }, jefe);
    expect(pcg.json()).toEqual({ error: 'El factor TCO₂eq debe ser un número mayor a cero.' });
    const quitar = await patch(`/sustancias/${a.id}`, { pcg: null }, jefe);
    expect(quitar.json<Sustancia>().pcg).toBeNull();
  });

  it('404 si no existe y 400 con campos de más o id inválido', async () => {
    const jefe = await personal('jefe');
    const s = await env.sustancia('1');
    const r = await patch(`/sustancias/${randomUUID()}`, { nombre: nombreNuevo() }, jefe);
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'No se encontró la sustancia.' });
    expect((await patch(`/sustancias/${s.id}`, { activo: false }, jefe)).statusCode).toBe(400);
    expect((await patch('/sustancias/no-es-uuid', {}, jefe)).statusCode).toBe(400);
  });
});

describe('quién deja confirmado el PCG', () => {
  const confirmado = async (id: string) =>
    (await env.consulta<{ pcg_confirmado: boolean; pcg_nota: string | null }>(sql`select pcg_confirmado, pcg_nota from utoh.sustancias where id = ${id}::uuid`))[0]!;
  async function confirmada(pcg = 1430): Promise<string> {
    const [f] = await env.consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado)
      values ('1', '2903.39.10.00', ${nombreNuevo()}, ${pcg}, true) returning id`);
    return f!.id;
  }

  it('un admin no confirma el PCG editándolo dos veces hasta volver al mismo valor', async () => {
    const admin1 = await personal('admin1');
    const [f] = await env.consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado, pcg_nota)
      values ('1', '2903.39.10.00', ${nombreNuevo()}, 1430, false, 'Por confirmar') returning id`);
    const id = f!.id;
    expect((await patch(`/sustancias/${id}`, { pcg: 1430.0001 }, admin1)).statusCode).toBe(200);
    const r = await patch(`/sustancias/${id}`, { pcg: 1430 }, admin1);
    expect(r.statusCode).toBe(200);
    expect(r.json<Sustancia>()).toMatchObject({ pcg: 1430, pcgConfirmado: false, pcgNota: 'Por confirmar' });
  });

  it('un admin que cambia un PCG confirmado lo deja por confirmar; si no lo toca, se conserva', async () => {
    const admin1 = await personal('admin1');
    const id = await confirmada();
    expect((await patch(`/sustancias/${id}`, { nombre: nombreNuevo() }, admin1)).json<Sustancia>().pcgConfirmado).toBe(true);
    expect((await patch(`/sustancias/${id}`, { pcg: 1430 }, admin1)).json<Sustancia>().pcgConfirmado).toBe(true);
    expect((await patch(`/sustancias/${id}`, { pcg: 675 }, admin1)).json<Sustancia>().pcgConfirmado).toBe(false);
    expect(await confirmado(id)).toEqual({ pcg_confirmado: false, pcg_nota: null });
  });

  it('el jefe que captura un PCG nuevo lo deja confirmado (decisión 2.9), al editar y al crear', async () => {
    const jefe = await personal('jefe');
    const [f] = await env.consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado, pcg_nota)
      values ('1', '2903.39.10.00', ${nombreNuevo()}, 1430, false, 'Por confirmar') returning id`);
    const r = await patch(`/sustancias/${f!.id}`, { pcg: 1500 }, jefe);
    expect(r.json<Sustancia>()).toMatchObject({ pcg: 1500, pcgConfirmado: true, pcgNota: null });
    const creada = await env.post('/sustancias', base({ pcg: 32 }), jefe);
    expect(creada.statusCode).toBe(201);
    expect(creada.json<Sustancia>().pcgConfirmado).toBe(true);
  });

  it('una sustancia que crea un admin con PCG queda por confirmar', async () => {
    const admin1 = await personal('admin1');
    const r = await env.post('/sustancias', base({ pcg: 32 }), admin1);
    expect(r.statusCode).toBe(201);
    expect(r.json<Sustancia>()).toMatchObject({ pcg: 32, pcgConfirmado: false });
  });

  it('un PCG por encima de 100000 es 400 al crear y al editar', async () => {
    const admin1 = await personal('admin1');
    const mensaje = { error: 'El factor TCO₂eq no puede ser mayor a 100,000.' };
    const r = await env.post('/sustancias', base({ pcg: 100_001 }), admin1);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual(mensaje);
    const id = await confirmada();
    const e = await patch(`/sustancias/${id}`, { pcg: 1e308 }, admin1);
    expect(e.statusCode).toBe(400);
    expect(e.json()).toEqual(mensaje);
    expect((await patch(`/sustancias/${id}`, { pcg: 100_000 }, admin1)).statusCode).toBe(200);
  });
});

describe('POST /sustancias/:id/confirmar-pcg', () => {
  const CONFIRMAR = 'Confirma la firma con tu código del segundo factor.';
  // Sustancia del apartado 1 con PCG y sin confirmar, como las de la lista de Honduras en amarillo.
  async function sinConfirmar(pcg: number | null = 3985, apartado = '1'): Promise<{ id: string; nombre: string }> {
    const nombre = nombreNuevo();
    const [f] = await env.consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, fraccion, nombre, pcg, pcg_confirmado, pcg_nota)
      values (${apartado}, '3824.78.00.00', ${nombre}, ${pcg}, false, 'Valor por confirmar con Honduras') returning id`);
    return { id: f!.id, nombre };
  }
  const estado = async (id: string) =>
    (await env.consulta<{ pcg: string | null; pcg_confirmado: boolean; pcg_nota: string | null }>(
      sql`select pcg, pcg_confirmado, pcg_nota from utoh.sustancias where id = ${id}::uuid`))[0]!;

  it('el jefe la confirma con su código sin cambiar el valor; queda en la bitácora', async () => {
    const jefe = await env.crearUsuario('jefe');
    const token = await env.entrar(jefe);
    const s = await sinConfirmar();
    const sinCodigo = await env.post(`/sustancias/${s.id}/confirmar-pcg`, {}, token);
    expect(sinCodigo.statusCode).toBe(403);
    expect(sinCodigo.json()).toEqual({ error: CONFIRMAR, codigo: 'confirmar_firma' });
    expect((await estado(s.id)).pcg_confirmado).toBe(false);

    const r = await env.conReloj(() => env.post(`/sustancias/${s.id}/confirmar-pcg`, { codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json<Sustancia>()).toMatchObject({ id: s.id, pcg: 3985, pcgConfirmado: true, pcgNota: null });
    expect(await estado(s.id)).toEqual({ pcg: '3985', pcg_confirmado: true, pcg_nota: null });
    const bit = await bitacoraDe(s.id);
    expect(bit).toHaveLength(1);
    expect(bit[0]).toMatchObject({ tipo: 'edicion', apartado: '1', usuario_id: jefe.id });
    expect(bit[0]?.accion).toBe(`Confirmó el PCG 3985 de ${s.nombre} en "Sustancias reguladas sujetas a cuota"`);
  });

  it('confirmar dos veces es 409 y no deja otra entrada; sin PCG es 409; inexistente es 404', async () => {
    const jefe = await env.crearUsuario('jefe');
    const token = await env.entrar(jefe);
    const s = await sinConfirmar();
    const primera = await env.conReloj(() => env.post(`/sustancias/${s.id}/confirmar-pcg`, { codigoTotp: env.codigo(jefe) }, token));
    expect(primera.statusCode).toBe(200);
    // Confirmar rota la sesión: se sigue con la cookie nueva (dentro de la ventana de confirmación).
    const rotado = primera.cookies.find((c) => c.name === COOKIE)!.value;
    const otra = await env.post(`/sustancias/${s.id}/confirmar-pcg`, {}, rotado);
    expect(otra.statusCode).toBe(409);
    expect(otra.json()).toEqual({ error: 'El PCG de esta sustancia ya está confirmado.' });
    expect(await bitacoraDe(s.id)).toHaveLength(1);

    const vacia = await sinConfirmar(null);
    const r = await env.post(`/sustancias/${vacia.id}/confirmar-pcg`, {}, rotado);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'La sustancia no tiene PCG que confirmar. Captura el valor con "Editar".' });
    expect((await estado(vacia.id)).pcg_confirmado).toBe(false);

    const nada = await env.post(`/sustancias/${randomUUID()}/confirmar-pcg`, {}, rotado);
    expect(nada.statusCode).toBe(404);
    expect(nada.json()).toEqual({ error: 'No se encontró la sustancia.' });
  });

  it('solo el jefe: los admin (aun del apartado), el ing y la empresa reciben 403 sin tocar nada', async () => {
    const s = await sinConfirmar();
    const empresa = await env.empresaActiva();
    const tokens = [await personal('admin1'), await personal('admin2'), await personal('admin3'), await personal('ing'), await env.entrar(empresa)];
    for (const token of tokens) {
      const r = await env.post(`/sustancias/${s.id}/confirmar-pcg`, { codigoTotp: '000000' }, token);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    expect((await estado(s.id)).pcg_confirmado).toBe(false);
    expect(await bitacoraDe(s.id)).toHaveLength(0);
  });

  it('un campo de más o un id inválido es 400', async () => {
    const token = await personal('jefe');
    const s = await sinConfirmar();
    expect((await env.post(`/sustancias/${s.id}/confirmar-pcg`, { pcg: 1 }, token)).statusCode).toBe(400);
    expect((await env.post('/sustancias/no-es-uuid/confirmar-pcg', {}, token)).statusCode).toBe(400);
  });
});

describe('años fiscales', () => {
  it('el jefe crea un año, queda en la lista y en la bitácora; repetirlo es 409', async () => {
    const jefe = await env.crearUsuario('jefe');
    const token = await env.entrar(jefe);
    const anio = await anioLibre();
    const r = await env.post('/anios', { anio }, token);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ anio });
    const lista = await env.get('/anios', token);
    expect(lista.statusCode).toBe(200);
    const anios = lista.json<{ anio: number }[]>().map((x) => x.anio);
    expect(anios).toContain(anio);
    expect([...anios].sort((x, y) => y - x)).toEqual(anios);
    const bit = await env.consulta<{ tipo: string; usuario_id: string; apartado: string | null }>(
      sql`select tipo, usuario_id, apartado from utoh.bitacora where accion = ${`Agregó Año Fiscal ${anio}`}`,
    );
    expect(bit).toEqual([{ tipo: 'edicion', usuario_id: jefe.id, apartado: null }]);
    const otra = await env.post('/anios', { anio }, token);
    expect(otra.statusCode).toBe(409);
    expect(otra.json()).toEqual({ error: `El Año Fiscal ${anio} ya existe.` });
  });

  it('mensajes de validateFiscalYear', async () => {
    const jefe = await personal('jefe');
    for (const anio of [1999, 2101]) {
      const r = await env.post('/anios', { anio }, jefe);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'El año fiscal debe estar entre 2000 y 2100.' });
    }
    for (const anio of [2030.5, 'abc', '2030', null]) {
      const r = await env.post('/anios', { anio }, jefe);
      expect(r.statusCode, String(anio)).toBe(400);
      expect(r.json()).toEqual({ error: 'Capture un año válido.' });
    }
    expect((await env.post('/anios', { anio: 2030, otro: 1 }, jefe)).json()).toEqual({ error: 'Datos inválidos.' });
  });

  it('el admin, el ing y la empresa no crean años: 403; todos leen', async () => {
    const anio = await anioLibre();
    const empresa = await env.entrar(await env.empresaActiva('1'));
    for (const token of [await personal('admin1'), await personal('admin2'), await personal('ing'), empresa]) {
      const r = await env.post('/anios', { anio }, token);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
      expect((await env.get('/anios', token)).statusCode).toBe(200);
    }
    expect(await env.consulta(sql`select 1 from utoh.anios_fiscales where anio = ${anio}`)).toHaveLength(0);
    expect((await env.get('/anios')).statusCode).toBe(401);
  });
});

describe('detalles del catálogo', () => {
  let jefe: string;
  beforeAll(async () => {
    jefe = await personal('jefe');
  });
  const crear = async (extra: Cuerpo = {}): Promise<Sustancia> => {
    const r = await env.post('/sustancias', base(extra), jefe);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<Sustancia>();
  };

  it('el carácter nulo y medio emoji son 400, no un error del servidor', async () => {
    const s = await crear();
    for (const malo of ['Gas\0oculto', 'Gas \ud83d']) {
      for (const campo of ['nombre', 'fraccion', 'refrigerante', 'apartado']) {
        expect((await env.post('/sustancias', base({ [campo]: malo }), jefe)).statusCode, campo).toBe(400);
        expect((await patch(`/sustancias/${s.id}`, { [campo]: malo }, jefe)).statusCode, campo).toBe(400);
      }
    }
  });

  it('un equipo con tipo que pasa a otro apartado pierde el tipo', async () => {
    const s = await crear({ apartado: '3' });
    await env.consulta(sql`update utoh.sustancias set tipo = 'equipo' where id = ${s.id}::uuid`);
    const r = await patch(`/sustancias/${s.id}`, { apartado: '2' }, jefe);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ apartado: '2', tipo: null });
  });

  it('un gas que ya trae un equipo importado no cambia de apartado: 409 con el conteo', async () => {
    const e = await env.empresaActiva('3');
    const equipo = await env.sustancia('3');
    const gas = await crear({ apartado: '2' });
    const alta = await env.post('/importaciones', conFormulario({
      apartado: '3', sustanciaId: equipo.id, cantidad: 1, fechaOrden: '2098-06-15', descripcion: 'Split', estadoEquipo: 'nuevo',
      tipoArticulo: 'equipo', marca: 'Carrier', origen: 'México', gasSustanciaId: gas.id,
    }), await env.entrar(e));
    expect(alta.statusCode, alta.body).toBe(201);
    const r = await patch(`/sustancias/${gas.id}`, { apartado: '3' }, jefe);
    expect(r.statusCode, r.body).toBe(409);
    expect(r.json()).toEqual({ error: `"${gas.nombre}" ya tiene 0 cuota(s), 0 asignación(es) y 1 importación(es) registradas.` });
  });

  it('guardar sin cambiar nada no deja movimiento en la bitácora', async () => {
    const s = await crear({ pcg: 1810, refrigerante: 'R-22' });
    const antes = await bitacoraDe(s.id);
    const r = await patch(`/sustancias/${s.id}`, { nombre: ` ${s.nombre} `, fraccion: s.fraccion, apartado: '1', pcg: 1810, refrigerante: 'R-22' }, jefe);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual(s);
    expect((await patch(`/sustancias/${s.id}`, {}, jefe)).statusCode).toBe(200);
    expect(await bitacoraDe(s.id)).toEqual(antes);
  });

  it('el PCG admite máximo 5 decimales', async () => {
    const s = await crear({ pcg: 1810.12345 });
    expect(s.pcg).toBe(1810.12345);
    for (const r of [await env.post('/sustancias', base({ pcg: 1.123456 }), jefe), await patch(`/sustancias/${s.id}`, { pcg: 0.000001 }, jefe)]) {
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'El factor TCO₂eq admite máximo 5 decimales.' });
    }
  });
});
