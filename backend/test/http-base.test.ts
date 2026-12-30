import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { cargarConfigApi, type ConfigApi } from '../src/config/index.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { crearDb } from '../src/db/conexion.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { ErrorNegocio, mapearErrorPg } from '../src/http/errores.js';
import { crearServidor } from '../src/http/servidor.js';
import { ruta } from '../src/http/ruta.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, dbComo, urlPruebas, cerrarTodas } from './ayuda.js';

const ORIGEN = 'http://127.0.0.1:8080';
let app: FastifyInstance;
let redis: Redis;
let config: ConfigApi;
let registro = '';

beforeAll(async () => {
  cargarEnv();
  config = cargarConfigApi({
    ...process.env,
    ENTORNO: 'pruebas',
    DATABASE_URL_APP: urlPruebas('app'),
    ORIGENES_PERMITIDOS: `${ORIGEN},http://localhost:8080`,
  });
  redis = crearRedis(config.redisUrl);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const flujoLog = new Writable({
    write(trozo: Buffer, _codificacion, listo) {
      registro += trozo.toString();
      listo();
    },
  });
  app = await crearServidor({
    config,
    db: dbComo('app'),
    redis,
    cifrador: crearCifrador(LLAVE_DATOS_PRUEBAS),
    firmador: crearFirmadorLocal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
    flujoLog,
    registrarRutasExtra: (a) => {
      ruta(a, {
        metodo: 'POST',
        url: '/prueba/eco',
        capacidad: 'publica',
        cuerpo: z.strictObject({ a: z.string() }),
        respuesta: z.object({ a: z.string() }),
        manejar: (req) => Promise.resolve({ a: req.body.a, hash_contrasena: 'secreto' }),
      });
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/error',
        capacidad: 'publica',
        respuesta: z.object({}),
        manejar: () => Promise.reject(new Error('detalle-interno-xyz')),
      });
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/error-pg',
        capacidad: 'publica',
        respuesta: z.object({}),
        manejar: () => Promise.reject(Object.assign(new Error('el valor duplicado viola la restricción «prueba_unica»'), {
          code: '23505', constraint: 'prueba_unica', table: 'empresas', schema: 'utoh', severity: 'ERROR',
          detail: 'Ya existe la llave (rtn)=(0801-1990-777777).', where: 'función PL/pgSQL secreta-xyz', internalQuery: 'select consulta-interna-xyz',
        })),
      });
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/cache',
        capacidad: 'publica',
        respuesta: z.object({}),
        manejar: (_req, _trx, reply) => {
          reply.header('cache-control', 'private, max-age=0');
          return Promise.resolve({});
        },
      });
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/negocio',
        capacidad: 'publica',
        respuesta: z.object({}),
        manejar: () => Promise.reject(new ErrorNegocio('X', 409)),
      });
      ruta(a, {
        metodo: 'GET',
        url: '/prueba/:id',
        capacidad: 'publica',
        params: z.strictObject({ id: z.uuid() }),
        consulta: z.strictObject({ q: z.string().optional() }),
        respuesta: z.object({ id: z.string() }),
        manejar: (req) => Promise.resolve({ id: req.params.id }),
      });
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await cerrarTodas();
});

describe('cabeceras y salud', () => {
  it('GET /salud responde ok con las cabeceras de seguridad', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/salud' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(String(r.headers['strict-transport-security'])).toContain('max-age=31536000');
    expect(String(r.headers['strict-transport-security'])).toContain('includeSubDomains');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('toda respuesta niega geolocalización, micrófono, cámara y pagos', async () => {
    for (const url of ['/api/v1/salud', '/api/v1/nada', '/', '/no-existe.html']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.headers['permissions-policy'], url).toBe('geolocation=(), microphone=(), camera=(), payment=()');
    }
  });

  it('las respuestas de /api/v1 salen con Cache-Control: no-store salvo que la ruta fije el suyo', async () => {
    for (const url of ['/api/v1/salud', '/api/v1/nada', '/api/v1/auth/yo', '/api/v1/prueba/negocio']) {
      expect((await app.inject({ method: 'GET', url })).headers['cache-control'], url).toBe('no-store');
    }
    expect((await app.inject({ method: 'GET', url: '/api/v1/prueba/cache' })).headers['cache-control']).toBe('private, max-age=0');
    // Los archivos del frontend no son de la API.
    expect((await app.inject({ method: 'GET', url: '/' })).headers['cache-control']).not.toBe('no-store');
  });

  it('una petición que tarda más de 60 s en llegar completa se corta', () => {
    expect(app.server.requestTimeout).toBe(60_000);
  });

  it('no confía en el x-request-id del cliente', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/salud', headers: { 'x-request-id': 'falso' } });
    expect(r.headers['x-request-id']).not.toBe('falso');
  });

  it('una ruta inexistente da 404 genérico', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/nada' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'No encontrado.' });
  });
});

