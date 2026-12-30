import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto, type Contexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { dbComo } from './ayuda.js';
import { falla } from './ayuda-bd.js';
import { conFormulario, montarEntorno, SISTEMA, type Empresa, type Entorno, type Usuario } from './ayuda-importaciones.js';

// El encargado de cada apartado revisa antes de que el jefe decida: no resuelve nada, solo opina.

type Personal = 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing';
interface Revision { dictamen: string; motivo: string | null; por: string; creadaEn: string }
interface Solicitud { id: string; estado: string; folio?: string; folioSolicitud?: string; revision: Revision | null }

let env: Entorno;
const personal = new Map<Personal, { u: Usuario; token: string }>();
const quien = (r: Personal): { u: Usuario; token: string } => personal.get(r)!;

beforeAll(async () => {
  env = await montarEntorno();
  for (const rol of ['jefe', 'admin1', 'admin2', 'admin3', 'ing'] as const) {
    const u = await env.crearUsuario(rol);
    personal.set(rol, { u, token: await env.entrar(u) });
  }
  // Cada quien confirma una vez con su código: la ventana de 5 minutos cubre el resto de las pruebas.
  await env.conReloj(async () => {
    for (const p of personal.values()) {
      const r = await env.post('/auth/confirmar', { codigoTotp: env.codigo(p.u) }, p.token);
      expect(r.statusCode, r.body).toBe(200);
      p.token = r.cookies.find((c) => c.name.endsWith('utoh_sesion'))!.value;
    }
  });
});
afterAll(async () => {
  await env.cerrar();
});

const TIPOS = ['importacion', 'registro'] as const;
type Tipo = (typeof TIPOS)[number];
const ruta = (tipo: Tipo): string => (tipo === 'importacion' ? '/importaciones' : '/registro/solicitudes');

interface Caso { id: string; folio: string; e: Empresa; token: string }

/** Una solicitud pendiente del apartado 2. */
async function pendiente(tipo: Tipo): Promise<Caso> {
  const e = await env.empresaActiva(tipo === 'importacion' ? '2' : '1');
  const token = await env.entrar(e);
  const r = tipo === 'importacion'
    ? await env.post('/importaciones', conFormulario({ apartado: '2', sustanciaId: (await env.sustancia('2')).id, cantidad: 1.5, fechaOrden: '2098-06-15' }), token)
    : await env.post('/registro/apartados', { apartado: '2' }, token);
  expect(r.statusCode, r.body).toBe(201);
  const s = r.json<Solicitud>();
  expect(s.revision).toBeNull();
  return { id: s.id, folio: (s.folioSolicitud ?? s.folio) as string, e, token };
}

const revisar = (tipo: Tipo, id: string, cuerpo: object, rol: Personal = 'admin2') => env.post(`${ruta(tipo)}/${id}/revisar`, cuerpo, quien(rol).token);
const resolver = (tipo: Tipo, id: string, decision = 'aprobada') => env.post(`${ruta(tipo)}/${id}/resolver`, { decision, motivo: 'Decide el jefe' }, quien('jefe').token);
const deLista = async (tipo: Tipo, id: string, token: string): Promise<Solicitud | undefined> =>
  (await env.get(`${ruta(tipo)}?limite=200`, token)).json<Solicitud[]>().find((s) => s.id === id);
const enBitacora = (folio: string) =>
  env.consulta<{ tipo: string; accion: string; usuario_id: string; apartado: string; empresa_id: string; detalle: Record<string, string> }>(
    sql`select tipo, accion, usuario_id, apartado, empresa_id, detalle from utoh.bitacora where detalle ->> 'folio' = ${folio} order by n`);

