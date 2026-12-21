import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { hashContrasena } from '../src/auth/contrasenas.js';
import { cerrarSesion, leerSesion } from '../src/auth/sesiones.js';
import { codigoEn, generarSecreto, guardarSecreto, pasoActual } from '../src/auth/totp.js';
import { cargarConfigApi, type ConfigApi } from '../src/config/index.js';
import { canonico } from '../src/cripto/canonico.js';
import { contenidoFirmado as contenidoDeContrato } from '../src/firma/contrato.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador, type Cifrador } from '../src/cripto/cifrado.js';
import { conContexto } from '../src/db/contexto.js';
import type { BD } from '../src/db/tipos.js';
import { codigoCorto, verificarFirma, type Firmador } from '../src/firma/firmador.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { registrarResolucion } from '../src/firma/resoluciones.js';
import { ErrorNegocio } from '../src/http/errores.js';
import { ruta } from '../src/http/ruta.js';
import { crearServidor } from '../src/http/servidor.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';
import { empresa, folioReg } from './ayuda-bd.js';

const ORIGEN = 'http://127.0.0.1:8080';
const COOKIE = '__Host-utoh_sesion';
const PASS = 'caballo correcto batería grapa';
const MIN = 60_000;
const SISTEMA = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null } as const;
const MENSAJE_FIRMA = 'Confirma la firma con tu código del segundo factor.';

let app: FastifyInstance;
let redis: Redis;
let config: ConfigApi;
let dueno: Kysely<BD>;
let cifrador: Cifrador;
let firmador: Firmador;
let desfase = 0;
let contadorIp = 0;
const base = randomBytes(2);
const ip = (): string => {
  contadorIp += 1;
  return `${11 + (base[0]! % 200)}.${base[1]!}.${Math.floor(contadorIp / 250) % 250}.${contadorIp % 250}`;
};

interface Jefe {
  id: string;
  usuario: string;
  secreto: string;
}

async function crearJefe(): Promise<Jefe> {
  const usuario = `t8-jefe-${randomBytes(4).toString('hex')}`;
  const id = randomUUID();
  const hash = await hashContrasena(PASS);
  const secreto = generarSecreto();
  await conContexto(dueno, SISTEMA, async (trx) => {
    await sql`insert into utoh.usuarios (id, usuario, hash_contrasena, rol, activo, requiere_mfa, debe_cambiar_contrasena)
      values (${id}::uuid, ${usuario}, ${hash}, 'jefe', true, true, false)`.execute(trx);
    await guardarSecreto(trx, cifrador, id, secreto);
  });
  return { id, usuario, secreto };
}

const tokenDe = (r: { cookies: { name: string; value: string }[] }): string => r.cookies.find((c) => c.name === COOKIE)?.value ?? '';

function post(url: string, cuerpo: unknown, token?: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: { origin: ORIGEN, ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
    payload: cuerpo as object,
    remoteAddress: ip(),
  });
}

// delta = pasos respecto al paso real actual.
const codigo = (secreto: string, delta = 0): string => codigoEn(secreto, pasoActual(new Date()) + delta);

// Entra con usuario, contraseña y el código del paso actual; devuelve la cookie de la sesión completa.
async function entrarJefe(j: Jefe): Promise<string> {
  const e = await post('/auth/entrar', { usuario: j.usuario, contrasena: PASS });
  const t = await post('/auth/totp', { codigoTotp: codigo(j.secreto) }, tokenDe(e));
  return tokenDe(t);
}

// Una solicitud de registro pendiente con empresa, RTN y folio aleatorios.
async function solicitudPendiente(): Promise<{ id: string; folio: string; empresaId: string }> {
  return conContexto(dueno, SISTEMA, async (trx) => {
    const empresaId = await empresa(trx, `Empresa t8 ${randomBytes(4).toString('hex')}`);
    const folio = folioReg();
    const { rows } = await sql<{ id: string }>`insert into utoh.solicitudes_registro (folio, empresa_id, apartado)
      values (${folio}, ${empresaId}::uuid, '1') returning id`.execute(trx);
    return { id: rows[0]!.id, folio, empresaId };
  });
}

