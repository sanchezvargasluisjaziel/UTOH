import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  avanzarSesion,
  cerrarSesion,
  cerrarSesionesDeUsuario,
  claveSesion,
  claveUsuario,
  crearSesion,
  hashToken,
  huellaCredencial,
  leerSesion,
  type DatosSesion,
} from '../src/auth/sesiones.js';
import { conContexto } from '../src/db/contexto.js';
import { cargarConfigApi } from '../src/config/index.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { fijarCookieSesion } from '../src/http/cookie.js';
import { ruta } from '../src/http/ruta.js';
import { crearServidor } from '../src/http/servidor.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';

const MIN = 60_000;
let redis: Redis;
let app: FastifyInstance;
let ahora = 1_800_000_000_000;
const reloj = (): number => ahora;

const datos = (extra: Partial<DatosSesion> = {}): DatosSesion => ({
  usuarioId: randomUUID(),
  rol: 'admin2',
  empresaId: null,
  estado: 'completa',
  ...extra,
});

// Usuario real en la base y sesión con la huella de su credencial: ruta() la compara en cada petición.
async function datosReales(extra: Partial<DatosSesion> = {}): Promise<DatosSesion> {
  const base = datos(extra);
  const dueno = dbComo('dueno');
  await conContexto(dueno, { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null }, async (trx) => {
    let empresaId: string | null = null;
    if (base.rol === 'empresa') {
      const { rows } = await sql<{ id: string }>`insert into utoh.empresas (nombre, rtn, estado)
        values (${`Empresa ${base.usuarioId}`}, ${`0502-1986-${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`}, 'activa') returning id`.execute(trx);
      empresaId = rows[0]!.id;
    }
    await sql`insert into utoh.usuarios (id, usuario, hash_contrasena, rol, empresa_id, requiere_mfa, debe_cambiar_contrasena)
      values (${base.usuarioId}::uuid, ${`s-${base.usuarioId}`}, 'h', ${base.rol}, ${empresaId}, ${base.rol !== 'empresa'}, false)`.execute(trx);
    base.empresaId = empresaId;
  });
  return { ...base, huella: huellaCredencial('h', true) };
}

beforeAll(async () => {
  cargarEnv();
  const config = cargarConfigApi({
    ...process.env,
    ENTORNO: 'pruebas',
    DATABASE_URL_APP: urlPruebas('app'),
    ORIGENES_PERMITIDOS: 'http://127.0.0.1:8080',
  });
  redis = crearRedis(config.redisUrl);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  app = await crearServidor({
    config,
    db: dbComo('app'),
    redis,
    cifrador: crearCifrador(LLAVE_DATOS_PRUEBAS),
    firmador: crearFirmadorLocal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
    registrarRutasExtra: (a) => {
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/sesion',
        capacidad: 'sesion',
        respuesta: z.object({ rol: z.string(), usuario: z.string(), empresa: z.string(), apartado: z.string() }),
        manejar: async (req, trx) => {
          const { rows } = await sql<{ rol: string; usuario: string; empresa: string; apartado: string }>`select
            current_setting('utoh.rol') as rol, current_setting('utoh.usuario_id') as usuario,
            current_setting('utoh.empresa_id') as empresa, current_setting('utoh.apartado') as apartado`.execute(trx!);
          expect(req.sesion?.usuarioId).toBe(rows[0]?.usuario);
          return rows[0];
        },
      });
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/estados',
        capacidad: ['cambiar_contrasena', 'completa'],
        respuesta: z.object({ ok: z.boolean() }),
        manejar: () => Promise.resolve({ ok: true }),
      });
      a.get('/prueba/poner-cookie', (_req, reply) => {
        fijarCookieSesion(reply, 'tok');
        return reply.send({});
      });
    },
  });
});

afterAll(async () => {
  await app.close();
  await redis.quit();
  await cerrarTodas();
});

