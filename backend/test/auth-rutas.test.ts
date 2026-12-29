import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as sesiones from '../src/auth/sesiones.js';
import { z } from 'zod';
import * as contrasenas from '../src/auth/contrasenas.js';
import { hashContrasena, verificarContrasena } from '../src/auth/contrasenas.js';
import { claveUsuario, crearSesion, hashToken, leerSesion } from '../src/auth/sesiones.js';
import { huellaCredencial } from '../src/auth/rutas.js';
import { codigoEn, generarSecreto, guardarSecreto, pasoActual } from '../src/auth/totp.js';
import { cargarConfigApi, type ConfigApi } from '../src/config/index.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador, type Cifrador } from '../src/cripto/cifrado.js';
import { conContexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { ruta } from '../src/http/ruta.js';
import { crearServidor } from '../src/http/servidor.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';

const ORIGEN = 'http://127.0.0.1:8080';
const COOKIE = '__Host-utoh_sesion';
const PASS = 'caballo correcto batería grapa';
const NUEVA = 'jirafa morada tormenta lenta';
const MIN = 60_000;
const MENSAJE_LOGIN = 'Usuario o contraseña incorrectos.';

let app: FastifyInstance;
let redis: Redis;
let config: ConfigApi;
let dueno: Kysely<BD>;
let cifrador: Cifrador;
let desfase = 0;
let log = '';
let contadorIp = 0;
let contadorUsuario = 0;

const flujoLog = new Writable({
  write(trozo, _codificacion, listo) {
    log += String(trozo);
    listo();
  },
});

// El limitador guarda estado en Redis entre corridas: cada corrida usa su propio bloque de IP.
const base = randomBytes(2);
const ip = (): string => {
  contadorIp += 1;
  return `${11 + (base[0]! % 200)}.${base[1]!}.${Math.floor(contadorIp / 250) % 250}.${contadorIp % 250}`;
};

interface UsuarioPrueba {
  id: string;
  usuario: string;
  empresaId: string | null;
  secreto: string | null;
}

async function crearUsuario(opc: { rol?: string; contrasena?: string; debeCambiar?: boolean; activo?: boolean; totp?: boolean } = {}): Promise<UsuarioPrueba> {
  const rol = opc.rol ?? 'empresa';
  contadorUsuario += 1;
  const usuario = `t6-${rol}-${contadorUsuario}-${randomBytes(3).toString('hex')}`;
  let empresaId: string | null = null;
  if (rol === 'empresa') {
    const { rows } = await sql<{ id: string }>`insert into utoh.empresas (nombre, rtn, estado)
      values (${`Empresa ${usuario}`}, ${`0501-1985-${String(contadorUsuario).padStart(6, '0')}`}, 'activa') returning id`.execute(dueno);
    empresaId = rows[0]!.id;
  }
  const hash = await hashContrasena(opc.contrasena ?? PASS);
  const id = randomUUID();
  await comoSistema(sql`insert into utoh.usuarios (id, usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
    values (${id}::uuid, ${usuario}, ${hash}, ${rol}, ${empresaId}, ${opc.activo ?? true}, ${rol !== 'empresa'}, ${opc.debeCambiar ?? false})`);
  let secreto: string | null = null;
  if (opc.totp) {
    secreto = generarSecreto();
    await conContexto(dueno, { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null }, (trx) => guardarSecreto(trx, cifrador, id, secreto!));
  }
  return { id, usuario, empresaId, secreto };
}

interface Json {
  estado: string;
  secreto: string;
  confirmadoMfaHasta: number;
}

const SISTEMA = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null } as const;

// Altas y bajas de prueba con el contexto sistema (la base solo deja crear jefes así).
const comoSistema = (consulta: ReturnType<typeof sql>): Promise<unknown> => conContexto(dueno, SISTEMA, (trx) => consulta.execute(trx));

const tokenDe = (r: { cookies: { name: string; value: string }[] }): string => r.cookies.find((c) => c.name === COOKIE)?.value ?? '';

async function post(url: string, cuerpo: unknown, token?: string, remoteAddress = ip()) {
  return app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
    payload: cuerpo as object,
    remoteAddress,
  });
}

async function get(url: string, token?: string) {
  return app.inject({ method: 'GET', url: `/api/v1${url}`, headers: token ? { cookie: `${COOKIE}=${token}` } : {} });
}

const entrar = (usuario: string, contrasena: string, remoteAddress?: string) => post('/auth/entrar', { usuario, contrasena }, undefined, remoteAddress);
// delta = pasos respecto al paso real actual (no al del reloj de la API, que puede ir adelantado).
const codigo = (secreto: string, delta = 0): string => codigoEn(secreto, pasoActual(new Date()) + delta);

async function bitacora(id: string) {
  const { rows } = await sql<{ tipo: string; accion: string; usuario_id: string; usuario_etiqueta: string; empresa_id: string | null; apartado: string | null }>`
    select tipo, accion, usuario_id, usuario_etiqueta, empresa_id, apartado from utoh.bitacora where usuario_id = ${id} order by n`.execute(dueno);
  return rows;
}

