import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearSesion, cerrarSesionesConReintento, huellaCredencial, leerSesion } from '../src/auth/sesiones.js';
import { conContexto } from '../src/db/contexto.js';
import { verificarCadenas } from '../src/modulos/herramientas/servicio.js';
import { COOKIE, hex, montarEntorno, NO_PERMISO, PASS, type Entorno, type Usuario } from './ayuda-importaciones.js';
import { dbComo } from './ayuda.js';

const NO_ENCONTRADO = 'No se encontró el usuario.';
const TEMPORAL = /^[A-Za-z0-9_-]{16}$/;
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

type Rol = 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing' | 'empresa';

const CONFIRMAR = 'Confirma la firma con tu código del segundo factor.';
const CODIGO_MAL = 'Código incorrecto.';

/** Con confirmado, el personal abre la ventana de 5 minutos (/auth/confirmar) y su token ya es el rotado. */
async function nuevo(rol: Rol, confirmado = true): Promise<{ u: Usuario; token: string }> {
  const u = rol === 'empresa' ? await env.empresaActiva() : await env.crearUsuario(rol);
  const token = await env.entrar(u);
  if (!confirmado || !u.secreto) return { u, token };
  const r = await env.conReloj(() => env.post('/auth/confirmar', { codigoTotp: env.codigo(u) }, token));
  expect(r.statusCode).toBe(200);
  return { u, token: r.cookies.find((c) => c.name === COOKIE)!.value };
}

const restablecerContrasena = (id: string, token: string) => env.post(`/herramientas/usuarios/${id}/restablecer-contrasena`, {}, token);
const restablecerTotp = (id: string, token: string) => env.post(`/herramientas/usuarios/${id}/restablecer-totp`, {}, token);

interface FilaUsuario {
  hash_contrasena: string;
  debe_cambiar_contrasena: boolean;
}
const filaDe = async (id: string): Promise<FilaUsuario> =>
  (await env.consulta<FilaUsuario>(sql`select hash_contrasena, debe_cambiar_contrasena from utoh.usuarios where id = ${id}::uuid`))[0]!;
const tieneTotp = async (id: string): Promise<boolean> =>
  (await env.consulta(sql`select 1 from utoh.mfa_totp where usuario_id = ${id}::uuid`)).length > 0;
const seguridadDe = (id: string) =>
  env.consulta<{ accion: string; usuario_id: string | null; empresa_id: string | null; detalle: Record<string, string> }>(
    sql`select accion, usuario_id, empresa_id, detalle from utoh.bitacora
      where tipo = 'seguridad' and detalle ->> 'objetivoId' = ${id} order by n`,
  );

describe('POST /herramientas/usuarios/:id/restablecer-contrasena: matriz del spec §7', () => {
  const casos: [Rol, Rol, number][] = [
    ['ing', 'empresa', 200],
    ['ing', 'admin1', 200],
    ['ing', 'ing', 403],
    ['ing', 'jefe', 403],
    ['jefe', 'ing', 200],
    ['jefe', 'admin2', 200],
    ['jefe', 'jefe', 403],
    ['jefe', 'empresa', 403],
    ['admin1', 'empresa', 403],
    ['admin3', 'admin3', 403],
    ['empresa', 'empresa', 403],
  ];
  for (const [actor, objetivo, estado] of casos) {
    it(`${actor} -> ${objetivo}: ${estado}`, async () => {
      const a = await nuevo(actor);
      const o = objetivo === actor ? a.u : (await nuevo(objetivo)).u;
      const antes = await filaDe(o.id);
      const r = await restablecerContrasena(o.id, a.token);
      expect(r.statusCode).toBe(estado);
      const despues = await filaDe(o.id);
      if (estado === 200) {
        expect(despues.hash_contrasena).not.toBe(antes.hash_contrasena);
      } else {
        expect(r.json()).toEqual({ error: NO_PERMISO });
        expect(despues).toEqual(antes);
      }
    });
  }

  it('sin sesión es 401, un id que no es uuid es 400 y uno inexistente es 404', async () => {
    const { token } = await nuevo('ing');
    expect((await restablecerContrasena(randomUUID(), '')).statusCode).toBe(401);
    expect((await restablecerContrasena('no-es-uuid', token)).statusCode).toBe(400);
    const r = await restablecerContrasena(randomUUID(), token);
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain(NO_ENCONTRADO);
  });
});

