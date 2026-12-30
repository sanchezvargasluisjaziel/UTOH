import { generateKeyPairSync, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Redis } from 'ioredis';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { hashContrasena } from '../src/auth/contrasenas.js';
import { codigoEn, generarSecreto, guardarSecreto, pasoActual } from '../src/auth/totp.js';
import { cargarConfigApi, type ConfigApi } from '../src/config/index.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';
import { crearCifrador, type Cifrador } from '../src/cripto/cifrado.js';
import { conContexto } from '../src/db/contexto.js';
import type { BD, RolUsuario } from '../src/db/tipos.js';
import type { Firmador } from '../src/firma/firmador.js';
import { crearFirmadorLocal } from '../src/firma/local.js';
import { crearServidor } from '../src/http/servidor.js';
import { crearRedis } from '../src/redis.js';
import { cargarEnv, cerrarTodas, dbComo, urlPruebas } from './ayuda.js';

export const ORIGEN = 'http://127.0.0.1:8080';
export const COOKIE = '__Host-utoh_sesion';
export const PASS = 'caballo correcto batería grapa';
export const SISTEMA = { rol: 'sistema', usuarioId: null, empresaId: null, apartado: null } as const;
export const NO_PERMISO = 'No tienes permiso para esta acción.';

export const hex = (n = 4): string => randomBytes(n).toString('hex');

/** Un formulario oficial válido cuyos envases suman esas toneladas (en el apartado 3, sin sustancia ni envases). */
export function formularioPrueba(tm: number, apartado = '1'): Record<string, unknown> {
  const centesimas = Math.round(tm * 100_000);
  const envase = centesimas <= 10_000_000 ? { cantidad: 1, pesoKg: centesimas / 100 } : { cantidad: tm * 10, pesoKg: 100 };
  return {
    personaAutorizada: 'María José Ñáñez',
    dniAutorizada: '0801-1990-12345',
    sustancia: apartado === '3' ? null : {
      tipo: 'pura', codigoAshrae: 'R-22', nombreQuimico: 'Clorodifluorometano', nombreComercial: 'Freón 22', tipoUso: 'Refrigeración',
      fabricante: 'Química del Istmo', paisFabricacion: 'China',
    },
    envases: apartado === '3' ? null : [{ tipo: 'cilindro', descripcion: null, ...envase }],
    paisProcedencia: 'Panamá',
    proveedor: { nombre: 'Proveedor Uno S.A.', direccion: 'Zona Libre de Colón', correo: 'ventas@proveedor.test', factura: 'F-001' },
    transporte: { medio: 'maritimo', puertoEmbarque: 'Balboa' },
    ingreso: { aduanaIngreso: 'Puerto Cortés', aduanaAforo: 'La Mesa', almacenFiscal: null, agenciaAduanera: 'Aduanas del Norte', transitoInterno: false, destinoFinal: null },
  };
}

/**
 * Completa el cuerpo de una solicitud con lo que pide el formulario oficial, salvo lo que ya traiga. La
 * llegada es el mismo día de la orden: así la vigencia que se espera sigue contando desde esa fecha.
 */
export function conFormulario(cuerpo: Record<string, unknown>): Record<string, unknown> {
  return { fechaLlegada: cuerpo['fechaOrden'], formulario: formularioPrueba(Number(cuerpo['cantidad']), String(cuerpo['apartado'])), ...cuerpo };
}

export const PDF = Buffer.from('%PDF-1.7\ncontenido de prueba\n%%EOF\n', 'latin1');
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('datos')]);
export const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('datos')]);

export interface Subida {
  tipo?: string;
  nombre?: string;
  mime?: string | null;
  contenido?: Buffer | undefined;
}

export interface Usuario {
  id: string;
  usuario: string;
  secreto: string | null;
  empresaId: string | null;
}

export type Empresa = Usuario & { empresaId: string; nombre: string };