describe.each(TIPOS)('revisión del encargado: %s', (tipo) => {
  it('dar la aprobación no resuelve: queda pendiente, el jefe ve quién la dio y luego decide', async () => {
    const c = await pendiente(tipo);
    const r = await revisar(tipo, c.id, { dictamen: 'recomendada' });
    expect(r.statusCode, r.body).toBe(200);
    const revision = { dictamen: 'recomendada', motivo: null, por: quien('admin2').u.usuario, creadaEn: expect.any(String) as string };
    expect(r.json()).toMatchObject({ id: c.id, estado: 'pendiente', revision, resolucion: null });
    expect(await deLista(tipo, c.id, quien('jefe').token)).toMatchObject({ estado: 'pendiente', revision });
    const d = await resolver(tipo, c.id);
    expect(d.statusCode, d.body).toBe(200);
    expect(d.json()).toMatchObject({ estado: 'aprobada', revision });
    const filas = await enBitacora(c.folio);
    const revisiones = filas.filter((f) => f.tipo === 'revision');
    expect(revisiones).toHaveLength(1);
    expect(revisiones[0]).toMatchObject({ usuario_id: quien('admin2').u.id, apartado: '2', empresa_id: c.e.empresaId, detalle: { dictamen: 'recomendada' } });
    expect(revisiones[0]!.accion).toContain('Dio su aprobación como encargado');
  });

  it('"no recomendada" lleva motivo y también llega al jefe, que puede aprobarla', async () => {
    const c = await pendiente(tipo);
    for (const motivo of [undefined, null, '', '   ']) {
      const r = await revisar(tipo, c.id, { dictamen: 'no_recomendada', motivo });
      expect([r.statusCode, r.json()]).toEqual([400, { error: 'El motivo es obligatorio.' }]);
    }
    const r = await revisar(tipo, c.id, { dictamen: 'no_recomendada', motivo: '  Falta la ficha técnica  ' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ estado: 'pendiente', revision: { dictamen: 'no_recomendada', motivo: 'Falta la ficha técnica' } });
    expect((await resolver(tipo, c.id)).json()).toMatchObject({ estado: 'aprobada' });
  });

  it('el jefe puede decidir sin esperar al encargado y queda asentado', async () => {
    for (const decision of ['aprobada', 'rechazada']) {
      const c = await pendiente(tipo);
      const d = await resolver(tipo, c.id, decision);
      expect(d.statusCode, d.body).toBe(200);
      expect(d.json()).toMatchObject({ estado: decision, revision: null });
      const filas = (await enBitacora(c.folio)).filter((f) => f.tipo === 'revision');
      expect(filas).toHaveLength(1);
      expect(filas[0]).toMatchObject({ usuario_id: quien('jefe').u.id, detalle: { dictamen: 'sin_revision' } });
      expect(filas[0]!.accion).toContain('Decidió sin la revisión del encargado');
      const tarde = await revisar(tipo, c.id, { dictamen: 'recomendada' });
      expect([tarde.statusCode, tarde.json()]).toEqual([409, { error: 'La solicitud ya no está pendiente.' }]);
    }
  });

  it('solo el encargado de ese apartado: para otro admin no existe y los demás no tienen permiso', async () => {
    const c = await pendiente(tipo);
    for (const rol of ['admin1', 'admin3'] as const) {
      const r = await revisar(tipo, c.id, { dictamen: 'recomendada' }, rol);
      expect([r.statusCode, r.json()], rol).toEqual([404, { error: 'No se encontró la solicitud.' }]);
    }
    for (const rol of ['jefe', 'ing'] as const) expect((await revisar(tipo, c.id, { dictamen: 'recomendada' }, rol)).statusCode, rol).toBe(403);
    expect((await env.post(`${ruta(tipo)}/${c.id}/revisar`, { dictamen: 'recomendada' }, c.token)).statusCode).toBe(403);
    expect((await env.post(`${ruta(tipo)}/${c.id}/revisar`, { dictamen: 'recomendada' })).statusCode).toBe(401);
    // El encargado sigue sin poder resolver.
    expect((await env.post(`${ruta(tipo)}/${c.id}/resolver`, { decision: 'aprobada', motivo: 'x' }, quien('admin2').token)).statusCode).toBe(403);
    expect(await deLista(tipo, c.id, quien('jefe').token)).toMatchObject({ estado: 'pendiente', revision: null });
  });

  it('una sola revisión por solicitud, también con dos peticiones a la vez', async () => {
    const c = await pendiente(tipo);
    const rs = await Promise.all([revisar(tipo, c.id, { dictamen: 'recomendada' }), revisar(tipo, c.id, { dictamen: 'no_recomendada', motivo: 'No cumple' })]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const r = await revisar(tipo, c.id, { dictamen: 'recomendada' });
    expect([r.statusCode, r.json()]).toEqual([409, { error: 'La solicitud ya tiene la revisión del encargado.' }]);
    expect((await enBitacora(c.folio)).filter((f) => f.tipo === 'revision')).toHaveLength(1);
  });

  it('dictamen desconocido, motivo largo y campos de más son 400', async () => {
    const c = await pendiente(tipo);
    expect((await revisar(tipo, c.id, { dictamen: 'aprobada' })).json()).toEqual({ error: 'Dictamen no válido.' });
    expect((await revisar(tipo, c.id, { dictamen: 'recomendada', motivo: 'x'.repeat(501) })).json()).toEqual({ error: 'El motivo no puede exceder 500 caracteres.' });
    expect((await revisar(tipo, c.id, { dictamen: 'recomendada', usuarioId: randomUUID() })).statusCode).toBe(400);
    expect((await revisar(tipo, c.id, {})).statusCode).toBe(400);
  });

  it('pide el código del segundo factor', async () => {
    const c = await pendiente(tipo);
    const otro = await env.crearUsuario('admin2');
    const token = await env.entrar(otro);
    const sin = await env.post(`${ruta(tipo)}/${c.id}/revisar`, { dictamen: 'recomendada' }, token);
    expect(sin.statusCode).toBe(403);
    expect(sin.json()).toMatchObject({ codigo: 'confirmar_firma' });
    expect(await deLista(tipo, c.id, quien('jefe').token)).toMatchObject({ revision: null });
    const con = await env.conReloj(() => env.post(`${ruta(tipo)}/${c.id}/revisar`, { dictamen: 'recomendada', codigoTotp: env.codigo(otro) }, token));
    expect(con.statusCode, con.body).toBe(200);
  });

  it('el jefe no decide sin enterarse de una revisión que llegó mientras tenía abierta la solicitud', async () => {
    const c = await pendiente(tipo);
    expect((await revisar(tipo, c.id, { dictamen: 'no_recomendada', motivo: 'Falta la ficha' })).statusCode).toBe(200);
    const decidir = (vista: boolean) => env.post(`${ruta(tipo)}/${c.id}/resolver`, { decision: 'aprobada', motivo: 'x', revisionVista: vista }, quien('jefe').token);
    const r = await decidir(false);
    expect([r.statusCode, r.json()]).toEqual([409, { error: 'El encargado acaba de enviar su revisión. Léela antes de decidir.' }]);
    expect(await deLista(tipo, c.id, quien('jefe').token)).toMatchObject({ estado: 'pendiente' });
    expect((await decidir(true)).statusCode).toBe(200);
    // Sin revisión, decir que no se vio ninguna no estorba.
    const sin = await pendiente(tipo);
    expect((await env.post(`${ruta(tipo)}/${sin.id}/resolver`, { decision: 'rechazada', motivo: 'x', revisionVista: false }, quien('jefe').token)).statusCode).toBe(200);
  });

  it('la empresa no ve la revisión: ni en su lista, ni en su historial, ni al resolverse', async () => {
    const c = await pendiente(tipo);
    const secreto = `Observación interna ${randomUUID()}`;
    expect((await revisar(tipo, c.id, { dictamen: 'no_recomendada', motivo: secreto })).statusCode).toBe(200);
    expect((await resolver(tipo, c.id)).statusCode).toBe(200);
    const sinRevisar = await pendiente(tipo);
    expect((await resolver(tipo, sinRevisar.id)).statusCode).toBe(200);
    expect(await deLista(tipo, c.id, c.token)).toMatchObject({ estado: 'aprobada', revision: null });
    for (const x of [c, sinRevisar]) {
      const historial = await env.get(`/historial/empresas/${x.e.empresaId}?limite=100`, x.token);
      expect(historial.statusCode, historial.body).toBe(200);
      expect(historial.body).toContain(x.folio);
      expect(historial.body).not.toContain(secreto);
      expect(historial.body).not.toContain('encargado');
      expect(historial.body).not.toContain('"revision"');
    }
    // El personal sí la encuentra en el historial de esa empresa.
    expect((await env.get(`/historial/empresas/${c.e.empresaId}?limite=100`, quien('jefe').token)).body).toContain(secreto);
    expect((await env.get('/bitacora?tipo=revision&limite=100', quien('admin2').token)).body).toContain(secreto);
    expect((await env.get('/bitacora?tipo=revision&limite=100', quien('admin1').token)).body).not.toContain(secreto);
  });

  it('una solicitud cancelada ya no se revisa', async () => {
    const c = await pendiente(tipo);
    expect((await env.post(`${ruta(tipo)}/${c.id}/cancelar`, {}, c.token)).statusCode).toBe(200);
    expect((await revisar(tipo, c.id, { dictamen: 'recomendada' })).json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
  });
});

it('un registro con el plazo cumplido ya no se revisa', async () => {
  const c = await pendiente('registro');
  await dbComo('super').transaction().execute(async (trx) => {
    await sql`set local session_replication_role = replica`.execute(trx);
    await sql`update utoh.solicitudes_registro set creada_en = now() - interval '6 days', vence_en = now() - interval '1 day' where id = ${c.id}::uuid`.execute(trx);
  });
  const r = await revisar('registro', c.id, { dictamen: 'recomendada' });
  expect([r.statusCode, r.json()]).toEqual([409, { error: 'La solicitud ya venció.' }]);
});

describe('utoh.revisiones en la base', () => {
  let c: Caso;
  beforeAll(async () => {
    c = await pendiente('importacion');
  });

  const REVERTIR = new Error('revertir');
  async function como(ctx: Contexto, fn: (trx: Transaction<BD>) => Promise<void>, rol: 'app' | 'lectura' | 'dueno' = 'app'): Promise<void> {
    await conContexto(dbComo(rol), ctx, async (trx) => {
      await fn(trx);
      throw REVERTIR;
    }).catch((error: unknown) => {
      if (error !== REVERTIR) throw error;
    });
  }
  const ctxDe = (rol: Personal, extra: Partial<Contexto> = {}): Contexto =>
    ({ rol, usuarioId: quien(rol).u.id, empresaId: null, apartado: rol.startsWith('admin') ? (rol.slice(5) as '1') : null, ...extra });
  const ctxEmpresa = (): Contexto => ({ rol: 'empresa', usuarioId: c.e.id, empresaId: c.e.empresaId, apartado: null });
  const alta = (d: { objeto?: string; usuario?: string; dictamen?: string; motivo?: string | null } = {}) =>
    sql`insert into utoh.revisiones (tipo_objeto, objeto_id, dictamen, motivo, usuario_id, confirmado_mfa_en)
      values ('importacion', ${d.objeto ?? c.id}::uuid, ${d.dictamen ?? 'recomendada'}, ${d.motivo ?? null}, ${d.usuario ?? quien('admin2').u.id}::uuid, now())`;

  it('solo agrega el encargado del apartado, a su nombre, y la base completa lo demás', async () => {
    await como(ctxDe('admin2'), async (trx) => {
      await alta().execute(trx);
      const { rows } = await sql`select usuario_nombre, empresa_id, apartado from utoh.revisiones where objeto_id = ${c.id}::uuid`.execute(trx);
      expect(rows).toEqual([{ usuario_nombre: quien('admin2').u.usuario, empresa_id: c.e.empresaId, apartado: '2' }]);
      await falla(trx, '23505', alta(), 'revisiones_unica');
    });
    // A nombre de otro, en otro apartado, con un rol que no revisa o con el apartado de otro.
    await como(ctxDe('admin2'), async (trx) => falla(trx, '42501', alta({ usuario: quien('jefe').u.id })));
    await como(ctxDe('admin1'), async (trx) => falla(trx, '42501', alta({ usuario: quien('admin1').u.id })));
    await como(ctxDe('admin1', { apartado: '2' }), async (trx) => falla(trx, '42501', alta({ usuario: quien('admin1').u.id })));
    // Un usuario que no es encargado del apartado 2, aunque el contexto lo diga.
    await como(ctxDe('admin2', { usuarioId: quien('admin1').u.id }), async (trx) => falla(trx, '42501', alta({ usuario: quien('admin1').u.id })));
    await como(ctxDe('jefe'), async (trx) => falla(trx, '42501', alta({ usuario: quien('jefe').u.id })));
    await como(ctxDe('ing'), async (trx) => falla(trx, '42501', alta({ usuario: quien('ing').u.id })));
    await como(ctxEmpresa(), async (trx) => falla(trx, '42501', alta({ usuario: c.e.id })));
    await como(SISTEMA, async (trx) => falla(trx, '42501', alta()));
    await como(ctxDe('admin2'), async (trx) => {
      await falla(trx, '42501', alta({ objeto: randomUUID() }));
      await falla(trx, '23514', alta({ dictamen: 'aprobada' }), 'revisiones_dictamen_valido');
      await falla(trx, '23514', alta({ dictamen: 'no_recomendada' }), 'revisiones_motivo_obligatorio');
      await falla(trx, '23514', alta({ dictamen: 'no_recomendada', motivo: '  ' }), 'revisiones_motivo_valido');
      // Lo que fija el disparador no se puede mandar.
      await falla(trx, '42501', sql`insert into utoh.revisiones (tipo_objeto, objeto_id, dictamen, usuario_id, confirmado_mfa_en, apartado)
        values ('importacion', ${c.id}::uuid, 'recomendada', ${quien('admin2').u.id}::uuid, now(), '2')`);
    });
  });

  it('no se cambia ni se borra, ni siquiera el dueño', async () => {
    const x = await pendiente('importacion');
    expect((await revisar('importacion', x.id, { dictamen: 'recomendada' })).statusCode).toBe(200);
    await como(ctxDe('admin2'), async (trx) => {
      await falla(trx, '42501', sql`update utoh.revisiones set dictamen = 'no_recomendada', motivo = 'x' where objeto_id = ${x.id}::uuid`);
      await falla(trx, '42501', sql`delete from utoh.revisiones where objeto_id = ${x.id}::uuid`);
    });
    await como(SISTEMA, async (trx) => {
      await falla(trx, '23514', sql`update utoh.revisiones set motivo = 'x' where objeto_id = ${x.id}::uuid`);
      await falla(trx, '23514', sql`delete from utoh.revisiones where objeto_id = ${x.id}::uuid`);
      await falla(trx, '23514', sql`truncate utoh.revisiones`);
    }, 'dueno');
    const ve = async (ctx: Contexto, rol: 'app' | 'lectura' = 'app'): Promise<number> => {
      let n = -1;
      await como(ctx, async (trx) => {
        n = (await sql`select 1 from utoh.revisiones where objeto_id = ${x.id}::uuid`.execute(trx)).rows.length;
      }, rol);
      return n;
    };
    expect([await ve(ctxDe('jefe')), await ve(ctxDe('jefe'), 'lectura'), await ve(ctxDe('admin2')), await ve(ctxDe('ing'))]).toEqual([1, 1, 1, 1]);
    const dueña: Contexto = { rol: 'empresa', usuarioId: x.e.id, empresaId: x.e.empresaId, apartado: null };
    expect([await ve(ctxDe('admin1')), await ve(ctxDe('admin1', { apartado: '2' })), await ve(dueña)]).toEqual([0, 0, 0]);
  });

  it('el candado solo responde al encargado del apartado y no abre un cambio de la solicitud', async () => {
    const filas = async (ctx: Contexto): Promise<number> => {
      let n = -1;
      await como(ctx, async (trx) => {
        n = (await sql`select * from utoh.revision_bloquear('importacion', ${c.id}::uuid)`.execute(trx)).rows.length;
      });
      return n;
    };
    expect([await filas(ctxDe('admin2')), await filas(ctxDe('admin1')), await filas(ctxDe('jefe')), await filas(ctxEmpresa())]).toEqual([1, 0, 0, 0]);
    await como(ctxDe('admin2'), async (trx) => {
      const r = await sql`update utoh.importaciones set estado = 'aprobada' where id = ${c.id}::uuid returning id`.execute(trx);
      expect(r.rows).toEqual([]);
      expect((await sql`select * from utoh.revision_bloquear('otro', ${c.id}::uuid)`.execute(trx)).rows).toEqual([]);
    });
    await como(ctxDe('admin2'), async (trx) => falla(trx, '42501', sql`select * from utoh.revision_bloquear('importacion', ${c.id}::uuid)`), 'lectura');
  });
});
