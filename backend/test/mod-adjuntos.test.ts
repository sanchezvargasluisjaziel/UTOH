import { createHash, randomUUID } from 'node:crypto';
import { connect, type AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as sesiones from '../src/auth/sesiones.js';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { crearServidor } from '../src/http/servidor.js';
import { dbComo } from './ayuda.js';
import { falla } from './ayuda-bd.js';
import { conFormulario, COOKIE, hex, JPG, montarEntorno, NO_PERMISO, ORIGEN, PDF, PNG, SISTEMA, type Empresa, type Entorno, type Usuario } from './ayuda-importaciones.js';

const AF = 2078;
const FORMATO = 'El archivo debe ser PDF, JPG o PNG.';
const TAMANO = 'El archivo no puede pesar más de 5 MB.';
const MAXIMO = 'La solicitud ya tiene 10 documentos.';
const NO_PENDIENTE = 'Solo se pueden agregar documentos a una solicitud pendiente.';
const SIN_DOCUMENTO = 'No se encontró el documento.';
const MB5 = 5 * 1024 * 1024;

let env: Entorno;
let jefe: Usuario;
let tokens: { jefe: string; ing: string; admin2: string; admin1: string };

beforeAll(async () => {
  env = await montarEntorno();
  jefe = await env.crearUsuario('jefe');
  tokens = {
    jefe: await env.entrar(jefe),
    ing: await env.entrar(await env.crearUsuario('ing')),
    admin1: await env.entrar(await env.crearUsuario('admin1')),
    admin2: await env.entrar(await env.crearUsuario('admin2')),
  };
});

afterAll(async () => {
  await env.cerrar();
});

interface Adjunto {
  id: string;
  tipo: string;
  nombre: string;
  mime: string;
  tamano: number;
  creadoEn: string;
}
interface Escenario {
  emp: Empresa;
  token: string;
  id: string;
  folio: string;
}

async function pendiente(): Promise<Escenario> {
  const emp = await env.empresaActiva('2');
  const sus = await env.sustancia('2');
  const token = await env.entrar(emp);
  const r = await env.post('/importaciones', conFormulario({ apartado: '2', sustanciaId: sus.id, cantidad: 1, fechaOrden: `${AF}-06-15` }), token);
  expect(r.statusCode, r.body).toBe(201);
  expect(r.json<{ adjuntos: unknown[] }>().adjuntos).toEqual([]);
  const { id, folioSolicitud } = r.json<{ id: string; folioSolicitud: string }>();
  return { emp, token, id, folio: folioSolicitud };
}
async function subir(e: Escenario, d: Parameters<Entorno['subir']>[1] = {}): Promise<Adjunto> {
  const r = await env.subir(e.id, d, e.token);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<Adjunto>();
}
const adjuntosDe = async (token: string, id: string): Promise<Adjunto[] | undefined> =>
  (await env.get('/importaciones?limite=200', token)).json<{ id: string; adjuntos: Adjunto[] }[]>().find((i) => i.id === id)?.adjuntos;
const cuantos = async (id: string): Promise<number> =>
  (await env.consulta<{ n: number }>(sql`select count(*)::int as n from utoh.adjuntos where importacion_id = ${id}::uuid`))[0]!.n;

describe('subir documentos', () => {
  it('201 con sus datos y sin el contenido; aparece en la lista en orden de subida', async () => {
    const e = await pendiente();
    const a = await subir(e, { tipo: 'factura', nombre: 'C:\\fakepath\\Póliza ñ.pdf' });
    expect(a).toMatchObject({ tipo: 'factura', nombre: 'Póliza ñ.pdf', mime: 'application/pdf', tamano: PDF.length });
    expect(Object.keys(a).sort()).toEqual(['creadoEn', 'id', 'mime', 'nombre', 'tamano', 'tipo']);
    expect(new Date(a.creadoEn).toISOString()).toBe(a.creadoEn);
    const b = await subir(e, { tipo: 'ficha', nombre: 'ficha.png', mime: 'image/png', contenido: PNG });
    const c = await subir(e, { tipo: 'poder', nombre: 'dni.jpg', mime: 'image/jpeg', contenido: JPG });
    expect(await adjuntosDe(e.token, e.id)).toEqual([a, b, c]);
    expect(await adjuntosDe(tokens.jefe, e.id)).toEqual([a, b, c]);
  });

  it('el nombre original lo ven el jefe, la empresa y el encargado del apartado: el ing recibe uno genérico', async () => {
    const e = await pendiente();
    await subir(e, { tipo: 'poder', nombre: 'DNI de Ana López.pdf' });
    expect((await adjuntosDe(tokens.admin2, e.id))![0]!.nombre).toBe('DNI de Ana López.pdf');
    expect((await adjuntosDe(tokens.ing, e.id))![0]!.nombre).toBe('poder.pdf');
    expect(await adjuntosDe(tokens.admin1, e.id)).toBeUndefined();
  });

  it.each([
    ['bytes que no son del tipo declarado', { mime: 'application/pdf', contenido: PNG }, 400],
    ['un ejecutable con extensión de PDF', { mime: 'application/pdf', contenido: Buffer.from('MZ\x90\0') }, 400],
    ['archivo vacío', { contenido: Buffer.alloc(0) }, 400],
    ['sin cuerpo ni tipo', { mime: null, contenido: undefined }, 400],
    ['otro tipo de contenido', { mime: 'text/html', contenido: Buffer.from('<script>') }, 415],
    ['JSON', { mime: 'application/json', contenido: Buffer.from('{}') }, 415],
  ])('%s: %#', async (_nombre, d, estado) => {
    const e = await pendiente();
    const r = await env.subir(e.id, d, e.token);
    expect(r.statusCode).toBe(estado);
    expect(r.json()).toEqual({ error: FORMATO });
    expect(await cuantos(e.id)).toBe(0);
  });

  it('acepta exactamente 5 MB y rechaza un byte más', async () => {
    const e = await pendiente();
    const justo = Buffer.concat([PDF, Buffer.alloc(MB5 - PDF.length, 7)]);
    const a = await subir(e, { contenido: justo });
    expect(a.tamano).toBe(MB5);
    const d = await env.get(`/importaciones/${e.id}/adjuntos/${a.id}`, e.token);
    expect(d.rawPayload.equals(justo)).toBe(true);
    const r = await env.subir(e.id, { contenido: Buffer.concat([justo, Buffer.from('x')]) }, e.token);
    expect(r.statusCode).toBe(413);
    expect(r.json()).toEqual({ error: TAMANO });
  });

  it('un tipo de documento desconocido, un nombre ausente o un id mal formado son 400', async () => {
    const e = await pendiente();
    expect((await env.subir(e.id, { tipo: 'cedula' }, e.token)).json()).toEqual({ error: 'Datos inválidos.' });
    expect((await env.subir('no-es-uuid', {}, e.token)).statusCode).toBe(400);
    const r = await env.app.inject({
      method: 'POST', url: `/api/v1/importaciones/${e.id}/adjuntos?tipo=factura`, payload: PDF,
      headers: { origin: ORIGEN, 'content-type': 'application/pdf', cookie: `${COOKIE}=${e.token}` },
    });
    expect(r.statusCode).toBe(400);
  });

  it('el resto de la API sigue con JSON de 100 KB', async () => {
    const e = await pendiente();
    const cabeceras = { origin: ORIGEN, cookie: `${COOKIE}=${e.token}` };
    const pdf = await env.app.inject({ method: 'POST', url: '/api/v1/importaciones', payload: PDF, headers: { ...cabeceras, 'content-type': 'application/pdf' } });
    expect(pdf.statusCode).toBe(415);
    expect(pdf.json()).toEqual({ error: 'Tipo de contenido no admitido.' });
    const grande = await env.post('/importaciones', { a: 'x'.repeat(101 * 1024) }, e.token);
    expect(grande.statusCode).toBe(413);
    expect(grande.json()).toEqual({ error: 'La petición es demasiado grande.' });
  });
});

describe('quién puede subir', () => {
  it('sin sesión 401, el personal 403, otra empresa y una solicitud que no existe 404, otro origen 403', async () => {
    const e = await pendiente();
    expect((await env.subir(e.id, {})).statusCode).toBe(401);
    for (const t of Object.values(tokens)) {
      const r = await env.subir(e.id, {}, t);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    const otra = await pendiente();
    for (const id of [e.id, randomUUID()]) {
      const r = await env.subir(id, {}, otra.token);
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: 'No se encontró la solicitud.' });
    }
    for (const origin of ['https://malo.example', undefined]) {
      const r = await env.app.inject({
        method: 'POST', url: `/api/v1/importaciones/${e.id}/adjuntos?tipo=factura&nombre=a.pdf`, payload: PDF,
        headers: { ...(origin ? { origin } : {}), 'content-type': 'application/pdf', cookie: `${COOKIE}=${e.token}` },
      });
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: 'Origen no permitido.' });
    }
    expect(await cuantos(e.id)).toBe(0);
  });

  it('solo con la solicitud pendiente', async () => {
    const e = await pendiente();
    await subir(e);
    expect((await env.post(`/importaciones/${e.id}/cancelar`, {}, e.token)).statusCode).toBe(200);
    const r = await env.subir(e.id, {}, e.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: NO_PENDIENTE });
    expect(await cuantos(e.id)).toBe(1);
  });

  it('las respuestas de cancelar y resolver también traen el formulario y los documentos', async () => {
    const e = await pendiente();
    const a = await subir(e);
    const r = await env.conReloj(() => env.post(`/importaciones/${e.id}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, tokens.jefe));
    expect(r.statusCode, r.body).toBe(200);
    tokens.jefe = r.cookies.find((c) => c.name === COOKIE)?.value ?? tokens.jefe;
    expect(r.json()).toMatchObject({ estado: 'aprobada', adjuntos: [a], formulario: { dniAutorizada: '0801-1990-12345' } });
    expect((await env.subir(e.id, {}, e.token)).json()).toEqual({ error: NO_PENDIENTE });
  });
});

/** Retiene la importación (for update) mientras corre fn: todas las subidas se forman en su candado. */
async function conImportacionRetenida<T>(id: string, fn: () => Promise<T>, alSoltar?: (trx: Transaction<BD>) => Promise<unknown>): Promise<T> {
  let soltar!: () => void;
  let retenida!: () => void;
  const espera = new Promise<void>((r) => { retenida = r; });
  const libera = new Promise<void>((r) => { soltar = r; });
  const retenedor = conContexto(env.dueno, SISTEMA, async (trx) => {
    await sql`select 1 from utoh.importaciones where id = ${id}::uuid for update`.execute(trx);
    retenida();
    await libera;
    await alSoltar?.(trx);
  });
  await espera;
  const trabajo = fn();
  await new Promise((r) => setTimeout(r, 600));
  soltar();
  const [resultado] = await Promise.all([trabajo, retenedor]);
  return resultado;
}

describe('tope de 10 documentos', () => {
  it('con 9, de tres subidas simultáneas entra una sola; el 11 nunca', async () => {
    const e = await pendiente();
    for (let n = 0; n < 9; n += 1) await subir(e);
    const r = await conImportacionRetenida(e.id, () => Promise.all([1, 2, 3].map(() => env.subir(e.id, {}, e.token))));
    expect(r.map((x) => x.statusCode).sort()).toEqual([201, 409, 409]);
    for (const x of r.filter((y) => y.statusCode === 409)) expect(x.json()).toEqual({ error: MAXIMO });
    expect(await cuantos(e.id)).toBe(10);
    expect((await env.subir(e.id, {}, e.token)).json()).toEqual({ error: MAXIMO });
  });

  it('más de 4 subidas a la vez de una empresa responden 429 y el lugar se libera al terminar', async () => {
    const e = await pendiente();
    const r = await conImportacionRetenida(e.id, () => Promise.all([1, 2, 3, 4, 5, 6].map(() => env.subir(e.id, {}, e.token))));
    expect(r.map((x) => x.statusCode).sort()).toEqual([201, 201, 201, 201, 429, 429]);
    for (const x of r.filter((y) => y.statusCode === 429)) expect(x.headers['retry-after']).toBe('5');
    await subir(e);
    expect(await cuantos(e.id)).toBe(5);
  });

  it('una conexión que se corta mientras se revisa la sesión no deja su lugar ocupado', async () => {
    const e = await pendiente();
    await env.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = env.app.server.address() as AddressInfo;
    const leer = sesiones.leerSesion;
    let revisadas = 0;
    const espia = vi.spyOn(sesiones, 'leerSesion').mockImplementation(async (...a) => {
      await new Promise((r) => setTimeout(r, 300));
      const s = await leer(...a);
      revisadas += 1;
      return s;
    });
    try {
      await Promise.all([1, 2, 3, 4].map(() => new Promise<void>((listo) => {
        const c = connect(port, '127.0.0.1', () => {
          c.write(`POST /api/v1/importaciones/${e.id}/adjuntos?tipo=factura&nombre=a.pdf HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${ORIGEN}\r\n`
            + `Cookie: ${COOKIE}=${e.token}\r\nContent-Type: application/pdf\r\nContent-Length: 1000\r\n\r\n%PDF`);
          setTimeout(() => c.destroy(), 100);
        });
        c.on('error', () => undefined);
        c.on('close', () => listo());
      })));
      await vi.waitFor(() => expect(revisadas).toBe(4), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      espia.mockRestore();
    }
    await subir(e);
    expect(await cuantos(e.id)).toBe(1);
  });

  it('una subida que espera mientras se resuelve la solicitud ya no entra', async () => {
    const e = await pendiente();
    const r = await conImportacionRetenida(e.id, () => env.subir(e.id, {}, e.token),
      (trx) => sql`update utoh.importaciones set estado = 'rechazada' where id = ${e.id}::uuid`.execute(trx));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: NO_PENDIENTE });
    expect(await cuantos(e.id)).toBe(0);
  });
});

describe('descargar', () => {
  it('la empresa dueña, el jefe y el encargado del apartado reciben el archivo con cabeceras seguras', async () => {
    const e = await pendiente();
    const a = await subir(e, { nombre: 'Póliza "1".pdf' });
    for (const t of [e.token, tokens.jefe, tokens.admin2]) {
      const r = await env.get(`/importaciones/${e.id}/adjuntos/${a.id}`, t);
      expect(r.statusCode).toBe(200);
      expect(r.rawPayload.equals(PDF)).toBe(true);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect(r.headers['content-disposition']).toBe(`attachment; filename="Poliza _1_.pdf"; filename*=UTF-8''P%C3%B3liza%20%221%22.pdf`);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('para los demás no existe: otra empresa, admin de otro apartado, ing, otra importación y sin sesión', async () => {
    const e = await pendiente();
    const a = await subir(e);
    const otra = await pendiente();
    for (const t of [otra.token, tokens.admin1, tokens.ing]) {
      const r = await env.get(`/importaciones/${e.id}/adjuntos/${a.id}`, t);
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: SIN_DOCUMENTO });
    }
    expect((await env.get(`/importaciones/${otra.id}/adjuntos/${a.id}`, tokens.jefe)).statusCode).toBe(404);
    expect((await env.get(`/importaciones/${e.id}/adjuntos/${randomUUID()}`, tokens.jefe)).statusCode).toBe(404);
    expect((await env.get(`/importaciones/${e.id}/adjuntos/${a.id}`)).statusCode).toBe(401);
  });

  it('un contenido alterado en la base es un error interno, no un archivo dañado', async () => {
    const e = await pendiente();
    const a = await subir(e);
    await dbComo('super').transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`update utoh.adjuntos set contenido_cifrado = set_byte(contenido_cifrado, 40, get_byte(contenido_cifrado, 40) # 1) where id = ${a.id}::uuid`.execute(trx);
    });
    const r = await env.get(`/importaciones/${e.id}/adjuntos/${a.id}`, e.token);
    expect(r.statusCode).toBe(500);
    expect(r.json<{ error: string }>().error).toBe('Ocurrió un error. Intenta de nuevo.');
  });
});