interface FilaResolucion {
  folio: string | null;
  objeto_id: string;
  tipo_objeto: string;
  empresa_id: string | null;
  apartado: string | null;
  contrato_firma: number;
  decision: string;
  motivo: string;
  usuario_id: string;
  creada_en: Date;
  firma: Buffer;
  id_llave: string;
  codigo_corto: string;
  confirmado_mfa_en: Date;
  hash_anterior: Buffer;
}

async function resolucionesDe(objetoId: string): Promise<FilaResolucion[]> {
  const { rows } = await sql<FilaResolucion>`select folio, objeto_id, tipo_objeto, empresa_id, apartado, contrato_firma, decision, motivo, usuario_id, creada_en, firma, id_llave,
    codigo_corto, confirmado_mfa_en, hash_anterior from utoh.resoluciones where objeto_id = ${objetoId}::uuid order by n`.execute(dueno);
  return rows;
}

function contenidoFirmado(f: FilaResolucion, usuario: string): Buffer {
  return Buffer.from(canonico(contenidoDeContrato({ ...f, usuario })));
}

// verificar_cadena exige rol jefe, ing o sistema.
async function cadenaRota(): Promise<unknown[]> {
  return conContexto(dueno, SISTEMA, async (trx) => (await sql`select * from utoh.verificar_cadena('resoluciones')`.execute(trx)).rows);
}