describe('confirmación con el segundo factor en los restablecimientos', () => {
  it('sin código y sin ventana: 403 y no cambia nada', async () => {
    const ing = await nuevo('ing', false);
    const { u: admin } = await nuevo('admin1');
    const antes = await filaDe(admin.id);
    for (const ruta of ['restablecer-contrasena', 'restablecer-totp']) {
      const r = await env.post(`/herramientas/usuarios/${admin.id}/${ruta}`, {}, ing.token);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: CONFIRMAR, codigo: 'confirmar_firma' });
    }
    expect(await filaDe(admin.id)).toEqual(antes);
    expect(await tieneTotp(admin.id)).toBe(true);
  });

  it('con un código incorrecto: 400 y no cambia nada', async () => {
    const ing = await nuevo('ing', false);
    const { u: admin } = await nuevo('admin2');
    const antes = await filaDe(admin.id);
    const r = await env.post(`/herramientas/usuarios/${admin.id}/restablecer-contrasena`, { codigoTotp: '000000' }, ing.token);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: CODIGO_MAL });
    expect(await filaDe(admin.id)).toEqual(antes);
  });

  it('con un código válido restablece, abre la ventana y la respuesta no se guarda en caché', async () => {
    const ing = await nuevo('ing', false);
    const admin = await nuevo('admin3');
    const r = await env.conReloj(() => env.post(`/herramientas/usuarios/${admin.u.id}/restablecer-contrasena`, { codigoTotp: env.codigo(ing.u) }, ing.token));
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const rotado = r.cookies.find((c) => c.name === COOKIE)!.value;
    // La ventana quedó abierta en la sesión rotada: el siguiente restablecimiento no pide código.
    const otro = await nuevo('admin1');
    expect((await restablecerTotp(otro.u.id, rotado)).statusCode).toBe(200);
  });

  it('un restablecimiento prohibido con un código válido da 403 y no gasta el código', async () => {
    const ing = await nuevo('ing', false);
    const jefe = await nuevo('jefe');
    const admin = await nuevo('admin1');
    const codigo = env.codigo(ing.u);
    const prohibido = await env.conReloj(() => env.post(`/herramientas/usuarios/${jefe.u.id}/restablecer-totp`, { codigoTotp: codigo }, ing.token));
    expect(prohibido.statusCode).toBe(403);
    expect(prohibido.json()).toEqual({ error: NO_PERMISO });
    // El mismo código sigue sirviendo.
    const ok = await env.conReloj(() => env.post(`/herramientas/usuarios/${admin.u.id}/restablecer-totp`, { codigoTotp: codigo }, ing.token));
    expect(ok.statusCode).toBe(200);
    expect(await tieneTotp(admin.u.id)).toBe(false);
    // Un usuario inexistente tampoco gasta código.
    const otro = await nuevo('ing', false);
    const codigo2 = env.codigo(otro.u);
    const nada = await env.conReloj(() => env.post(`/herramientas/usuarios/${randomUUID()}/restablecer-totp`, { codigoTotp: codigo2 }, otro.token));
    expect(nada.statusCode).toBe(404);
    const admin2 = await nuevo('admin2');
    expect((await env.conReloj(() => env.post(`/herramientas/usuarios/${admin2.u.id}/restablecer-totp`, { codigoTotp: codigo2 }, otro.token))).statusCode).toBe(200);
  });

  it('un campo de más en el cuerpo es 400', async () => {
    const ing = await nuevo('ing');
    const { u } = await nuevo('admin1');
    expect((await env.post(`/herramientas/usuarios/${u.id}/restablecer-totp`, { otro: 1 }, ing.token)).statusCode).toBe(400);
  });
});

