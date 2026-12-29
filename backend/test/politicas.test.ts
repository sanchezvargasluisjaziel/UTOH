import { generateKeyPairSync, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { crearSesion, huellaCredencial, type DatosSesion } from '../src/auth/sesiones.js';
import { cargarConfigApi } from '../src/config/index.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador } from '../src/cripto/cifrado.js';
import { conContexto } from '../src/db/contexto.js';
import type { Apartado, RolUsuario } from '../src/db/tipos.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { ruta } from '../src/http/ruta.js';
import { crearServidor } from '../src/http/servidor.js';
import { apartadosAprobados, can, type Capacidad } from '../src/politicas/can.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';
import { enTx, empresa, folioReg } from './ayuda-bd.js';

// Para lo que se confirma en la base: valores aleatorios en un rango que ninguna otra prueba usa.
const seis = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
const SUF = randomUUID().slice(0, 8);
async function empresaConfirmada(trx: Parameters<typeof empresa>[0], nombre: string): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into utoh.empresas (nombre, rtn, estado) values (${`${nombre} ${SUF}`}, ${`0801-2098-${seis()}`}, 'activa') returning id`.execute(trx);
  return rows[0]?.id as string;
}
const folioConfirmado = (): string => `SOL-REG-2098-${seis()}`;

const ROLES: RolUsuario[] = ['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa'];
const CAPACIDADES: Capacidad[] = ['decide', 'review', 'viewRequests', 'viewModule', 'editCatalog', 'editQuotas', 'editCompanies', 'editYears', 'viewAudit', 'export', 'techTools', 'requestImport', 'annul'];
const APARTADOS: (Apartado | null)[] = [null, '1', '2', '3'];
const clave = (c: Capacidad, a: Apartado | null): string => `${c}@${a ?? '-'}`;

// Cada entrada es "capacidad@apartado" ('-' = sin apartado): lo único que da true. Escrita a mano
// desde el comportamiento de js/core/permissions.js, sin reutilizar la lógica de can().
const TODAS_SIN_JEFE = ['decide', 'viewRequests', 'viewModule', 'editCatalog', 'editQuotas', 'editCompanies', 'editYears', 'viewAudit', 'export', 'annul'];
const jefe = TODAS_SIN_JEFE.flatMap((c) => ['-', '1', '2', '3'].map((a) => `${c}@${a}`));
const admin = (n: string): string[] => [
  'viewRequests@-', 'review@-', 'viewAudit@-', 'export@-',
  `viewRequests@${n}`, `review@${n}`, `viewModule@${n}`, `editCatalog@${n}`, `editQuotas@${n}`, `viewAudit@${n}`, `export@${n}`,
];
const ing = ['viewModule', 'viewAudit', 'export', 'techTools'].flatMap((c) => ['-', '1', '2', '3'].map((a) => `${c}@${a}`));
const EMPRESA_APROBADA_2 = ['viewModule@2', 'requestImport@2'];

const ESPERADO: Record<RolUsuario, string[]> = {
  jefe,
  admin1: admin('1'),
  admin2: admin('2'),
  admin3: admin('3'),
  ing,
  empresa: EMPRESA_APROBADA_2,
};

describe('can(): tabla de roles x capacidades x apartados', () => {
  for (const rol of ROLES) {
    it(`${rol}: coincide con la tabla esperada en las 52 combinaciones`, () => {
      const esperado = new Set(new Map(Object.entries(ESPERADO)).get(rol));
      const fallas: string[] = [];
      for (const c of CAPACIDADES) {
        for (const a of APARTADOS) {
          const obtenido = can({ rol, apartadosAprobados: rol === 'empresa' ? ['2'] : undefined }, c, a);
          if (obtenido !== esperado.has(clave(c, a))) fallas.push(`${clave(c, a)} esperaba ${String(esperado.has(clave(c, a)))}`);
        }
      }
      expect(fallas).toEqual([]);
    });
  }

  it('casos clave', () => {
    expect(can({ rol: 'jefe' }, 'techTools')).toBe(false);
    expect(can({ rol: 'jefe' }, 'review', '1')).toBe(false);
    expect(can({ rol: 'admin2' }, 'review', '2')).toBe(true);
    expect(can({ rol: 'admin2' }, 'review', '1')).toBe(false);
    expect(can({ rol: 'admin2' }, 'decide', '2')).toBe(false);
    expect(can({ rol: 'jefe' }, 'requestImport', '1')).toBe(false);
    expect(can({ rol: 'admin2' }, 'viewRequests')).toBe(true);
    expect(can({ rol: 'admin2' }, 'viewRequests', '1')).toBe(false);
    expect(can({ rol: 'empresa', apartadosAprobados: ['2'] }, 'requestImport', '2')).toBe(true);
    expect(can({ rol: 'empresa', apartadosAprobados: ['2'] }, 'requestImport', '1')).toBe(false);
    expect(can({ rol: 'empresa', apartadosAprobados: ['2'] }, 'requestImport')).toBe(false);
    expect(can({ rol: 'empresa' }, 'viewModule', '2')).toBe(false);
  });

  it('una capacidad desconocida da false', () => {
    expect(can({ rol: 'jefe' }, 'inventada' as Capacidad)).toBe(false);
  });
});

describe('apartadosAprobados', () => {
  it('lee solo las aprobadas de esa empresa, ordenadas', async () => {
    await enTx(async (trx) => {
      const e = await empresa(trx, 'Con aprobadas');
      const otra = await empresa(trx, 'Otra');
      const ins = async (emp: string, ap: string, estado: string): Promise<void> => {
        const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioReg()}, ${emp}, ${ap}) returning id`.execute(trx);
        if (estado !== 'pendiente') await sql`update utoh.solicitudes_registro set estado = ${estado}, resuelta_en = now() where id = ${rows[0]?.id}`.execute(trx);
      };
      await ins(e, '3', 'aprobada');
      await ins(e, '1', 'aprobada');
      await ins(e, '2', 'pendiente');
      await ins(otra, '2', 'aprobada');
      expect(await apartadosAprobados(trx, e)).toEqual(['1', '3']);
      expect(await apartadosAprobados(trx, otra)).toEqual(['2']);
    });
  });

  it('bajo RLS como empresa solo ve las suyas', async () => {
    const dueno = dbComo('dueno');
    const ids = await conContexto(dueno, { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null }, async (trx) => {
      const a = await empresaConfirmada(trx, 'RLS A');
      const b = await empresaConfirmada(trx, 'RLS B');
      for (const [emp, ap] of [[a, '1'], [b, '2']] as const) {
        const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioConfirmado()}, ${emp}, ${ap}) returning id`.execute(trx);
        await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now() where id = ${rows[0]?.id}`.execute(trx);
      }
      return { a, b };
    });
    const lectura = await conContexto(dbComo('app'), { rol: 'empresa', usuarioId: randomUUID(), empresaId: ids.a, apartado: null }, async (trx) => ({
      propia: await apartadosAprobados(trx, ids.a),
      ajena: await apartadosAprobados(trx, ids.b),
    }));
    expect(lectura).toEqual({ propia: ['1'], ajena: [] });
  });
});

