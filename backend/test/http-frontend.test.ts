import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cargarConfigApi } from '../src/config/index.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { CSP_FRONTEND, esRutaFrontendPermitida, RAIZ_FRONTEND } from '../src/http/frontend.js';
import { crearServidor } from '../src/http/servidor.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';

let app: FastifyInstance;
let redis: Redis;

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
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await cerrarTodas();
});

const CSP_ESPERADA =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

describe('esRutaFrontendPermitida', () => {
  it.each([
    '/index.html',
    '/verificar.html',
    '/js/core/app.js',
    '/css/app.css',
    '/vendor/qrious/qrious.min.js',
    '/vendor/fuentes/inter-latin-400-normal.woff2',
  ])('permite %s', (ruta) => {
    expect(esRutaFrontendPermitida(ruta)).toBe(true);
  });

  it.each([
    '/backend/.env',
    '/.env',
    '/.gitignore',
    '/docs/superpowers/plans/x.md',
    '/README.md',
    '/package.json',
    '/js/../backend/.env',
    '/js/%2e%2e/backend/.env',
    '/js/%2E%2E/backend/.env',
    '/js/..%2Fbackend/.env',
    '/js/..%2fbackend/.env',
    '/js/..%5Cbackend/.env',
    '/js/..\\backend/.env',
    '/tests/harness.js',
    '/scripts/vendor-copiar.mjs',
    '/js/.oculto.js',
    '/index.htm',
  ])('rechaza %s', (ruta) => {
    expect(esRutaFrontendPermitida(ruta)).toBe(false);
  });
});

describe('archivos del frontend', () => {
  it('CSP_FRONTEND es exacta', () => {
    expect(CSP_FRONTEND).toBe(CSP_ESPERADA);
  });

  it.each(['/', '/index.html'])('GET %s da index.html con su CSP', async (url) => {
    const r = await app.inject({ method: 'GET', url });
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-type'])).toContain('text/html');
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    expect(r.body).toBe(readFileSync(join(RAIZ_FRONTEND, 'index.html'), 'utf8'));
    expect(r.headers['content-security-policy']).toBe(CSP_ESPERADA);
  });

  it('GET /js/core/app.js da JavaScript con la misma CSP', async () => {
    const r = await app.inject({ method: 'GET', url: '/js/core/app.js' });
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-type'])).toMatch(/javascript/);
    expect(r.headers['content-security-policy']).toBe(CSP_ESPERADA);
  });

  it.each(['/backend/.env', '/README.md', '/docs/superpowers/specs/2026-12-08-integracion-frontend-api-design.md'])(
    'GET %s da 404',
    async (url) => {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: 'No encontrado.' });
    },
  );
});

describe('rutas de la API', () => {
  it('GET /api/v1/salud conserva su CSP restrictiva', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/salud' });
    expect(String(r.headers['content-security-policy'])).toMatch(/^default-src 'none'; ?frame-ancestors 'none'$/);
  });

  it('GET /api/v1/no-existe da 404 JSON', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/no-existe' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'No encontrado.' });
    expect(String(r.headers['content-security-policy'])).toMatch(/^default-src 'none'; ?frame-ancestors 'none'$/);
  });

  it('GET /api/v1/config/cliente anuncia el modo api sin sesión', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/config/cliente' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ modo: 'api' });
  });
});