describe('restablecer contraseña: efectos', () => {
  it('devuelve una temporal de 16 caracteres base64url una sola vez, fija el cambio obligatorio y registra seguridad', async () => {
    const ing = await nuevo('ing');
    const { u: admin } = await nuevo('admin1');
    const antes = await filaDe(admin.id);

    const r = await restablecerContrasena(admin.id, ing.token);
    expect(r.statusCode).toBe(200);
    const cuerpo = r.json<{ temporal: string }>();
    expect(Object.keys(cuerpo)).toEqual(['temporal']);
    expect(cuerpo.temporal).toMatch(TEMPORAL);

    const despues = await filaDe(admin.id);
    expect(despues.hash_contrasena).not.toBe(antes.hash_contrasena);
    expect(despues.debe_cambiar_contrasena).toBe(true);
    expect(despues.hash_contrasena).not.toContain(cuerpo.temporal);

    const filas = await seguridadDe(admin.id);
    expect(filas).toHaveLength(1);
    expect(filas[0]!.usuario_id).toBe(ing.u.id);
    expect(filas[0]!.accion).toContain(admin.usuario);
    expect(JSON.stringify(filas)).not.toContain(cuerpo.temporal);

    // Dos restablecimientos no repiten la temporal.
    const otra = (await restablecerContrasena(admin.id, ing.token)).json<{ temporal: string }>();
    expect(otra.temporal).not.toBe(cuerpo.temporal);
  });

  it('la sesión vieja da 401 y entrar con la temporal deja la sesión en cambiar_contrasena (Review Focus 3)', async () => {
    const ing = await nuevo('ing');
    const admin = await nuevo('admin2');
    expect((await env.get('/auth/yo', admin.token)).statusCode).toBe(200);

    const { temporal } = (await restablecerContrasena(admin.u.id, ing.token)).json<{ temporal: string }>();

    const vieja = await env.get('/auth/yo', admin.token);
    expect(vieja.statusCode).toBe(401);
    expect(await leerSesion(env.redis, admin.token)).toBeNull();

    expect((await env.post('/auth/entrar', { usuario: admin.u.usuario, contrasena: PASS })).statusCode).toBe(401);
    const entrada = await env.post('/auth/entrar', { usuario: admin.u.usuario, contrasena: temporal });
    expect(entrada.statusCode).toBe(200);
    expect(entrada.json<{ estado: string }>().estado).toBe('cambiar_contrasena');
  });

  it('aunque la purga de Redis no haya ocurrido, una sesión con la huella vieja da 401', async () => {
    const ing = await nuevo('ing');
    const admin = await nuevo('admin3');
    const viejo = await filaDe(admin.u.id);
    await restablecerContrasena(admin.u.id, ing.token);
    // Se vuelve a escribir la sesión como si la purga hubiera fallado.
    const token = await crearSesion(env.redis, {
      usuarioId: admin.u.id,
      rol: 'admin3',
      empresaId: null,
      estado: 'completa',
      huella: huellaCredencial(viejo.hash_contrasena, true),
    });
    expect(await leerSesion(env.redis, token)).not.toBeNull();
    const r = await env.get('/auth/yo', token);
    expect(r.statusCode).toBe(401);
    expect(await leerSesion(env.redis, token)).toBeNull();
  });

  it('el jefe restablece al ing y el ing ya no entra con su contraseña ni sigue con su sesión', async () => {
    const jefe = await nuevo('jefe');
    const ing = await nuevo('ing');
    const r = await restablecerContrasena(ing.u.id, jefe.token);
    expect(r.statusCode).toBe(200);
    expect((await env.get('/auth/yo', ing.token)).statusCode).toBe(401);
    const entrada = await env.post('/auth/entrar', { usuario: ing.u.usuario, contrasena: r.json<{ temporal: string }>().temporal });
    expect(entrada.json<{ estado: string }>().estado).toBe('cambiar_contrasena');
  });

  it('con TOTP, tras cambiar la contraseña temporal sigue el código (comportamiento actual de /auth/contrasena)', async () => {
    const ing = await nuevo('ing');
    const admin = await nuevo('admin1');
    const { temporal } = (await restablecerContrasena(admin.u.id, ing.token)).json<{ temporal: string }>();
    const entrada = await env.post('/auth/entrar', { usuario: admin.u.usuario, contrasena: temporal });
    const token = entrada.cookies.find((c) => c.name === COOKIE)!.value;
    const nueva = `nueva ${hex(6)} contraseña larga`;
    const cambio = await env.post('/auth/contrasena', { contrasenaActual: temporal, contrasenaNueva: nueva }, token);
    expect(cambio.statusCode).toBe(200);
    expect(cambio.json<{ estado: string }>().estado).toBe('falta_totp');
  });
});