export interface Entorno {
  app: FastifyInstance;
  redis: Redis;
  config: ConfigApi;
  dueno: Kysely<BD>;
  dbApp: Kysely<BD>;
  cifrador: Cifrador;
  firmador: Firmador;
  post(url: string, cuerpo: unknown, token?: string): Promise<LightMyRequestResponse>;
  get(url: string, token?: string): Promise<LightMyRequestResponse>;
  /** Sube un documento con el archivo como cuerpo (por omisión, un PDF de factura). */
  subir(importacionId: string, d: Subida, token?: string): Promise<LightMyRequestResponse>;
  consulta<T = Record<string, unknown>>(q: RawBuilder<unknown>): Promise<T[]>;
  crearUsuario(rol: RolUsuario, empresaId?: string | null): Promise<Usuario>;
  entrar(u: Usuario): Promise<string>;
  empresaActiva(aprobado?: string): Promise<Empresa>;
  /** Sustancia con nombre aleatorio (en el apartado 1 puede llevar PCG). */
  sustancia(apartado: string, pcg?: number | null): Promise<{ id: string; nombre: string }>;
  /** Cuota del apartado 1 (agrega el año fiscal si hace falta). */
  cuota(empresaId: string, sustanciaId: string, anio: number, limiteTm: number, limiteTco2?: number | null): Promise<string>;
  /**
   * Inserta una importación del apartado 1 saltándose los disparadores (conexión de superusuario de
   * pruebas con session_replication_role = replica): sirve para sembrar estados que las reglas de la
   * base no dejan crear, como dos pendientes que rebasan la cuota.
   */
  sembrar(d: { empresaId: string; sustanciaId: string; cantidad: number; anio: number; estado: 'pendiente' | 'aprobada' }): Promise<string>;
  /** Un código TOTP vigente para el reloj de la API adelantado un paso (ver conReloj). */
  codigo(u: Usuario): string;
  /** Corre fn con el reloj de la API 30 s adelante, para usar códigos del paso siguiente. */
  conReloj<T>(fn: () => Promise<T>): Promise<T>;
  cerrar(): Promise<void>;
}