describe('privacidad', () => {
  it('se guarda cifrado con su SHA-256, y ni la bitácora ni el registro del servidor llevan el nombre', async () => {
    let registro = '';
    const flujoLog = new Writable({
      write(trozo: Buffer, _codificacion, listo) {
        registro += trozo.toString();
        listo();
      },
    });
    const app = await crearServidor({ config: env.config, db: env.dbApp, redis: env.redis, cifrador: env.cifrador, firmador: env.firmador, flujoLog });
    const e = await pendiente();
    const marca = `Ana${hex(6)}`;
    const contenido = Buffer.concat([PDF, Buffer.from(marca)]);
    const r = await app.inject({
      method: 'POST', url: `/api/v1/importaciones/${e.id}/adjuntos?tipo=poder&nombre=${marca}.pdf`, payload: contenido,
      headers: { origin: ORIGEN, 'content-type': 'application/pdf', cookie: `${COOKIE}=${e.token}` },
    });
    await app.close();
    expect(r.statusCode, r.body).toBe(201);
    expect(registro).toContain(`/importaciones/${e.id}/adjuntos`);
    expect(registro).not.toContain(marca);

    const [f] = await env.consulta<{ c: Buffer; s: Buffer }>(sql`select contenido_cifrado as c, sha256 as s from utoh.adjuntos where importacion_id = ${e.id}::uuid`);
    expect(f!.c.includes(marca)).toBe(false);
    expect(f!.c.includes('%PDF')).toBe(false);
    expect(f!.s.equals(createHash('sha256').update(contenido).digest())).toBe(true);
    expect(env.cifrador.descifrarBytes(f!.c, `adjuntos.contenido.${r.json<Adjunto>().id}`).equals(contenido)).toBe(true);

    const bitacora = await env.consulta<{ accion: string; tipo: string; t: string }>(sql`select accion, tipo, to_jsonb(b)::text as t from utoh.bitacora b
      where empresa_id = ${e.emp.empresaId}::uuid and accion like 'Agregó un documento%'`);
    expect(bitacora).toHaveLength(1);
    expect(bitacora[0]!.accion).toBe(`Agregó un documento (Poder e identidad de la persona autorizada) a la solicitud de importación [${e.folio}]`);
    expect(bitacora[0]!.tipo).toBe('solicitud');
    expect(bitacora[0]!.t).not.toContain(marca);
  });

  it('OpenAPI documenta la subida como archivo', async () => {
    const doc = (await env.get('/openapi.json')).json<{ paths: Record<string, { post: { requestBody: { content: object } } }> }>();
    expect(Object.keys(doc.paths['/api/v1/importaciones/{id}/adjuntos']!.post.requestBody.content)).toEqual(['application/pdf', 'image/jpeg', 'image/png']);
  });
});