describe('POST /herramientas/usuarios/:id/restablecer-totp', () => {
  it('borra el TOTP, cierra las sesiones, deja la contraseña y registra seguridad', async () => {
    const ing = await nuevo('ing');
    const admin = await nuevo('admin1');
    expect(await tieneTotp(admin.u.id)).toBe(true);
    const antes = await filaDe(admin.u.id);

    const r = await restablecerTotp(admin.u.id, ing.token);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, sesionesCerradas: true });
    expect(await tieneTotp(admin.u.id)).toBe(false);
    expect(await filaDe(admin.u.id)).toEqual(antes);
    expect(await leerSesion(env.redis, admin.token)).toBeNull();
    expect((await env.get('/auth/yo', admin.token)).statusCode).toBe(401);

    const filas = await seguridadDe(admin.u.id);
    expect(filas).toHaveLength(1);
    expect(filas[0]!.accion).toContain(admin.u.usuario);

    // Al volver a entrar, el personal sin TOTP debe inscribirlo.
    const entrada = await env.post('/auth/entrar', { usuario: admin.u.usuario, contrasena: PASS });
    expect(entrada.json<{ estado: string }>().estado).toBe('inscribir_totp');
  });

  it('misma matriz: ing->ing, ing->jefe, jefe->jefe y admin->empresa dan 403 y no tocan nada', async () => {
    const ing = await nuevo('ing');
    const jefe = await nuevo('jefe');
    const ing2 = await nuevo('ing');
    const admin = await nuevo('admin2');
    const empresa = await nuevo('empresa');
    for (const [token, objetivo] of [[ing.token, ing2.u], [ing.token, jefe.u], [jefe.token, jefe.u], [admin.token, empresa.u]] as const) {
      const r = await restablecerTotp(objetivo.id, token);
      expect(r.statusCode).toBe(403);
      expect(r.body).toContain(NO_PERMISO);
    }
    expect(await tieneTotp(jefe.u.id)).toBe(true);
    expect(await tieneTotp(ing2.u.id)).toBe(true);
  });

  it('ing -> empresa y jefe -> ing funcionan; jefe -> empresa no', async () => {
    const ing = await nuevo('ing');
    const jefe = await nuevo('jefe');
    const empresa = await nuevo('empresa');
    const ing2 = await nuevo('ing');
    expect((await restablecerTotp(empresa.u.id, ing.token)).statusCode).toBe(200);
    expect((await restablecerTotp(ing2.u.id, jefe.token)).statusCode).toBe(200);
    expect(await tieneTotp(ing2.u.id)).toBe(false);
    expect((await restablecerTotp(empresa.u.id, jefe.token)).statusCode).toBe(403);
  });

  it('404 para un usuario inexistente', async () => {
    const { token } = await nuevo('ing');
    expect((await restablecerTotp(randomUUID(), token)).statusCode).toBe(404);
  });
});