beforeAll(async () => {
  cargarEnv();
  config = cargarConfigApi({ ...process.env, ENTORNO: 'pruebas', DATABASE_URL_APP: urlPruebas('app'), ORIGENES_PERMITIDOS: ORIGEN });
  redis = crearRedis(config.redisUrl);
  dueno = dbComo('dueno');
  cifrador = crearCifrador(LLAVE_DATOS_PRUEBAS);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  app = await crearServidor({
    config,
    db: dbComo('app'),
    redis,
    cifrador,
    firmador: crearFirmadorLocal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
    reloj: () => new Date(Date.now() + desfase),
    flujoLog,
    registrarRutasExtra: (a) => {
      // Registra a propósito el cuerpo y los encabezados para comprobar que pino los redacta.
      ruta(a, {
        metodo: 'POST',
        url: '/prueba/registrar',
        capacidad: 'publica',
        cuerpo: z.looseObject({}),
        respuesta: z.object({ ok: z.boolean() }),
        manejar: (req) => {
          req.log.info({ body: req.body, headers: req.headers }, 'prueba de redacción');
          return Promise.resolve({ ok: true });
        },
      });
    },
  });
});

afterAll(async () => {
  await app.close();
  await redis.quit();
  await cerrarTodas();
});

describe('POST /auth/entrar', () => {
  it('usuario inexistente, contraseña equivocada e inactivo dan el mismo 401', async () => {
    const activo = await crearUsuario();
    const inactivo = await crearUsuario({ activo: false });
    const respuestas = [
      await entrar(`no-existe-${randomUUID()}`, PASS),
      await entrar(activo.usuario, 'otra frase distinta'),
      await entrar(inactivo.usuario, PASS),
    ];
    for (const r of respuestas) {
      expect(r.statusCode).toBe(401);
      expect(r.json()).toEqual({ error: MENSAJE_LOGIN });
    }
  });

  it('tras 5 fallos desde una IP, el 6.º intento con la contraseña correcta da 429 con Retry-After', async () => {
    const u = await crearUsuario();
    const origen = ip();
    for (let i = 0; i < 5; i++) expect((await entrar(u.usuario, 'incorrecta-' + i, origen)).statusCode).toBe(401);
    const r = await entrar(u.usuario, PASS, origen);
    expect(r.statusCode).toBe(429);
    expect(r.json()).toEqual({ error: 'Demasiados intentos. Intenta de nuevo más tarde.' });
    expect(r.headers['retry-after']).toBe('60');
    // El bloqueo es de la cuenta desde esa conexión: quien entra desde otra IP no queda fuera.
    expect((await entrar(u.usuario, PASS, ip())).statusCode).toBe(200);
  });

  it('el bloqueo por cuenta y conexión agrupa una IPv6 por su /64', async () => {
    const u = await crearUsuario();
    const red = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}`;
    for (let i = 1; i <= 5; i++) expect((await entrar(u.usuario, `mala-${i}-mala`, `${red}::${i}`)).statusCode).toBe(401);
    expect((await entrar(u.usuario, PASS, `${red}:aaaa:bbbb:cccc:dddd`)).statusCode).toBe(429);
    expect((await entrar(u.usuario, PASS, `2001:db8:${randomBytes(2).toString('hex')}:1::1`)).statusCode).toBe(200);
  });

  it('el usuario se normaliza (NFKC y minúsculas) para el límite, aunque la cuenta no exista', async () => {
    const origen = ip();
    const nombre = `nadie-${randomBytes(4).toString('hex')}`;
    const variantes = [nombre, nombre.toUpperCase(), nombre.normalize('NFKC').replace('n', '\uff4e'), `${nombre.slice(0, 2).toUpperCase()}${nombre.slice(2)}`, nombre];
    for (const v of variantes) expect((await entrar(v, 'x'.repeat(12), origen)).statusCode).toBe(401);
    expect((await entrar(nombre.toUpperCase(), 'x'.repeat(12), origen)).statusCode).toBe(429);
  });

  it('20 fallos de una IP repartidos entre usuarios bloquean también a un usuario correcto', async () => {
    const origen = ip();
    for (let i = 0; i < 20; i++) expect((await entrar(`nadie-${randomUUID()}`, 'x'.repeat(12), origen)).statusCode).toBe(401);
    const u = await crearUsuario();
    const r = await entrar(u.usuario, PASS, origen);
    expect(r.statusCode).toBe(429);
    expect(r.json()).toEqual({ error: 'Demasiados intentos. Intenta de nuevo más tarde.' });
    expect((await entrar(u.usuario, PASS, ip())).statusCode).toBe(200);
  });

  it('100 fallos de una cuenta en una hora, desde IP distintas, la bloquean desde cualquier conexión', async () => {
    const u = await crearUsuario();
    for (let lote = 0; lote < 5; lote++) {
      const r = await Promise.all(Array.from({ length: 20 }, (_x, i) => entrar(u.usuario, `mala-${lote}-${i}-mala`)));
      expect(r.map((x) => x.statusCode)).toEqual(Array.from({ length: 20 }, () => 401));
    }
    const r = await entrar(u.usuario, PASS);
    expect(r.statusCode).toBe(429);
    expect(r.json()).toEqual({ error: 'Demasiados intentos. Intenta de nuevo más tarde.' });
    expect(Number(r.headers['retry-after'])).toBe(900);
  });

  it('intentos simultáneos: solo se evalúan los que caben antes del bloqueo, aunque la contraseña correcta llegue después', async () => {
    const u = await crearUsuario();
    const origen = ip();
    const verificar = vi.spyOn(contrasenas, 'verificarContrasena');
    try {
      const r = await Promise.all(Array.from({ length: 30 }, (_x, i) => entrar(u.usuario, i === 19 ? PASS : `mala-${i}-mala`, origen)));
      const evaluadas = r.filter((x) => x.statusCode !== 429);
      expect(evaluadas.length).toBeLessThanOrEqual(5);
      expect(verificar.mock.calls.length).toBeLessThanOrEqual(5);
      expect(r[19]!.statusCode).toBe(429);
      for (const x of r.filter((y) => y.statusCode === 429)) expect(Number(x.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      verificar.mockRestore();
    }
    // Las 5 evaluadas fallaron: la cuenta queda bloqueada desde esa conexión.
    expect((await entrar(u.usuario, PASS, origen)).statusCode).toBe(429);
  });

  it('la clave de IP del limitador es HMAC-SHA256 hex de la IP', async () => {
    const origen = ip();
    await entrar(`nadie-${randomUUID()}`, PASS, origen);
    const hmac = createHmac('sha256', config.hmacIpSecreto).update(origen).digest('hex');
    expect(await redis.exists(`utoh:intentos:ip:${hmac}`)).toBe(1);
    expect(await redis.exists(`utoh:intentos:ip:${origen}`)).toBe(0);
  });

  it('una empresa sin TOTP queda en completa, registra la bitácora y la respuesta no lleva hash', async () => {
    const u = await crearUsuario();
    const r = await entrar(u.usuario, PASS);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ estado: 'completa', usuario: { id: u.id, usuario: u.usuario, rol: 'empresa', empresaId: u.empresaId } });
    expect(JSON.stringify(r.json()).toLowerCase()).not.toContain('hash');
    const [fila] = await bitacora(u.id);
    expect(fila).toMatchObject({ tipo: 'sesion', usuario_id: u.id, usuario_etiqueta: u.usuario, empresa_id: u.empresaId });
    const cookie = r.cookies.find((c) => c.name === COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    expect((await get('/auth/yo', tokenDe(r))).statusCode).toBe(200);
  });

  it('un fallo de contraseña no deja fila en la bitácora', async () => {
    const u = await crearUsuario();
    await entrar(u.usuario, 'incorrecta-incorrecta');
    expect(await bitacora(u.id)).toHaveLength(0);
  });

  it('rechaza campos de más y no acepta credenciales por la URL', async () => {
    expect((await post('/auth/entrar', { usuario: 'a', contrasena: 'b', extra: 1 })).statusCode).toBe(400);
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/entrar?usuario=a&contrasena=b', headers: { origin: ORIGEN }, payload: {} });
    expect(r.statusCode).toBe(400);
    expect((await get(`/auth/yo?token=${randomUUID()}`)).statusCode).toBe(401);
  });
});

describe('orden de estados', () => {
  it('ing con cambio pendiente y sin TOTP: cambiar_contrasena, inscribir_totp, completa, rotando la cookie', async () => {
    const u = await crearUsuario({ rol: 'ing', debeCambiar: true });
    const e = await entrar(u.usuario, PASS);
    expect(e.json<Json>().estado).toBe('cambiar_contrasena');
    const t1 = tokenDe(e);

    // /auth/totp solo acepta sesiones en falta_totp; inscribir y activar, inscribir_totp o completa.
    expect((await post('/auth/totp', { codigoTotp: '123456' }, t1)).statusCode).toBe(403);
    expect((await post('/auth/totp/inscribir', {}, t1)).statusCode).toBe(403);
    expect((await post('/auth/totp/activar', { codigoTotp: '123456' }, t1)).statusCode).toBe(403);

    const c = await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: NUEVA }, t1);
    expect(c.statusCode).toBe(200);
    expect(c.json<Json>().estado).toBe('inscribir_totp');
    const t2 = tokenDe(c);
    expect(t2).not.toBe('');
    expect(t2).not.toBe(t1);
    expect((await get('/auth/yo', t1)).statusCode).toBe(401);

    const i = await post('/auth/totp/inscribir', {}, t2);
    expect(i.statusCode).toBe(200);
    const { secreto, uri } = i.json<{ secreto: string; uri: string }>();
    expect(secreto).toMatch(/^[A-Z2-7]{32}$/);
    expect(uri).toContain(`secret=${secreto}`);
    expect(uri).toContain(encodeURIComponent(u.usuario));
    const t3 = tokenDe(i);
    expect(t3).not.toBe(t2);
    // El secreto pendiente no se guarda en claro en Redis.
    const crudo = await redis.hgetall(`utoh:sesion:${hashToken(t3)}`);
    expect(Object.values(crudo).some((v) => v.includes(secreto))).toBe(false);

    const mal = await post('/auth/totp/activar', { codigoTotp: '000000' }, t3);
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'Código incorrecto.' });

    const a = await post('/auth/totp/activar', { codigoTotp: codigo(secreto) }, t3);
    expect(a.statusCode).toBe(200);
    expect(a.json()).toEqual({ estado: 'completa', usuario: { id: u.id, usuario: u.usuario, rol: 'ing', empresaId: null } });
    const t4 = tokenDe(a);
    expect(t4).not.toBe(t3);
    expect((await get('/auth/yo', t4)).json<Json>().estado).toBe('completa');

    const acciones = (await bitacora(u.id)).map((f) => f.accion);
    expect(acciones.length).toBeGreaterThanOrEqual(2);
    expect((await bitacora(u.id)).every((f) => f.tipo === 'sesion' && f.usuario_etiqueta === u.usuario)).toBe(true);
  });

  it('admin con TOTP: falta_totp y luego completa; un código incorrecto da 400', async () => {
    const u = await crearUsuario({ rol: 'admin2', totp: true });
    const e = await entrar(u.usuario, PASS);
    expect(e.json<Json>().estado).toBe('falta_totp');
    const t1 = tokenDe(e);
    expect(await bitacora(u.id)).toHaveLength(0);

    const mal = await post('/auth/totp', { codigoTotp: '000000' }, t1);
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'Código incorrecto.' });

    const bueno = codigo(u.secreto!);
    const r = await post('/auth/totp', { codigoTotp: `${bueno.slice(0, 3)} ${bueno.slice(3)}` }, t1);
    expect(r.statusCode).toBe(200);
    expect(r.json<Json>().estado).toBe('completa');
    const t2 = tokenDe(r);
    expect(t2).not.toBe(t1);
    expect((await get('/auth/yo', t1)).statusCode).toBe(401);
    expect((await get('/auth/yo', t2)).statusCode).toBe(200);
    const filas = await bitacora(u.id);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ tipo: 'sesion', apartado: null });
  });

  it('un código TOTP ya usado no sirve de nuevo', async () => {
    const u = await crearUsuario({ rol: 'admin1', totp: true });
    const c = codigo(u.secreto!);
    const t1 = tokenDe(await entrar(u.usuario, PASS));
    expect((await post('/auth/totp', { codigoTotp: c }, t1)).statusCode).toBe(200);
    const t2 = tokenDe(await entrar(u.usuario, PASS));
    expect((await post('/auth/totp', { codigoTotp: c }, t2)).statusCode).toBe(400);
  });
});

describe('POST /auth/contrasena', () => {
  it('rechaza una contraseña común y una actual equivocada', async () => {
    const u = await crearUsuario();
    const t = tokenDe(await entrar(u.usuario, PASS));
    const comun = await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: 'contraseña123' }, t);
    expect(comun.statusCode).toBe(400);
    expect(comun.json()).toEqual({ error: 'Esa contraseña es demasiado común. Elige otra.' });
    const mal = await post('/auth/contrasena', { contrasenaActual: 'no es la actual', contrasenaNueva: NUEVA }, t);
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'La contraseña actual no es correcta.' });
  });

  it('contraseñas actuales simultáneas: solo se evalúan las que caben antes del bloqueo', async () => {
    const u = await crearUsuario();
    const t = tokenDe(await entrar(u.usuario, PASS));
    const r = await Promise.all(Array.from({ length: 12 }, (_x, i) => post('/auth/contrasena', { contrasenaActual: `no es la actual ${i}`, contrasenaNueva: NUEVA }, t)));
    const estados = r.map((x) => x.statusCode);
    expect(estados.filter((e) => e === 400).length).toBeLessThanOrEqual(5);
    expect(estados.every((e) => e === 400 || e === 429)).toBe(true);
    const correcta = await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: NUEVA }, t);
    expect(correcta.statusCode).toBe(429);
    expect(Number(correcta.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('al cambiarla cierra las demás sesiones, conserva la actual y deja la nueva contraseña', async () => {
    const u = await crearUsuario({ debeCambiar: true });
    const otra = tokenDe(await entrar(u.usuario, PASS));
    const propia = tokenDe(await entrar(u.usuario, PASS));
    const r = await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: NUEVA }, propia);
    expect(r.statusCode).toBe(200);
    expect(r.json<Json>().estado).toBe('completa');
    const nueva = tokenDe(r);
    expect((await get('/auth/yo', otra)).statusCode).toBe(401);
    expect((await get('/auth/yo', propia)).statusCode).toBe(401);
    expect((await get('/auth/yo', nueva)).statusCode).toBe(200);
    expect(await redis.smembers(claveUsuario(u.id))).toEqual([hashToken(nueva)]);
    expect((await entrar(u.usuario, PASS)).statusCode).toBe(401);
    expect((await entrar(u.usuario, NUEVA)).statusCode).toBe(200);
    const { rows } = await sql<{ hash_contrasena: string; debe_cambiar_contrasena: boolean }>`select hash_contrasena, debe_cambiar_contrasena from utoh.usuarios where id = ${u.id}`.execute(dueno);
    expect(await verificarContrasena(rows[0]!.hash_contrasena, NUEVA)).toBe(true);
    expect(rows[0]!.debe_cambiar_contrasena).toBe(false);
    expect((await bitacora(u.id)).some((f) => f.tipo === 'sesion' && f.accion.toLowerCase().includes('contraseña'))).toBe(true);
  });
});

describe('segundo factor desde una sesión completa', () => {
  it('reinscribir exige el código vigente; sin él da 400', async () => {
    const u = await crearUsuario({ rol: 'admin3', totp: true });
    const c1 = codigo(u.secreto!);
    const t1 = tokenDe(await entrar(u.usuario, PASS));
    const t2 = tokenDe(await post('/auth/totp', { codigoTotp: c1 }, t1));
    const sin = await post('/auth/totp/inscribir', {}, t2);
    expect(sin.statusCode).toBe(400);
    expect(sin.json()).toEqual({ error: 'Confirma con tu código actual para cambiar el segundo factor.' });
    const mal = await post('/auth/totp/inscribir', { codigoTotp: '000000' }, t2);
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'Código incorrecto.' });

    desfase = 30_000; // el siguiente paso, que es mayor al ya usado y no pasa del reloj de la base
    try {
      const ok = await post('/auth/totp/inscribir', { codigoTotp: codigo(u.secreto!, 1) }, t2);
      expect(ok.statusCode).toBe(200);
      const { secreto } = ok.json<{ secreto: string }>();
      const t3 = tokenDe(ok);
      expect(secreto).not.toBe(u.secreto);
      // Reloj de la API dos pasos adelante: la base rechaza el paso futuro y el usuario ve 400, no 500.
      desfase = 60_000;
      const futuro = await post('/auth/totp/activar', { codigoTotp: codigo(secreto, 2) }, t3);
      expect(futuro.statusCode).toBe(400);
      expect(futuro.json()).toEqual({ error: 'Código incorrecto.' });
      desfase = 30_000;
      expect((await post('/auth/totp/activar', { codigoTotp: codigo(secreto, 1) }, t3)).statusCode).toBe(200);
    } finally {
      desfase = 0;
    }
  });

  it('una empresa sin TOTP lo inscribe y activa sin código previo', async () => {
    const u = await crearUsuario();
    const t = tokenDe(await entrar(u.usuario, PASS));
    const i = await post('/auth/totp/inscribir', {}, t);
    expect(i.statusCode).toBe(200);
    const a = await post('/auth/totp/activar', { codigoTotp: codigo(i.json<Json>().secreto) }, tokenDe(i));
    expect(a.statusCode).toBe(200);
    expect(a.json<Json>().estado).toBe('completa');
    // A partir de ahora la empresa debe pasar por el segundo factor.
    expect((await entrar(u.usuario, PASS)).json<Json>().estado).toBe('falta_totp');
  });

  it('una inscripción a medias no reemplaza el segundo factor que se activó después de empezarla', async () => {
    const u = await crearUsuario({ rol: 'admin2' });
    const ajena = await post('/auth/totp/inscribir', {}, tokenDe(await entrar(u.usuario, PASS)));
    const propio = generarSecreto();
    // El dueño activa el suyo mientras la otra sesión sigue abierta con su inscripción pendiente.
    await conContexto(dueno, SISTEMA, (trx) => guardarSecreto(trx, cifrador, u.id, propio));
    const r = await post('/auth/totp/activar', { codigoTotp: codigo(ajena.json<Json>().secreto) }, tokenDe(ajena));
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Tu segundo factor cambió mientras lo configurabas. Vuelve a empezar.' });
    const sesion = tokenDe(await entrar(u.usuario, PASS));
    expect((await post('/auth/totp', { codigoTotp: codigo(propio) }, sesion)).statusCode).toBe(200);
  });

  it('activar el segundo factor cierra las demás sesiones del usuario', async () => {
    const u = await crearUsuario({ rol: 'admin2' });
    const otra = tokenDe(await entrar(u.usuario, PASS));
    const mia = await post('/auth/totp/inscribir', {}, tokenDe(await entrar(u.usuario, PASS)));
    const r = await post('/auth/totp/activar', { codigoTotp: codigo(mia.json<Json>().secreto) }, tokenDe(mia));
    expect(r.statusCode, r.body).toBe(200);
    expect((await post('/auth/totp/inscribir', {}, otra)).statusCode).toBe(401);
    expect((await get('/auth/yo', tokenDe(r))).statusCode).toBe(200);
  });

  it('activar sin inscripción previa da 400', async () => {
    const u = await crearUsuario();
    const t = tokenDe(await entrar(u.usuario, PASS));
    expect((await post('/auth/totp/activar', { codigoTotp: '123456' }, t)).statusCode).toBe(400);
  });

  it('confirmar con un código correcto fija confirmadoMfaHasta a 5 minutos; con uno incorrecto da 400', async () => {
    const u = await crearUsuario({ rol: 'jefe', totp: true });
    const t1 = tokenDe(await entrar(u.usuario, PASS));
    const t2 = tokenDe(await post('/auth/totp', { codigoTotp: codigo(u.secreto!) }, t1));
    const mal = await post('/auth/confirmar', { codigoTotp: '000000' }, t2);
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'Código incorrecto.' });

    desfase = 30_000;
    try {
      const antes = Date.now() + desfase;
      const ok = await post('/auth/confirmar', { codigoTotp: codigo(u.secreto!, 1) }, t2);
      expect(ok.statusCode).toBe(200);
      const t3 = tokenDe(ok);
      const s = await leerSesion(redis, t3, () => Date.now() + desfase);
      expect(s?.confirmadoMfaHasta).toBeGreaterThanOrEqual(antes + 5 * MIN);
      expect(s?.confirmadoMfaHasta).toBeLessThanOrEqual(Date.now() + desfase + 5 * MIN);
      expect(ok.json<Json>().confirmadoMfaHasta).toBe(s?.confirmadoMfaHasta);
    } finally {
      desfase = 0;
    }
  });

  it('códigos simultáneos: solo se evalúan los que caben antes del bloqueo del segundo factor', async () => {
    const u = await crearUsuario({ rol: 'jefe', totp: true });
    const t1 = tokenDe(await entrar(u.usuario, PASS));
    const t2 = tokenDe(await post('/auth/totp', { codigoTotp: codigo(u.secreto!) }, t1));
    const r = await Promise.all(Array.from({ length: 12 }, () => post('/auth/confirmar', { codigoTotp: '000000' }, t2)));
    const estados = r.map((x) => x.statusCode);
    expect(estados.filter((e) => e === 400).length).toBeLessThanOrEqual(5);
    expect(estados.filter((e) => e === 429).length).toBeGreaterThanOrEqual(7);
    expect(estados.every((e) => e === 400 || e === 429)).toBe(true);
    // Los 5 fallos bloquean: ni el código correcto pasa.
    const correcto = await post('/auth/confirmar', { codigoTotp: codigo(u.secreto!) }, t2);
    expect(correcto.statusCode).toBe(429);
    expect(correcto.headers['retry-after']).toBe('60');
  });
});

describe('POST /auth/salir y GET /auth/yo', () => {
  it('salir invalida la cookie, la borra y deja bitácora', async () => {
    const u = await crearUsuario();
    const t = tokenDe(await entrar(u.usuario, PASS));
    const r = await post('/auth/salir', {}, t);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
    expect(r.cookies.find((c) => c.name === COOKIE)?.value).toBe('');
    expect((await get('/auth/yo', t)).statusCode).toBe(401);
    expect((await bitacora(u.id)).filter((f) => f.tipo === 'sesion')).toHaveLength(2);
  });

  it('yo devuelve el estado y el usuario, y sin cookie da 401', async () => {
    const u = await crearUsuario({ rol: 'admin1', totp: true });
    const t = tokenDe(await entrar(u.usuario, PASS));
    const r = await get('/auth/yo', t);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ estado: 'falta_totp', usuario: { id: u.id, usuario: u.usuario, rol: 'admin1', empresaId: null } });
    expect((await get('/auth/yo')).statusCode).toBe(401);
  });
});

describe('login contra restablecimiento (comprobar después de escribir)', () => {
  it('una sesión creada con la huella de una contraseña ya cambiada se borra y da 401', async () => {
    const u = await crearUsuario({ rol: 'admin2', totp: true });
    const { rows } = await sql<{ hash_contrasena: string }>`select hash_contrasena from utoh.usuarios where id = ${u.id}`.execute(dueno);
    const viejo = rows[0]!.hash_contrasena;
        const token = await crearSesion(redis, { usuarioId: u.id, rol: 'admin2', empresaId: null, estado: 'falta_totp', huella: huellaCredencial(viejo, true) });
    // El restablecimiento escribió la base, pero aún no purgó Redis.
    await sql`update utoh.usuarios set hash_contrasena = ${await hashContrasena(NUEVA)}, debe_cambiar_contrasena = true where id = ${u.id}`.execute(dueno);
    const r = await post('/auth/totp', { codigoTotp: codigo(u.secreto!) }, token);
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ error: 'Inicia sesión para continuar.' });
    expect(await redis.smembers(claveUsuario(u.id))).toEqual([]);
    expect(await leerSesion(redis, token)).toBeNull();
  });

  it('un usuario dado de baja a mitad del proceso también pierde la sesión', async () => {
    const u = await crearUsuario({ rol: 'admin2', totp: true });
    const { rows } = await sql<{ hash_contrasena: string }>`select hash_contrasena from utoh.usuarios where id = ${u.id}`.execute(dueno);
        const token = await crearSesion(redis, { usuarioId: u.id, rol: 'admin2', empresaId: null, estado: 'falta_totp', huella: huellaCredencial(rows[0]!.hash_contrasena, true) });
    await comoSistema(sql`update utoh.usuarios set activo = false where id = ${u.id}::uuid`);
    const r = await post('/auth/totp', { codigoTotp: codigo(u.secreto!) }, token);
    expect(r.statusCode).toBe(401);
    expect(await redis.smembers(claveUsuario(u.id))).toEqual([]);
  });
});

describe('la huella manda en cada petición', () => {
  it('con la purga de Redis forzada a fallar, la otra sesión recibe 401 en su siguiente petición', async () => {
    const u = await crearUsuario();
    const otra = tokenDe(await entrar(u.usuario, PASS));
    const propia = tokenDe(await entrar(u.usuario, PASS));
    expect((await get('/auth/yo', otra)).statusCode).toBe(200);
    const falla = new Error('redis caído');
    const espias = [
      vi.spyOn(sesiones, 'cerrarOtrasSesionesDeUsuario').mockRejectedValue(falla),
      vi.spyOn(sesiones, 'cerrarSesionesDeUsuario').mockRejectedValue(falla),
    ];
    log = '';
    try {
      const r = await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: NUEVA }, propia);
      expect(r.statusCode).toBe(200);
      expect(espias[0]).toHaveBeenCalledTimes(2);
      expect(log).toContain('purga_fallida');
      expect(log).toContain(u.id);
      expect((await get('/auth/yo', tokenDe(r))).statusCode).toBe(200);
    } finally {
      for (const e of espias) e.mockRestore();
    }
    // La sesión viva en Redis no pasa: su huella es la de la contraseña anterior.
    const r2 = await get('/auth/yo', otra);
    expect(r2.statusCode).toBe(401);
    expect(r2.json()).toEqual({ error: 'Inicia sesión para continuar.' });
    expect(await redis.exists(`utoh:sesion:${hashToken(otra)}`)).toBe(0);
  });

  it('un usuario dado de baja directamente en la base recibe 401 en su siguiente petición', async () => {
    const u = await crearUsuario();
    const t = tokenDe(await entrar(u.usuario, PASS));
    expect((await get('/auth/yo', t)).statusCode).toBe(200);
    await comoSistema(sql`update utoh.usuarios set activo = false where id = ${u.id}::uuid`);
    const r = await get('/auth/yo', t);
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ error: 'Inicia sesión para continuar.' });
  });
});

describe('otras reglas de /auth', () => {
  it('/auth/contrasena desde falta_totp da 403', async () => {
    const u = await crearUsuario({ rol: 'admin1', totp: true });
    const t = tokenDe(await entrar(u.usuario, PASS));
    expect((await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: NUEVA }, t)).statusCode).toBe(403);
  });

  it('el bloqueo de entrada no impide cambiar la contraseña de quien ya tiene sesión', async () => {
    const u = await crearUsuario();
    const origen = ip();
    const t = tokenDe(await entrar(u.usuario, PASS, origen));
    for (let i = 0; i < 5; i++) await entrar(u.usuario, `mal-${i}-mal-mal`, origen);
    expect((await entrar(u.usuario, PASS, origen)).statusCode).toBe(429);
    expect((await post('/auth/contrasena', { contrasenaActual: PASS, contrasenaNueva: NUEVA }, t)).statusCode).toBe(200);
  });

  it('entrar devuelve el usuario guardado, no el tecleado', async () => {
    const u = await crearUsuario();
    const r = await entrar(u.usuario.toUpperCase(), PASS);
    expect(r.json<{ usuario: { usuario: string } }>().usuario.usuario).toBe(u.usuario);
  });

  it('un inicio rechazado por la huella no deja fila de bitácora', async () => {
    const u = await crearUsuario({ rol: 'admin2', totp: true });
    const { rows } = await sql<{ hash_contrasena: string }>`select hash_contrasena from utoh.usuarios where id = ${u.id}`.execute(dueno);
    const token = await crearSesion(redis, { usuarioId: u.id, rol: 'admin2', empresaId: null, estado: 'falta_totp', huella: huellaCredencial(rows[0]!.hash_contrasena, true) });
    await sql`update utoh.usuarios set hash_contrasena = ${await hashContrasena(NUEVA)} where id = ${u.id}`.execute(dueno);
    expect((await post('/auth/totp', { codigoTotp: codigo(u.secreto!) }, token)).statusCode).toBe(401);
    expect(await bitacora(u.id)).toHaveLength(0);
  });
});

describe('eventos de seguridad en la bitácora', () => {
  const hmacDe = (texto: string): string => createHmac('sha256', config.hmacIpSecreto).update(texto).digest('hex');
  async function eventos(ipHmac: string) {
    const { rows } = await sql<{ tipo: string; accion: string; usuario_id: string | null; detalle: Record<string, unknown> | null; id_peticion: string }>`
      select tipo, accion, usuario_id, detalle, id_peticion from utoh.bitacora where tipo = 'seguridad' and ip_hmac = ${ipHmac} order by n`.execute(dueno);
    return rows;
  }

  beforeAll(async () => {
    // El tope por hora es global: lo que dejaron corridas anteriores no debe llenarlo.
    await redis.del('utoh:eventos_seguridad');
  });

  it('el fallo que bloquea la entrada deja un evento con su id de petición; los siguientes no', async () => {
    const u = await crearUsuario();
    const origen = ip();
    const r = [];
    for (let i = 0; i < 5; i++) r.push(await entrar(u.usuario, `mala-${i}-mala`, origen));
    expect((await entrar(u.usuario, PASS, origen)).statusCode).toBe(429);
    const filas = await eventos(hmacDe(origen));
    expect(filas).toEqual([{
      tipo: 'seguridad', accion: 'Se bloqueó temporalmente la entrada por intentos fallidos', usuario_id: null,
      detalle: { alcance: ['cuenta_y_conexion'], usuario: u.usuario }, id_peticion: r[4]!.headers['x-request-id'],
    }]);
  });

  it('el bloqueo de una cuenta que no existe no guarda lo tecleado', async () => {
    const origen = ip();
    const nombre = `nadie-${randomUUID()}`;
    for (let i = 0; i < 5; i++) await entrar(nombre, 'x'.repeat(12), origen);
    const [fila] = await eventos(hmacDe(origen));
    expect(fila?.detalle).toEqual({ alcance: ['cuenta_y_conexion'] });
    expect(JSON.stringify(fila)).not.toContain(nombre);
  });

  it('20 respuestas 401/403 de una conexión en 10 minutos dejan un solo evento', async () => {
    const origen = ip();
    const sinSesion = () => app.inject({ method: 'GET', url: '/api/v1/importaciones', headers: { origin: ORIGEN }, remoteAddress: origen });
    const r = [];
    for (let i = 0; i < 25; i++) r.push(await sinSesion());
    expect(r.every((x) => x.statusCode === 401)).toBe(true);
    // El conteo corre en onResponse, después de enviar la respuesta: se espera a que termine.
    await vi.waitFor(async () => expect(await eventos(hmacDe(origen))).toHaveLength(1), { timeout: 3000 });
    await vi.waitFor(async () => expect(Number(await redis.get(`utoh:rechazos_ip:${hmacDe(origen)}`))).toBe(25));
    const filas = await eventos(hmacDe(origen));
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({
      accion: 'Se rechazaron accesos repetidos sin sesión o sin permiso', usuario_id: null, id_peticion: r[19]!.headers['x-request-id'],
      detalle: { rechazos: 20, ventanaS: 600, ultimo: { metodo: 'GET', ruta: '/api/v1/importaciones', estado: 401 } },
    });
  });

  it('GET /auth/yo sin sesión y los 401 de la entrada no cuentan como rechazos', async () => {
    const origen = ip();
    for (let i = 0; i < 25; i++) {
      expect((await app.inject({ method: 'GET', url: '/api/v1/auth/yo', headers: { origin: ORIGEN }, remoteAddress: origen })).statusCode).toBe(401);
    }
    for (let i = 0; i < 25; i++) expect((await entrar(`nadie-${randomUUID()}`, 'x'.repeat(12), origen)).statusCode).toBe(i < 20 ? 401 : 429);
    // Una petición que sí cuenta, al final, marca cuándo terminaron los conteos anteriores.
    await app.inject({ method: 'GET', url: '/api/v1/importaciones', headers: { origin: ORIGEN }, remoteAddress: origen });
    await vi.waitFor(async () => expect(await redis.get(`utoh:rechazos_ip:${hmacDe(origen)}`)).toBe('1'));
    expect(await redis.exists(`utoh:rechazos_ip:${hmacDe(origen)}`)).toBe(1);
    expect((await eventos(hmacDe(origen))).map((e) => e.accion)).not.toContain('Se rechazaron accesos repetidos sin sesión o sin permiso');
  });
});

describe('redacción del registro', () => {
  it('pino redacta contraseña, código TOTP y cookie aunque se registren', async () => {
    log = '';
    const secretoCookie = `tok-${randomUUID()}`;
    const r = await app.inject({
      method: 'POST',
      url: '/api/v1/prueba/registrar',
      headers: { origin: ORIGEN, cookie: `${COOKIE}=${secretoCookie}`, authorization: 'Bearer abc-secreto-xyz' },
      payload: { contrasena: 'clave-en-claro-1', contrasenaActual: 'clave-en-claro-2', contrasenaNueva: 'clave-en-claro-3', codigoTotp: '918273' },
    });
    expect(r.statusCode).toBe(200);
    expect(log).toContain('prueba de redacción');
    expect(log).toContain('[redactado]');
    for (const claro of ['clave-en-claro-1', 'clave-en-claro-2', 'clave-en-claro-3', '918273', secretoCookie, 'abc-secreto-xyz']) {
      expect(log).not.toContain(claro);
    }
  });

  it('un intento de entrada fallido queda en el registro con campos estructurados y sin secretos', async () => {
    log = '';
    const u = await crearUsuario({ rol: 'admin1', totp: true });
    const clave = 'esta-clave-no-debe-salir-1';
    const fallo = await entrar(u.usuario, clave);
    expect(fallo.statusCode).toBe(401);
    expect(log).toContain('login_fallido');
    expect(log).toContain(u.usuario);

    const t1 = tokenDe(await entrar(u.usuario, PASS));
    await post('/auth/totp', { codigoTotp: '246813' }, t1);
    const completa = codigo(u.secreto!);
    const t2 = tokenDe(await post('/auth/totp', { codigoTotp: completa }, t1));
    for (const claro of [clave, PASS, '246813', completa, t1, t2, hashToken(t2)]) {
      expect(log).not.toContain(claro);
    }
  });
});