export async function montarEntorno(): Promise<Entorno> {
  cargarEnv();
  const config = cargarConfigApi({ ...process.env, ENTORNO: 'pruebas', DATABASE_URL_APP: urlPruebas('app'), ORIGENES_PERMITIDOS: ORIGEN });
  const redis = crearRedis(config.redisUrl);
  const dueno = dbComo('dueno');
  // Las pruebas piden importaciones de años lejanos para no mezclarse; una empresa no los abre, la UTOH sí.
  await sql`insert into utoh.anios_fiscales (anio) values (2077), (2078), (2098), (2099) on conflict do nothing`.execute(dueno);
  const dbApp = dbComo('app');
  const cifrador = crearCifrador(LLAVE_DATOS_PRUEBAS);
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const firmador = crearFirmadorLocal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  let desfase = 0;
  const app = await crearServidor({ config, db: dbComo('app'), redis, cifrador, firmador, reloj: () => new Date(Date.now() + desfase) });

  let contadorIp = 0;
  const baseIp = randomBytes(2);
  const ip = (): string => {
    contadorIp += 1;
    return `${11 + (baseIp[0]! % 200)}.${baseIp[1]!}.${Math.floor(contadorIp / 250) % 250}.${contadorIp % 250}`;
  };
  const usados = new Set<string>();
  // RTN aleatorio de 14 dígitos que ninguna otra prueba usa (prefijo 0801-2096).
  const rtnAleatorio = (): string => {
    for (;;) {
      const r = `0801-2096-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
      if (!usados.has(r)) {
        usados.add(r);
        return r;
      }
    }
  };

  const peticion = (metodo: 'GET' | 'POST', url: string, cuerpo?: unknown, token?: string) =>
    app.inject({
      method: metodo,
      url: `/api/v1${url}`,
      headers: { origin: ORIGEN, ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
      ...(cuerpo === undefined ? {} : { payload: cuerpo as object }),
      remoteAddress: ip(),
    });
  const post: Entorno['post'] = (url, cuerpo, token) => peticion('POST', url, cuerpo, token);
  const get: Entorno['get'] = (url, token) => peticion('GET', url, undefined, token);
  const subir: Entorno['subir'] = (importacionId, d, token) => {
    const { tipo = 'factura', nombre = 'factura.pdf', mime = 'application/pdf' } = d;
    const contenido = 'contenido' in d ? d.contenido : PDF;
    return app.inject({
      method: 'POST',
      url: `/api/v1/importaciones/${importacionId}/adjuntos?${new URLSearchParams({ tipo, nombre }).toString()}`,
      headers: { origin: ORIGEN, ...(mime === null ? {} : { 'content-type': mime }), ...(token ? { cookie: `${COOKIE}=${token}` } : {}) },
      ...(contenido === undefined ? {} : { payload: contenido }),
      remoteAddress: ip(),
    });
  };
  const tokenDe = (r: { cookies: { name: string; value: string }[] }): string => r.cookies.find((c) => c.name === COOKIE)?.value ?? '';

  const consulta: Entorno['consulta'] = async <T>(q: RawBuilder<unknown>) =>
    conContexto(dueno, SISTEMA, async (trx) => (await q.execute(trx)).rows as T[]);

  const crearUsuario: Entorno['crearUsuario'] = async (rol, empresaId = null) => {
    const usuario = `t10-${rol}-${hex()}`;
    const id = randomUUID();
    const hash = await hashContrasena(PASS);
    const mfa = rol !== 'empresa';
    const secreto = mfa ? generarSecreto() : null;
    await conContexto(dueno, SISTEMA, async (trx) => {
      await sql`insert into utoh.usuarios (id, usuario, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)
        values (${id}::uuid, ${usuario}, ${hash}, ${rol}, ${empresaId}::uuid, true, ${mfa}, false)`.execute(trx);
      if (secreto) await guardarSecreto(trx, cifrador, id, secreto);
    });
    return { id, usuario, secreto, empresaId };
  };

  const entrar: Entorno['entrar'] = async (u) => {
    const e = await post('/auth/entrar', { usuario: u.usuario, contrasena: PASS });
    if (!u.secreto) return tokenDe(e);
    const t = await post('/auth/totp', { codigoTotp: codigoEn(u.secreto, pasoActual(new Date())) }, tokenDe(e));
    return tokenDe(t);
  };

  const empresaActiva: Entorno['empresaActiva'] = async (aprobado = '1') => {
    const empresaId = randomUUID();
    const nombre = `Activa t10 ${hex(6)}`;
    await conContexto(dueno, SISTEMA, async (trx) => {
      await sql`insert into utoh.empresas (id, nombre, rtn, estado) values (${empresaId}::uuid, ${nombre}, ${rtnAleatorio()}, 'activa')`.execute(trx);
      // Contexto sistema: la base no revisa el folio, pero se pide a siguiente_numero para que nunca
      // choque con uno que emita la API ni con el de otra prueba.
      await sql`insert into utoh.solicitudes_registro (folio, empresa_id, apartado, estado, resuelta_en)
        values ('SOL-REG-2096-' || lpad(utoh.siguiente_numero('SOL-REG-2096')::text, 6, '0'), ${empresaId}::uuid, ${aprobado}, 'pendiente', null)`.execute(trx);
      await sql`update utoh.solicitudes_registro set estado = 'aprobada' where empresa_id = ${empresaId}::uuid`.execute(trx);
    });
    const u = await crearUsuario('empresa', empresaId);
    return { ...u, empresaId, nombre };
  };

  const sustancia: Entorno['sustancia'] = async (apartado, pcg = null) => {
    const nombre = `Sust t10 ${hex(6)}`;
    const filas = await consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg)
      values (${apartado}, ${nombre}, '2903.39.10.00', ${pcg}) returning id`);
    return { id: filas[0]!.id, nombre };
  };

  const cuota: Entorno['cuota'] = async (empresaId, sustanciaId, anio, limiteTm, limiteTco2 = null) => {
    const filas = await conContexto(dueno, SISTEMA, async (trx) => {
      await sql`insert into utoh.anios_fiscales (anio) values (${anio}) on conflict do nothing`.execute(trx);
      return (await sql<{ id: string }>`insert into utoh.cuotas (empresa_id, sustancia_id, anio, limite_tm, limite_tco2)
        values (${empresaId}::uuid, ${sustanciaId}::uuid, ${anio}, ${limiteTm}, ${limiteTco2}) returning id`.execute(trx)).rows;
    });
    return filas[0]!.id;
  };

  const superDb = dbComo('super');
  const sembrar: Entorno['sembrar'] = async (d) => {
    const n = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
    const aprobada = d.estado === 'aprobada';
    return superDb.transaction().execute(async (trx) => {
      // El folio de solicitud lo emite siguiente_numero, como en la API: así no choca con los que
      // ella emita después en el mismo año.
      const { rows: numero } = await sql<{ n: string }>`select utoh.siguiente_numero(${`SOL-IMP-${d.anio}-M1`})::text as n`.execute(trx);
      await sql`set local session_replication_role = replica`.execute(trx);
      const { rows } = await sql<{ id: string }>`insert into utoh.importaciones
        (folio_solicitud, folio_utoh, codigo_autorizacion, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, estado, resuelta_en)
        values (${`SOL-IMP-${d.anio}-M1-${String(numero[0]?.n).padStart(6, '0')}`}, ${aprobada ? `UTOH-${d.anio}-M1-${n()}` : null}, ${aprobada ? `${hex(2)}-${hex(2)}-${hex(2)}-UTOH-${hex(2)}`.toUpperCase() : null},
          ${d.empresaId}::uuid, '1', ${d.sustanciaId}::uuid, '2903.39.10.00', ${d.cantidad}, ${`${d.anio}-06-15`}::date, ${d.estado}, ${aprobada ? sql`now()` : null})
        returning id`.execute(trx);
      return (rows[0] as { id: string }).id;
    });
  };

  return {
    app, redis, config, dueno, dbApp, cifrador, firmador, post, get, subir, consulta, crearUsuario, entrar, empresaActiva, sustancia, cuota, sembrar,
    codigo: (u) => codigoEn(u.secreto as string, pasoActual(new Date()) + 1),
    conReloj: async (fn) => {
      desfase = 30_000;
      try {
        return await fn();
      } finally {
        desfase = 0;
      }
    },
    cerrar: async () => {
      await app.close();
      await redis.quit();
      await cerrarTodas();
    },
  };
}