describe('cerrarSesionesConReintento', () => {
  it('reintenta si Redis falla una vez y no avisa', async () => {
    const u = await env.crearUsuario('admin1');
    const token = await env.entrar(u);
    let fallos = 1;
    const falible = new Proxy(env.redis, {
      get(destino, propiedad, receptor) {
        if (propiedad === 'eval' && fallos > 0) {
          fallos -= 1;
          return () => Promise.reject(new Error('Redis caído'));
        }
        return Reflect.get(destino, propiedad, receptor) as unknown;
      },
    });
    let avisos = 0;
    await cerrarSesionesConReintento(falible, u.id, () => (avisos += 1));
    expect(avisos).toBe(0);
    expect(await leerSesion(env.redis, token)).toBeNull();
  });

  it('si siguen los fallos avisa una vez (purga_fallida) y no lanza', async () => {
    const siempreFalla = new Proxy(env.redis, {
      get(destino, propiedad, receptor) {
        if (propiedad === 'eval') return () => Promise.reject(new Error('Redis caído'));
        return Reflect.get(destino, propiedad, receptor) as unknown;
      },
    });
    let avisos = 0;
    await expect(cerrarSesionesConReintento(siempreFalla, randomUUID(), () => (avisos += 1))).resolves.toBe(false);
    expect(avisos).toBe(1);
  });
});

describe('POST /herramientas/cadenas/verificar', () => {
  it('con la base íntegra devuelve las tres cadenas sin problemas, solo al ing', async () => {
    const ing = await nuevo('ing');
    const r = await env.post('/herramientas/cadenas/verificar', {}, ing.token);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      tablas: [
        { tabla: 'bitacora', problemas: [] },
        { tabla: 'resoluciones', problemas: [] },
        { tabla: 'bajas', problemas: [] },
      ],
    });
    for (const rol of ['jefe', 'admin1', 'empresa'] as const) {
      const otro = await nuevo(rol);
      const x = await env.post('/herramientas/cadenas/verificar', {}, otro.token);
      expect(x.statusCode).toBe(403);
      expect(x.body).toContain(NO_PERMISO);
    }
    expect((await env.post('/herramientas/cadenas/verificar', {})).statusCode).toBe(401);
  });

  it('la verificación corre con un tiempo límite de 2 min solo en su transacción; lo demás sigue con 10 s', async () => {
    const app = dbComo('app');
    const ctxIng = { rol: 'ing', usuarioId: (await env.crearUsuario('ing')).id, empresaId: null, apartado: null } as const;
    const dentro = await conContexto(app, ctxIng, async (trx) => {
      await verificarCadenas(trx);
      return (await sql<{ statement_timeout: string }>`show statement_timeout`.execute(trx)).rows[0]?.statement_timeout;
    });
    expect(dentro).toBe('2min');
    const despues = await conContexto(app, ctxIng, async (trx) => (await sql<{ statement_timeout: string }>`show statement_timeout`.execute(trx)).rows[0]?.statement_timeout);
    expect(despues).toBe('10s');
  });

  it('informa la posición de una fila de bitácora alterada (la alteración se revierte con la transacción)', async () => {
    const revertir = new Error('revertir');
    const superDb = dbComo('super');
    let alterada: { n: number; id: string } | null = null;
    let informe: Awaited<ReturnType<typeof verificarCadenas>> | null = null;
    try {
      await conContexto(superDb, { rol: 'ing', usuarioId: null, empresaId: null, apartado: null }, async (trx) => {
        // La fila entra por la vía normal (con su hash) y luego se altera sin disparadores.
        await sql`insert into utoh.bitacora (usuario_id, tipo, accion, id_peticion) values (null, 'general', ${`Fila de prueba ${hex()}`}, ${`prueba-${hex()}`})`.execute(trx);
        const { rows } = await sql<{ n: string; id: string }>`select n::text as n, id from utoh.bitacora order by n desc limit 1`.execute(trx);
        alterada = { n: Number(rows[0]!.n), id: rows[0]!.id };
        await sql`set local session_replication_role = replica`.execute(trx);
        await sql`update utoh.bitacora set accion = 'Alterada' where id = ${alterada.id}::uuid`.execute(trx);
        await sql`set local session_replication_role = origin`.execute(trx);
        informe = await verificarCadenas(trx);
        throw revertir;
      });
    } catch (e) {
      if (e !== revertir) throw e;
    }
    expect(alterada).not.toBeNull();
    const a = alterada as unknown as { n: number; id: string };
    expect(informe).toEqual({
      tablas: [
        { tabla: 'bitacora', problemas: [{ n: a.n, id: a.id, problema: 'contenido' }] },
        { tabla: 'resoluciones', problemas: [] },
        { tabla: 'bajas', problemas: [] },
      ],
    });
    // Nada quedó alterado: la cadena real sigue íntegra.
    const ing = await nuevo('ing');
    const r = await env.post('/herramientas/cadenas/verificar', {}, ing.token);
    expect(r.json<{ tablas: { problemas: unknown[] }[] }>().tablas[0]!.problemas).toEqual([]);
  });
});