describe('utoh.adjuntos en la base', () => {
  let e: Escenario;
  let a: Adjunto;
  let otra: Escenario;
  beforeAll(async () => {
    e = await pendiente();
    a = await subir(e);
    otra = await pendiente();
  });

  const REVERTIR = new Error('revertir');
  async function como(ctx: Contexto, fn: (trx: Transaction<BD>) => Promise<void>, rol: 'app' | 'lectura' | 'dueno' | 'sistema' = 'app'): Promise<void> {
    await conContexto(dbComo(rol), ctx, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    }).catch((error: unknown) => {
      if (error !== REVERTIR) throw error;
    });
  }
  const ctx = (rol: Contexto['rol'], extra: Partial<Contexto> = {}): Contexto => ({ rol, usuarioId: randomUUID(), empresaId: null, apartado: null, ...extra });
  const ctxEmpresa = (x: Escenario): Contexto => ctx('empresa', { usuarioId: x.emp.id, empresaId: x.emp.empresaId });
  const alta = (x: Escenario, d: { importacion?: string; usuario?: string; nombre?: string; mime?: string; tamano?: number; bytes?: number; tipo?: string } = {}) =>
    sql`insert into utoh.adjuntos (id, importacion_id, tipo, nombre, mime, tamano, sha256, contenido_cifrado, subido_por)
      values (${randomUUID()}::uuid, ${d.importacion ?? x.id}::uuid, ${d.tipo ?? 'otro'}, ${d.nombre ?? 'a.pdf'}, ${d.mime ?? 'application/pdf'}, ${d.tamano ?? 1},
        ${Buffer.alloc(32)}, ${Buffer.alloc(d.bytes ?? (d.tamano ?? 1) + 29)}, ${d.usuario ?? x.emp.id}::uuid)`;

  it('cada quien ve los de las importaciones que ve', async () => {
    const ve = async (c: Contexto, rol: 'app' | 'lectura' = 'app'): Promise<number> => {
      let n = -1;
      await como(c, async (trx) => {
        n = (await sql`select id, nombre from utoh.adjuntos where id = ${a.id}::uuid`.execute(trx)).rows.length;
      }, rol);
      return n;
    };
    expect(await ve(ctx('jefe'))).toBe(1);
    expect(await ve(ctx('jefe'), 'lectura')).toBe(1);
    expect(await ve(ctx('ing'))).toBe(1);
    expect(await ve(ctx('admin2', { apartado: '2' }))).toBe(1);
    expect(await ve(ctx('admin1', { apartado: '1' }))).toBe(0);
    expect(await ve(ctxEmpresa(e))).toBe(1);
    expect(await ve(ctxEmpresa(otra))).toBe(0);
  });

  it('el contenido no se lee con un select y leer_adjunto solo se lo da al jefe, a la dueña y al encargado del apartado', async () => {
    const lee = async (c: Contexto): Promise<number> => {
      let n = -1;
      await como(c, async (trx) => {
        for (const columna of [sql`contenido_cifrado`, sql`sha256`, sql`*`]) await falla(trx, '42501', sql`select ${columna} from utoh.adjuntos`);
        n = (await sql`select 1 from utoh.leer_adjunto(${e.id}::uuid, ${a.id}::uuid)`.execute(trx)).rows.length;
      });
      return n;
    };
    expect([await lee(ctx('jefe')), await lee(ctxEmpresa(e)), await lee(ctx('admin2', { apartado: '2' }))]).toEqual([1, 1, 1]);
    // El apartado ajeno, y un rol que no corresponde al apartado que declara, no leen nada.
    expect([await lee(ctx('ing')), await lee(ctx('ing', { apartado: '2' })), await lee(ctx('admin1', { apartado: '1' })), await lee(ctx('admin1', { apartado: '2' })), await lee(ctxEmpresa(otra))])
      .toEqual([0, 0, 0, 0, 0]);
    await como(ctx('jefe'), async (trx) => {
      await falla(trx, '42501', sql`select contenido_cifrado from utoh.adjuntos`);
      await falla(trx, '42501', sql`select 1 from utoh.leer_adjunto(${e.id}::uuid, ${a.id}::uuid)`);
    }, 'lectura');
  });

  it('solo la empresa dueña agrega, a su nombre', async () => {
    for (const c of [ctx('jefe'), ctx('admin2', { apartado: '2' }), ctx('ing'), ctxEmpresa(otra)]) {
      await como(c, (trx) => falla(trx, '42501', alta(e)));
    }
    await como(ctxEmpresa(e), async (trx) => {
      await falla(trx, '42501', alta(e, { importacion: otra.id }));
      await falla(trx, '42501', alta(e, { usuario: otra.emp.id }));
      await alta(e).execute(trx);
    });
    await como(ctxEmpresa(e), (trx) => falla(trx, '42501', alta(e)), 'lectura');
  });

  it('la base rechaza tipos, nombres y tamaños no válidos', async () => {
    await como(ctxEmpresa(e), async (trx) => {
      await falla(trx, '23514', alta(e, { tipo: 'cedula' }), 'adjuntos_tipo_valido');
      await falla(trx, '23514', alta(e, { mime: 'text/html' }), 'adjuntos_mime_valido');
      for (const nombre of ['', 'a/b.pdf', 'a\\b.pdf', 'a\nb.pdf', 'x'.repeat(151)]) await falla(trx, '23514', alta(e, { nombre }), 'adjuntos_nombre_valido');
      await falla(trx, '23514', alta(e, { tamano: 0 }), 'adjuntos_tamano_rango');
      await falla(trx, '23514', alta(e, { tamano: MB5 + 1 }), 'adjuntos_tamano_rango');
      await falla(trx, '23514', alta(e, { tamano: 1, bytes: 100 }), 'adjuntos_contenido_largo');
    });
  });

  it('nadie cambia ni borra un documento, ni el dueño de las tablas', async () => {
    const cambios = [sql`update utoh.adjuntos set nombre = 'x'`, sql`delete from utoh.adjuntos`, sql`truncate utoh.adjuntos`];
    await como(ctx('jefe'), async (trx) => {
      for (const c of cambios) await falla(trx, '42501', c);
    });
    await como(SISTEMA, async (trx) => {
      for (const c of cambios) await falla(trx, '23514', c, undefined, 'solo se permite agregar a adjuntos');
    }, 'dueno');
  });
});