describe('servicio de sesiones', () => {
  it('Redis no guarda el token en claro, solo su SHA-256', async () => {
    const d = datos();
    const token = await crearSesion(redis, d, reloj);
    const hash = hashToken(token);
    expect(await redis.exists(claveSesion(token))).toBe(0);
    expect(await redis.exists(claveSesion(hash))).toBe(1);
    expect(await redis.smembers(claveUsuario(d.usuarioId))).toEqual([hash]);
    const campos = await redis.hgetall(claveSesion(hash));
    expect(Object.values(campos).some((v) => v.includes(token))).toBe(false);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('el TTL es el menor entre inactividad y máximo absoluto', async () => {
    const token = await crearSesion(redis, datos(), reloj);
    const ttl = await redis.ttl(claveSesion(hashToken(token)));
    expect(ttl).toBeGreaterThan(29 * 60);
    expect(ttl).toBeLessThanOrEqual(30 * 60);
  });

  it('con 29 min sin uso vive; con 31 min es null', async () => {
    ahora += 1000 * MIN;
    const a = await crearSesion(redis, datos(), reloj);
    const b = await crearSesion(redis, datos(), reloj);
    ahora += 29 * MIN;
    expect((await leerSesion(redis, a, reloj))?.estado).toBe('completa');
    ahora += 2 * MIN;
    expect(await leerSesion(redis, b, reloj)).toBeNull();
    expect(await redis.exists(claveSesion(hashToken(b)))).toBe(0);
  });

  it('con uso cada 20 min, a las 8 h 1 min es null', async () => {
    ahora += 1000 * MIN;
    const t = await crearSesion(redis, datos(), reloj);
    for (let i = 0; i < 23; i++) {
      ahora += 20 * MIN;
      expect(await leerSesion(redis, t, reloj)).not.toBeNull();
    }
    ahora += 21 * MIN;
    expect(await leerSesion(redis, t, reloj)).toBeNull();
  });

  it('un token desconocido da null', async () => {
    expect(await leerSesion(redis, 'no-existe', reloj)).toBeNull();
  });

  it('avanzarSesion invalida el token viejo, aplica cambios y conserva la creación', async () => {
    ahora += 1000 * MIN;
    const d = datos({ estado: 'falta_totp' });
    const viejo = await crearSesion(redis, d, reloj);
    const creada = ahora;
    ahora += 5 * MIN;
    const nuevo = await avanzarSesion(redis, viejo, { estado: 'completa', confirmadoMfaEn: ahora }, reloj);
    expect(nuevo).not.toBe(viejo);
    expect(await leerSesion(redis, viejo, reloj)).toBeNull();
    const s = await leerSesion(redis, nuevo, reloj);
    expect(s).toMatchObject({ estado: 'completa', usuarioId: d.usuarioId, creadaEn: creada, confirmadoMfaEn: ahora });
    expect(await redis.smembers(claveUsuario(d.usuarioId))).toEqual([hashToken(nuevo)]);
  });

  it('avanzarSesion con un token inexistente falla', async () => {
    await expect(avanzarSesion(redis, 'no-existe', { estado: 'completa' }, reloj)).rejects.toThrow();
  });

  it('dos avanzarSesion simultáneos sobre el mismo token: solo uno tiene éxito', async () => {
    const d = datos({ estado: 'falta_totp' });
    const viejo = await crearSesion(redis, d, reloj);
    const r = await Promise.allSettled([
      avanzarSesion(redis, viejo, { estado: 'completa' }, reloj),
      avanzarSesion(redis, viejo, { estado: 'completa' }, reloj),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await redis.smembers(claveUsuario(d.usuarioId))).toHaveLength(1);
  });

  it('avanzarSesion después de una purga falla y no queda ninguna sesión del usuario', async () => {
    const d = datos({ estado: 'falta_totp' });
    const viejo = await crearSesion(redis, d, reloj);
    await cerrarSesionesDeUsuario(redis, d.usuarioId);
    await expect(avanzarSesion(redis, viejo, { estado: 'completa' }, reloj)).rejects.toThrow();
    expect(await redis.smembers(claveUsuario(d.usuarioId))).toEqual([]);
    expect(await redis.exists(claveUsuario(d.usuarioId))).toBe(0);
  });

  it('una sesión creada tras una purga la encuentra la siguiente purga', async () => {
    const d = datos();
    await crearSesion(redis, d, reloj);
    await cerrarSesionesDeUsuario(redis, d.usuarioId);
    const t = await crearSesion(redis, d, reloj);
    expect(await redis.smembers(claveUsuario(d.usuarioId))).toEqual([hashToken(t)]);
    await cerrarSesionesDeUsuario(redis, d.usuarioId);
    expect(await leerSesion(redis, t, reloj)).toBeNull();
  });

  it('cerrarSesion invalida solo esa sesión', async () => {
    const d = datos();
    const a = await crearSesion(redis, d, reloj);
    const b = await crearSesion(redis, d, reloj);
    await cerrarSesion(redis, a);
    expect(await leerSesion(redis, a, reloj)).toBeNull();
    expect(await leerSesion(redis, b, reloj)).not.toBeNull();
    expect(await redis.smembers(claveUsuario(d.usuarioId))).toEqual([hashToken(b)]);
  });

  it('cerrarSesionesDeUsuario invalida todas las del usuario y ninguna de otro', async () => {
    const d = datos();
    const otro = datos();
    const a = await crearSesion(redis, d, reloj);
    const b = await crearSesion(redis, d, reloj);
    const c = await crearSesion(redis, otro, reloj);
    await cerrarSesionesDeUsuario(redis, d.usuarioId);
    expect(await leerSesion(redis, a, reloj)).toBeNull();
    expect(await leerSesion(redis, b, reloj)).toBeNull();
    expect(await leerSesion(redis, c, reloj)).not.toBeNull();
    expect(await redis.exists(claveUsuario(d.usuarioId))).toBe(0);
    expect(await redis.exists(claveSesion(hashToken(a)), claveSesion(hashToken(b)))).toBe(0);
  });
});

describe('ruta() con sesión', () => {
  const llamar = (url: string, token?: string) =>
    app.inject({ method: 'GET', url: `/api/v1${url}`, ...(token ? { cookies: { '__Host-utoh_sesion': token } } : {}) });

  it('sin cookie, con token desconocido o sesión borrada: 401', async () => {
    for (const r of [await llamar('/prueba/sesion'), await llamar('/prueba/sesion', 'inventado')]) {
      expect(r.statusCode).toBe(401);
      expect(r.json()).toEqual({ error: 'Inicia sesión para continuar.' });
    }
    const t = await crearSesion(redis, await datosReales());
    await cerrarSesion(redis, t);
    expect((await llamar('/prueba/sesion', t)).statusCode).toBe(401);
  });

  it('una sesión cambiar_contrasena en una ruta de sesión completa: 403', async () => {
    const t = await crearSesion(redis, await datosReales({ estado: 'cambiar_contrasena' }));
    const r = await llamar('/prueba/sesion', t);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'Debes completar el inicio de sesión.' });
  });

  it('una lista de estados acepta los listados y rechaza los demás', async () => {
    const ok = await crearSesion(redis, await datosReales({ estado: 'cambiar_contrasena' }));
    const no = await crearSesion(redis, await datosReales({ estado: 'falta_totp' }));
    expect((await llamar('/prueba/estados', ok)).statusCode).toBe(200);
    expect((await llamar('/prueba/estados', no)).statusCode).toBe(403);
  });

  it('arma el contexto: admin2 lleva apartado 2 y empresa lleva su empresa', async () => {
    const d = await datosReales({ rol: 'admin2' });
    const r = await llamar('/prueba/sesion', await crearSesion(redis, d));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ rol: 'admin2', usuario: d.usuarioId, empresa: '', apartado: '2' });

    const e = await datosReales({ rol: 'empresa' });
    const r2 = await llamar('/prueba/sesion', await crearSesion(redis, e));
    expect(r2.json()).toEqual({ rol: 'empresa', usuario: e.usuarioId, empresa: e.empresaId, apartado: '' });

    const j = await datosReales({ rol: 'jefe' });
    expect((await llamar('/prueba/sesion', await crearSesion(redis, j))).json<{ apartado: string }>().apartado).toBe('');
  });

  it('tras cerrarSesionesDeUsuario la siguiente petición recibe 401', async () => {
    const d = await datosReales();
    const t = await crearSesion(redis, d);
    expect((await llamar('/prueba/sesion', t)).statusCode).toBe(200);
    await cerrarSesionesDeUsuario(redis, d.usuarioId);
    expect((await llamar('/prueba/sesion', t)).statusCode).toBe(401);
  });

  it('la cookie se emite con los atributos exactos y sin Domain', async () => {
    const r = await app.inject({ method: 'GET', url: '/prueba/poner-cookie' });
    const cabecera = r.headers['set-cookie'];
    expect(cabecera).toBe('__Host-utoh_sesion=tok; Path=/; HttpOnly; Secure; SameSite=Strict');
    expect(String(cabecera)).not.toMatch(/Domain/i);
  });
});