describe('GET /herramientas/usuarios', () => {
  interface Fila { id: string; usuario: string; rol: string; empresaNombre: string | null; activo: boolean }
  const listar = async (token: string) => env.get('/herramientas/usuarios', token);

  it('ing: incluye empresas y admins; no incluye al jefe, a otro ing ni a sí mismo', async () => {
    const ing = await nuevo('ing');
    const otroIng = await nuevo('ing');
    const jefe = await nuevo('jefe');
    const admin = await nuevo('admin2');
    const emp = await nuevo('empresa');
    const r = await listar(ing.token);
    expect(r.statusCode).toBe(200);
    const filas = r.json<Fila[]>();
    const ids = filas.map((f) => f.id);
    expect(ids).toContain(admin.u.id);
    expect(ids).toContain(emp.u.id);
    expect(ids).not.toContain(jefe.u.id);
    expect(ids).not.toContain(otroIng.u.id);
    expect(ids).not.toContain(ing.u.id);
    const fe = filas.find((f) => f.id === emp.u.id)!;
    expect(fe.empresaNombre).toEqual(expect.any(String));
    expect(fe.activo).toBe(true);
    expect(filas.find((f) => f.id === admin.u.id)!.empresaNombre).toBeNull();
  });

  it('jefe: incluye ing y admins; no incluye jefes ni empresas', async () => {
    const jefe = await nuevo('jefe');
    const otroJefe = await nuevo('jefe');
    const ing = await nuevo('ing');
    const admin = await nuevo('admin1');
    const emp = await nuevo('empresa');
    const ids = (await listar(jefe.token)).json<Fila[]>().map((f) => f.id);
    expect(ids).toContain(ing.u.id);
    expect(ids).toContain(admin.u.id);
    expect(ids).not.toContain(otroJefe.u.id);
    expect(ids).not.toContain(jefe.u.id);
    expect(ids).not.toContain(emp.u.id);
  });

  it('admin y empresa reciben 403, y ninguna fila trae hashes ni secretos', async () => {
    for (const rol of ['admin1', 'empresa'] as const) {
      const r = await listar((await nuevo(rol)).token);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    const r = await listar((await nuevo('ing')).token);
    expect(r.body).not.toMatch(/hash_contrasena|secreto_cifrado|\$argon2/);
    for (const f of r.json<Record<string, unknown>[]>()) expect(Object.keys(f).sort()).toEqual(['activo', 'empresaNombre', 'id', 'rol', 'usuario']);
  });
});

describe('restablecer el segundo factor cuando Redis no responde', () => {
  it('avisa que las sesiones abiertas no se pudieron cerrar', async () => {
    const ing = await nuevo('ing');
    const admin = await nuevo('admin1');
    const original = env.redis.eval.bind(env.redis) as (...a: unknown[]) => Promise<unknown>;
    // La API usa el mismo cliente que la prueba: solo falla la purga (un KEYS, el set de sesiones del usuario).
    env.redis.eval = ((...args: unknown[]) =>
      String(args[2]).includes(admin.u.id) ? Promise.reject(new Error('Redis caído')) : original(...args));
    try {
      const r = await restablecerTotp(admin.u.id, ing.token);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ ok: true, sesionesCerradas: false });
    } finally {
      env.redis.eval = original;
    }
    expect(await tieneTotp(admin.u.id)).toBe(false);
  });
});