beforeAll(async () => {
  cargarEnv();
  config = cargarConfigApi({ ...process.env, ENTORNO: 'pruebas', DATABASE_URL_APP: urlPruebas('app'), ORIGENES_PERMITIDOS: ORIGEN });
  redis = crearRedis(config.redisUrl);
  dueno = dbComo('dueno');
  cifrador = crearCifrador(LLAVE_DATOS_PRUEBAS);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  firmador = crearFirmadorLocal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  app = await crearServidor({
    config,
    db: dbComo('app'),
    redis,
    cifrador,
    firmador,
    reloj: () => new Date(Date.now() + desfase),
    registrarRutasExtra: (a) => {
      // Resolución mínima de prueba: bloquea la solicitud, revisa que siga pendiente, firma y cambia el estado.
      ruta(a, {
        metodo: 'POST',
        url: '/prueba/resolver',
        capacidad: 'decide',
        apartado: () => '1',
        confirmacionTotp: true,
        cuerpo: z.strictObject({ id: z.uuid(), codigoTotp: z.string().max(32).optional() }),
        respuesta: z.object({ codigoCorto: z.string() }),
        // Bloquea la solicitud antes de gastar el código y revisa que siga pendiente.
        bloquear: async (req, trx) => {
          const { rows } = await sql<{ estado: string }>`select estado from utoh.solicitudes_registro where id = ${req.body.id}::uuid for update`.execute(trx);
          if (!rows[0]) throw new ErrorNegocio('No existe.', 404);
          if (rows[0].estado !== 'pendiente') throw new ErrorNegocio('La solicitud ya no está pendiente.', 409);
        },
        manejar: async (req, trx) => {
          const t = trx!;
          const { rows } = await sql<{ folio: string; empresa_id: string }>`select folio, empresa_id
            from utoh.solicitudes_registro where id = ${req.body.id}::uuid`.execute(t);
          const s = rows[0]!;
          const { rows: u } = await sql<{ usuario: string }>`select usuario::text as usuario from utoh.usuarios where id = ${req.sesion!.usuarioId}::uuid`.execute(t);
          const r = await registrarResolucion(t, firmador, {
            tipoObjeto: 'registro',
            objetoId: req.body.id,
            folio: s.folio,
            decision: 'aprobada',
            motivo: 'Documentos en regla',
            usuarioId: req.sesion!.usuarioId,
            usuarioNombre: u[0]!.usuario,
            empresaId: s.empresa_id,
            apartado: '1',
            confirmadoMfaEn: req.confirmadoMfaEn!,
          });
          await sql`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_por = ${req.sesion!.usuarioId}::uuid where id = ${req.body.id}::uuid`.execute(t);
          return { codigoCorto: r.codigoCorto };
        },
      });
      // Firma que cierra la sesión antes de confirmar: la rotación posterior no encuentra el token.
      ruta(a, {
        metodo: 'POST',
        url: '/prueba/firma-purga',
        capacidad: 'decide',
        apartado: () => '1',
        confirmacionTotp: true,
        cuerpo: z.strictObject({ codigoTotp: z.string().max(32).optional() }),
        respuesta: z.object({ ok: z.boolean() }),
        manejar: async (req) => {
          await cerrarSesion(redis, req.tokenSesion!);
          return { ok: true };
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

describe('resolución firmada', () => {
  it('la firma guardada se verifica sobre el contenido canónico reconstruido y el código corto tiene su forma', async () => {
    const j = await crearJefe();
    const sol = await solicitudPendiente();
    const t = await entrarJefe(j);
    desfase = 30_000;
    try {
      const r = await post('/prueba/resolver', { id: sol.id, codigoTotp: codigo(j.secreto, 1) }, t);
      expect(r.statusCode).toBe(200);
      const filas = await resolucionesDe(sol.id);
      expect(filas).toHaveLength(1);
      const f = filas[0]!;
      const contenido = contenidoFirmado(f, j.usuario);
      expect(verificarFirma(contenido, f.firma, firmador.llavePublicaPem())).toBe(true);
      // Un byte distinto en el motivo invalida la firma.
      expect(verificarFirma(contenidoFirmado({ ...f, motivo: `${f.motivo}.` }, j.usuario), f.firma, firmador.llavePublicaPem())).toBe(false);
      expect(f.codigo_corto).toMatch(/^FD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
      expect(f.codigo_corto).toBe(codigoCorto(createHash('sha256').update(contenido).digest()));
      expect(r.json()).toEqual({ codigoCorto: f.codigo_corto });
      expect(f.id_llave).toMatch(/^[0-9a-f]{16}$/);
      expect(f.usuario_id).toBe(j.id);
    } finally {
      desfase = 0;
    }
  });

  it('verificar_cadena(resoluciones) queda vacío', async () => {
    const rows = await cadenaRota();
    expect(rows).toEqual([]);
  });
});

describe('confirmación con el segundo factor', () => {
  it('sin confirmación da 403; con código correcto 200 y guarda confirmado_mfa_en; sin código dentro de 5 min 200; a los 5 min 1 s 403', async () => {
    const j = await crearJefe();
    const [s1, s2, s3] = [await solicitudPendiente(), await solicitudPendiente(), await solicitudPendiente()];
    const t1 = await entrarJefe(j);

    const sin = await post('/prueba/resolver', { id: s1.id }, t1);
    expect(sin.statusCode).toBe(403);
    expect(sin.json()).toEqual({ error: MENSAJE_FIRMA, codigo: 'confirmar_firma' });
    expect(await resolucionesDe(s1.id)).toHaveLength(0);

    const mal = await post('/prueba/resolver', { id: s1.id, codigoTotp: '000000' }, t1);
    expect(mal.statusCode).toBe(400);
    expect(mal.json()).toEqual({ error: 'Código incorrecto.' });

    desfase = 30_000;
    try {
      const antes = Date.now() + desfase;
      const ok = await post('/prueba/resolver', { id: s1.id, codigoTotp: codigo(j.secreto, 1) }, t1);
      expect(ok.statusCode).toBe(200);
      const t2 = tokenDe(ok);
      expect(t2).not.toBe('');
      expect(t2).not.toBe(t1);
      const sesion = await leerSesion(redis, t2, () => Date.now() + desfase);
      expect(sesion?.confirmadoMfaHasta).toBeGreaterThanOrEqual(antes + 5 * MIN);
      const [f1] = await resolucionesDe(s1.id);
      expect(Math.abs(f1!.confirmado_mfa_en.getTime() - sesion!.confirmadoMfaEn!)).toBeLessThan(5);

      // Dentro de la ventana no se pide código y la resolución conserva la confirmación original.
      desfase += 4 * MIN;
      const dentro = await post('/prueba/resolver', { id: s2.id }, t2);
      expect(dentro.statusCode).toBe(200);
      const [f2] = await resolucionesDe(s2.id);
      expect(f2!.confirmado_mfa_en.getTime()).toBe(f1!.confirmado_mfa_en.getTime());

      // A los 5 min 1 s de la confirmación, la ventana venció.
      desfase = 30_000 + 5 * MIN + 1_000;
      const fuera = await post('/prueba/resolver', { id: s3.id }, t2);
      expect(fuera.statusCode).toBe(403);
      expect(fuera.json()).toEqual({ error: MENSAJE_FIRMA, codigo: 'confirmar_firma' });
      expect(await resolucionesDe(s3.id)).toHaveLength(0);
    } finally {
      desfase = 0;
    }
  });

  it('sin cookie, la ruta de resolución da 401', async () => {
    const t = await post('/prueba/resolver', { id: randomUUID() });
    expect(t.statusCode).toBe(401);
  });
});

describe('doble envío simultáneo', () => {
  it('deja una sola fila en resoluciones y la otra respuesta es 409', async () => {
    const j = await crearJefe();
    const sol = await solicitudPendiente();
    const t1 = await entrarJefe(j);
    desfase = 30_000;
    try {
      const abrir = await post('/auth/confirmar', { codigoTotp: codigo(j.secreto, 1) }, t1);
      expect(abrir.statusCode).toBe(200);
      const t2 = tokenDe(abrir);
      const [a, b] = await Promise.all([post('/prueba/resolver', { id: sol.id }, t2), post('/prueba/resolver', { id: sol.id }, t2)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const perdedora = a.statusCode === 409 ? a : b;
      expect(perdedora.json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
      expect(await resolucionesDe(sol.id)).toHaveLength(1);
    } finally {
      desfase = 0;
    }
    const rows = await cadenaRota();
    expect(rows).toEqual([]);
  });
});

describe('primera firma con código en el cuerpo', () => {
  it('dos envíos simultáneos con el mismo código válido: uno 200, otro 409, una fila y sin fallo en el límite', async () => {
    const j = await crearJefe();
    const sol = await solicitudPendiente();
    const t1 = await entrarJefe(j);
    desfase = 30_000;
    try {
      const c = codigo(j.secreto, 1);
      const [a, b] = await Promise.all([post('/prueba/resolver', { id: sol.id, codigoTotp: c }, t1), post('/prueba/resolver', { id: sol.id, codigoTotp: c }, t1)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const perdedora = a.statusCode === 409 ? a : b;
      expect(perdedora.json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
      expect(await resolucionesDe(sol.id)).toHaveLength(1);
      expect(await redis.exists('utoh:intentos:cuenta:totp:' + j.id)).toBe(0);
    } finally {
      desfase = 0;
    }
    expect(await cadenaRota()).toEqual([]);
  });
});

describe('rotación tras confirmar', () => {
  it('si el token ya no existe, la acción confirmada responde 200 sin rotar y borra la cookie', async () => {
    const j = await crearJefe();
    const t1 = await entrarJefe(j);
    desfase = 30_000;
    try {
      const r = await post('/prueba/firma-purga', { codigoTotp: codigo(j.secreto, 1) }, t1);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ ok: true });
      expect(r.cookies.find((c) => c.name === COOKIE)?.value ?? '').toBe('');
    } finally {
      desfase = 0;
    }
  });
});

describe('registro de rutas con confirmacionTotp', () => {
  it('falla al registrar si el cuerpo no declara codigoTotp opcional', async () => {
    await expect(crearServidor({
      config,
      db: dbComo('app'),
      redis,
      cifrador,
      firmador,
      registrarRutasExtra: (a) => {
        ruta(a, {
          metodo: 'POST',
          url: '/prueba/mala',
          capacidad: 'decide',
          apartado: () => '1',
          confirmacionTotp: true,
          cuerpo: z.strictObject({ id: z.string() }),
          respuesta: z.object({ ok: z.boolean() }),
          manejar: () => Promise.resolve({ ok: true }),
        });
      },
    })).rejects.toThrow(/codigoTotp/);
  });
});