describe('ruta() con Capacidad', () => {
  let redis: Redis;
  let app: FastifyInstance;

  async function usuarioReal(rol: RolUsuario, empresaId: string | null = null): Promise<DatosSesion> {
    const usuarioId = randomUUID();
    await conContexto(dbComo('dueno'), { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null }, async (trx) => {
      await sql`insert into utoh.usuarios (id, usuario, hash_contrasena, rol, empresa_id, requiere_mfa, debe_cambiar_contrasena)
        values (${usuarioId}::uuid, ${`p-${usuarioId}`}, 'h', ${rol}, ${empresaId}, ${rol !== 'empresa'}, false)`.execute(trx);
    });
    return { usuarioId, rol, empresaId, estado: 'completa', huella: huellaCredencial('h', true) };
  }
  const token = (d: DatosSesion): Promise<string> => crearSesion(redis, d);
  const llamar = (url: string, t: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, cookies: { '__Host-utoh_sesion': t } });

  beforeAll(async () => {
    cargarEnv();
    const config = cargarConfigApi({ ...process.env, ENTORNO: 'pruebas', DATABASE_URL_APP: urlPruebas('app'), ORIGENES_PERMITIDOS: 'http://127.0.0.1:8080' });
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
          url: '/prueba/importar',
          capacidad: 'requestImport',
          consulta: z.strictObject({ apartado: z.enum(['1', '2', '3']) }),
          apartado: (req) => (req.query as { apartado: Apartado }).apartado,
          respuesta: z.object({ aprobados: z.array(z.string()) }),
          manejar: (req) => Promise.resolve({ aprobados: req.apartadosAprobados ?? [] }),
        });
        ruta(a, {
          metodo: 'GET',
          url: '/prueba/ver-solicitudes',
          capacidad: 'viewRequests',
          respuesta: z.object({ ok: z.boolean() }),
          manejar: () => Promise.resolve({ ok: true }),
        });
      },
    });
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await cerrarTodas();
  });

  it('sin sesión 401; con sesión incompleta 403 de estado', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/prueba/ver-solicitudes' })).statusCode).toBe(401);
    const d = await usuarioReal('admin1');
    const r = await llamar('/prueba/ver-solicitudes', await token({ ...d, estado: 'falta_totp' }));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'Debes completar el inicio de sesión.' });
  });

  it('la validación de entrada (400) va antes que can()', async () => {
    const t = await token(await usuarioReal('admin1'));
    expect((await llamar('/prueba/importar?apartado=9', t)).statusCode).toBe(400);
  });

  it('admin1 en una ruta con apartado 2: 403 con el mensaje exacto', async () => {
    const t = await token(await usuarioReal('admin1'));
    const r = await llamar('/prueba/importar?apartado=2', t);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'No tienes permiso para esta acción.' });
  });

  it('sin apartado (null) admin1 pasa viewRequests', async () => {
    const t = await token(await usuarioReal('admin1'));
    const r = await llamar('/prueba/ver-solicitudes', t);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
  });

  it('empresa con solicitud aprobada del 2: pasa en 2 y recibe 403 en 1', async () => {
    const empresaId = await conContexto(dbComo('dueno'), { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null }, async (trx) => {
      const e = await empresaConfirmada(trx, 'Empresa ruta');
      const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado) values (${folioConfirmado()}, ${e}, '2') returning id`.execute(trx);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = now() where id = ${rows[0]?.id}`.execute(trx);
      return e;
    });
    const t = await token(await usuarioReal('empresa', empresaId));
    const ok = await llamar('/prueba/importar?apartado=2', t);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ aprobados: ['2'] });
    const no = await llamar('/prueba/importar?apartado=1', t);
    expect(no.statusCode).toBe(403);
    expect(no.json()).toEqual({ error: 'No tienes permiso para esta acción.' });
  });

  it('empresa sin aprobadas: 403', async () => {
    const empresaId = await conContexto(dbComo('dueno'), { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null }, (trx) => empresaConfirmada(trx, 'Sin aprobadas'));
    const t = await token(await usuarioReal('empresa', empresaId));
    expect((await llamar('/prueba/importar?apartado=2', t)).statusCode).toBe(403);
  });

  it('el documento OpenAPI expone la capacidad', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    const doc = r.json<{ paths: Record<string, Record<string, Record<string, unknown>>> }>();
    expect(doc.paths['/api/v1/prueba/importar']?.['get']?.['x-capacidad']).toBe('requestImport');
  });
});