describe('entradas', () => {
  const cabeceras = { origin: ORIGEN, 'content-type': 'application/json' };

  it('acepta un cuerpo válido', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', headers: cabeceras, payload: { a: 'hola' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ a: 'hola' });
  });

  it('un campo de más es 400', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', headers: cabeceras, payload: { a: 'x', b: 1 } });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'Datos inválidos.' });
  });

  it('JSON mal formado y cuerpo vacío son 400 sin detalles', async () => {
    const mal = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', headers: cabeceras, payload: '{"a":' });
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'Datos inválidos.' });
    const vacio = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', headers: cabeceras });
    expect(vacio.statusCode).toBe(400);
  });

  it('Content-Type distinto de JSON es 415', async () => {
    const r = await app.inject({
      method: 'POST', url: '/api/v1/prueba/eco', headers: { origin: ORIGEN, 'content-type': 'text/plain' }, payload: 'a',
    });
    expect(r.statusCode).toBe(415);
    expect(r.json()).toEqual({ error: 'Tipo de contenido no admitido.' });
  });

  it('un cuerpo de 101 KB es 413', async () => {
    const r = await app.inject({
      method: 'POST', url: '/api/v1/prueba/eco', headers: cabeceras, payload: JSON.stringify({ a: 'x'.repeat(101 * 1024) }),
    });
    expect(r.statusCode).toBe(413);
    expect(JSON.stringify(r.json())).not.toContain('stack');
  });

  it('valida params y consulta con esquemas estrictos', async () => {
    const id = '0b8d8c1e-3f7a-4e0a-9d8b-1a2b3c4d5e6f';
    const bien = await app.inject({ method: 'GET', url: `/api/v1/prueba/${id}?q=1` });
    expect(bien.json()).toEqual({ id });
    const mal = await app.inject({ method: 'GET', url: '/api/v1/prueba/no-es-uuid' });
    expect(mal.statusCode).toBe(400);
    const extra = await app.inject({ method: 'GET', url: `/api/v1/prueba/${id}?otro=1` });
    expect(extra.statusCode).toBe(400);
  });
});

describe('errores y respuestas', () => {
  it('un Error cualquiera da 500 genérico con idPeticion y la traza solo en el registro', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/prueba/error' });
    expect(r.statusCode).toBe(500);
    const cuerpo = r.json<{ error: string; idPeticion: string }>();
    expect(cuerpo.error).toBe('Ocurrió un error. Intenta de nuevo.');
    expect(cuerpo.idPeticion).toBe(r.headers['x-request-id']);
    expect(r.body).not.toContain('detalle-interno-xyz');
    expect(r.body).not.toContain('stack');
    expect(registro).toContain('detalle-interno-xyz');
    expect(registro).toContain('"stack"');
  });

  it('de un error de Postgres el registro guarda código y restricción, pero no detail, where ni la consulta interna', async () => {
    registro = '';
    const r = await app.inject({ method: 'GET', url: '/api/v1/prueba/error-pg' });
    expect(r.statusCode).toBe(500);
    expect(registro).toContain('"code":"23505"');
    expect(registro).toContain('"constraint":"prueba_unica"');
    expect(registro).toContain('"table":"empresas"');
    expect(registro).toContain('"stack"');
    for (const oculto of ['0801-1990-777777', 'secreta-xyz', 'consulta-interna-xyz', '"detail"', '"where"']) expect(registro).not.toContain(oculto);
  });

  it('ErrorNegocio conserva su mensaje y estado', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/prueba/negocio' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'X' });
  });

  it('la respuesta pasa por su esquema y quita campos de más', async () => {
    const r = await app.inject({
      method: 'POST', url: '/api/v1/prueba/eco', headers: { origin: ORIGEN, 'content-type': 'application/json' }, payload: { a: 'q' },
    });
    expect(r.body).not.toContain('hash_contrasena');
  });

  it('el registro redacta contraseñas, cookies y tokens', async () => {
    registro = '';
    await app.inject({
      method: 'POST', url: '/api/v1/prueba/eco',
      headers: { origin: ORIGEN, 'content-type': 'application/json', cookie: '__Host-utoh_sesion=valor-cookie-secreta', authorization: 'Bearer valor-auth-secreto' },
      payload: { a: 1, contrasena: 'valor-clave-secreta' },
    });
    await app.inject({ method: 'GET', url: '/api/v1/prueba/error', headers: { cookie: 'x=valor-cookie-secreta' } });
    expect(registro).not.toContain('valor-cookie-secreta');
    expect(registro).not.toContain('valor-auth-secreto');
    expect(registro).not.toContain('valor-clave-secreta');
  });
});

describe('origen (CSRF) y CORS', () => {
  const cuerpo = { a: 'x' };

  it('POST sin Origin es 403', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', payload: cuerpo });
    expect(r.statusCode).toBe(403);
  });

  it('POST con Origin no permitido es 403', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', headers: { origin: 'https://malo.example' }, payload: cuerpo });
    expect(r.statusCode).toBe(403);
  });

  it('POST con Origin permitido pasa', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/prueba/eco', headers: { origin: 'http://localhost:8080' }, payload: cuerpo });
    expect(r.statusCode).toBe(200);
  });

  it('GET no se revisa', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/salud', headers: { origin: 'https://malo.example' } });
    expect(r.statusCode).toBe(200);
  });

  it('preflight desde un origen permitido devuelve los encabezados CORS', async () => {
    const r = await app.inject({
      method: 'OPTIONS', url: '/api/v1/prueba/eco',
      headers: { origin: ORIGEN, 'access-control-request-method': 'POST' },
    });
    expect(r.headers['access-control-allow-origin']).toBe(ORIGEN);
    expect(r.headers['access-control-allow-credentials']).toBe('true');
  });

  it('preflight desde otro origen no devuelve access-control-allow-origin', async () => {
    const r = await app.inject({
      method: 'OPTIONS', url: '/api/v1/prueba/eco',
      headers: { origin: 'https://malo.example', 'access-control-request-method': 'POST' },
    });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('openapi', () => {
  it('es un OpenAPI 3.1 que lista las rutas registradas', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(r.statusCode).toBe(200);
    const doc = r.json<{ openapi: string; info: { title: string; version: string }; paths: Record<string, Record<string, Record<string, unknown>>> }>();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title).toBeTruthy();
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/api/v1/salud', '/api/v1/openapi.json', '/api/v1/prueba/eco', '/api/v1/prueba/{id}']));
    expect(doc.paths['/api/v1/salud']?.['get']?.['responses']).toBeDefined();
    const eco = doc.paths['/api/v1/prueba/eco']?.['post'];
    expect(JSON.stringify(eco?.['requestBody'])).toContain('"additionalProperties":false');
    const conId = doc.paths['/api/v1/prueba/{id}']?.['get']?.['parameters'] as { name: string; in: string }[];
    expect(conId).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'id', in: 'path' })]));
  });
});

describe('mapearErrorPg', () => {
  it('traduce una restricción conocida y deja pasar lo demás', () => {
    const conocido = mapearErrorPg({ code: '23505', constraint: 'empresas_rtn_unico' });
    expect(conocido).toBeInstanceOf(ErrorNegocio);
    expect((conocido as ErrorNegocio).estado).toBe(409);
    const desconocido = new Error('otro');
    expect(mapearErrorPg(desconocido)).toBe(desconocido);
    const sinMensaje = { code: '23505', constraint: 'no_existe' };
    expect(mapearErrorPg(sinMensaje)).toBe(sinMensaje);
    expect(mapearErrorPg(null)).toBeNull();
  });

  it.each(['40P01', '40001', '55P03'])('traduce el código de concurrencia %s a un 409 reintentable', (code) => {
    const e = mapearErrorPg({ code, message: 'detalle interno' });
    expect(e).toBeInstanceOf(ErrorNegocio);
    expect((e as ErrorNegocio).estado).toBe(409);
    expect((e as ErrorNegocio).message).toBe('Hay otra operación en curso. Intenta de nuevo.');
  });
});

describe('pool y arranque', () => {
  it('el pool aplica los tiempos límite', async () => {
    const db = crearDb(urlPruebas('app'), { max: 1 });
    try {
      const leer = async (nombre: string) => (await sql<Record<string, string>>`select current_setting(${nombre}) as v`.execute(db)).rows[0]?.['v'];
      expect(await leer('statement_timeout')).toBe('10s');
      expect(await leer('idle_in_transaction_session_timeout')).toBe('15s');
      expect(await leer('lock_timeout')).toBe('5s');
    } finally {
      await db.destroy();
    }
  });

  it('si la base corta una conexión con una transacción abierta, falla esa petición y no el proceso', async () => {
    const errores: Error[] = [];
    const db = crearDb(urlPruebas('app'), { max: 1, alError: (e) => errores.push(e) });
    const jefa = dbComo('super');
    try {
      const abierta = db.transaction().execute(async (trx) => {
        const pid = (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx)).rows[0]!.pid;
        await sql`select pg_terminate_backend(${pid}::int)`.execute(jefa);
        await new Promise((r) => setTimeout(r, 300));
        await sql`select 1`.execute(trx);
      });
      await expect(abierta).rejects.toThrow();
      expect(errores.length).toBeGreaterThan(0);
      // El pool abre otra conexión y sigue sirviendo.
      expect((await sql<{ v: number }>`select 1 as v`.execute(db)).rows).toEqual([{ v: 1 }]);
    } finally {
      await db.destroy();
    }
  });

  it('src/servidor.ts se niega a arrancar sin DATABASE_URL_APP y no imprime valores', () => {
    cargarEnv();
    const env: Record<string, string> = {
      PATH: process.env['PATH'] ?? '',
      SystemRoot: process.env['SystemRoot'] ?? '',
      ENTORNO: 'pruebas',
      REDIS_URL: 'redis://utoh:valor-redis-secreto@127.0.0.1:6380',
      LLAVE_DATOS_ARCHIVO: 'secretos/llave-datos.bin',
      LLAVE_FIRMA_ARCHIVO: 'secretos/firma-privada.pem',
      HMAC_IP_SECRETO: randomBytes(32).toString('base64'),
      ORIGENES_PERMITIDOS: ORIGEN,
    };
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/servidor.ts'], { env, encoding: 'utf8', cwd: new URL('..', import.meta.url) });
    expect(r.status).not.toBe(0);
    const salida = `${r.stdout}${r.stderr}`;
    expect(salida).toContain('DATABASE_URL_APP');
    expect(salida).not.toContain('valor-redis-secreto');
    expect(salida).not.toContain(env['HMAC_IP_SECRETO']);
  }, 30_000);
});

describe('petición de confirmar la firma', () => {
  it('un solo texto y un código estable para el 403 de confirmación', async () => {
    const { MENSAJE_CONFIRMAR_FIRMA, CODIGO_CONFIRMAR_FIRMA, errorConfirmarFirma } = await import('../src/auth/confirmacion.js');
    expect(CODIGO_CONFIRMAR_FIRMA).toBe('confirmar_firma');
    const e = errorConfirmarFirma();
    expect(e.estado).toBe(403);
    expect(e.message).toBe(MENSAJE_CONFIRMAR_FIRMA);
    expect(e.codigo).toBe('confirmar_firma');
    const empresas = await import('../src/modulos/empresas/servicio.js');
    expect('MENSAJE_CONFIRMAR_FIRMA' in empresas).toBe(false);
  });
});
