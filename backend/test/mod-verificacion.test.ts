import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonico } from '../src/cripto/canonico.js';
import { verificarFirma } from '../src/firma/firmador.js';
import { crearServidor } from '../src/http/servidor.js';
import { dbComo } from './ayuda.js';
import { conFormulario, COOKIE, hex, montarEntorno, ORIGEN, type Entorno, type Usuario } from './ayuda-importaciones.js';

const AF = 2013;
const NO_ENCONTRADO = 'No se encontró el comprobante.';
const LIMITE = 'Demasiadas consultas. Intenta de nuevo en un minuto.';
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

const tokenDe = (r: { cookies: { name: string; value: string }[] }): string => r.cookies.find((c) => c.name === COOKIE)?.value ?? '';

// Una petición pública desde una IP dada (sin cookie).
function verificar(codigo: string, ip: string) {
  return env.app.inject({ method: 'GET', url: `/api/v1/verificar/${codigo}`, headers: { origin: ORIGEN }, remoteAddress: ip });
}
const ipNueva = (): string => `${11 + (randomBytes(1)[0]! % 200)}.${randomBytes(1)[0]!}.${randomBytes(1)[0]!}.${1 + (randomBytes(1)[0]! % 250)}`;

interface Aprobada {
  jefe: Usuario;
  empresa: Awaited<ReturnType<Entorno['empresaActiva']>>;
  tokenEmpresa: string;
  tokenJefe: string;
  importacionId: string;
  codigo: string;
}

async function importacionAprobada(): Promise<Aprobada> {
  const empresa = await env.empresaActiva('1');
  const sus = await env.sustancia('1', 2.5);
  await env.cuota(empresa.empresaId, sus.id, AF, 50);
  const tokenEmpresa = await env.entrar(empresa);
  const s = await env.post('/importaciones', conFormulario({ apartado: '1', sustanciaId: sus.id, cantidad: 2, fechaOrden: `${AF}-06-15` }), tokenEmpresa);
  expect(s.statusCode, s.body).toBe(201);
  const jefe = await env.crearUsuario('jefe');
  const tokenJefe = await env.entrar(jefe);
  const importacionId = s.json<{ id: string }>().id;
  const r = await env.conReloj(() => env.post(`/importaciones/${importacionId}/resolver`, { decision: 'aprobada', motivo: 'Cumple «requisitos»', codigoTotp: env.codigo(jefe) }, tokenJefe));
  expect(r.statusCode, r.body).toBe(200);
  return { jefe, empresa, tokenEmpresa, tokenJefe: tokenDe(r), importacionId, codigo: r.json<{ codigoCorto: string }>().codigoCorto };
}

function llaves(valor: unknown, acumulado: string[] = []): string[] {
  if (Array.isArray(valor)) valor.forEach((v) => llaves(v, acumulado));
  else if (valor !== null && typeof valor === 'object') {
    for (const [k, v] of Object.entries(valor)) {
      acumulado.push(k);
      llaves(v, acumulado);
    }
  }
  return acumulado;
}

describe('GET /verificar/:codigo', () => {
  let a: Aprobada;
  beforeAll(async () => {
    a = await importacionAprobada();
  });

  it('una importación aprobada: contrato 2, firma verificable con la llave pública y comprobante', async () => {
    const r = await verificar(a.codigo, ipNueva());
    expect(r.statusCode, r.body).toBe(200);
    const cuerpo = r.json<{
      codigoCorto: string; contrato: number; importada: boolean; firmado: Record<string, unknown>; firma: string; idLlave: string; fechaOriginal: string | null;
      comprobante: Record<string, unknown>;
    }>();
    expect(cuerpo.codigoCorto).toBe(a.codigo);
    expect(cuerpo.contrato).toBe(2);
    expect(cuerpo.importada).toBe(false);
    expect(cuerpo.fechaOriginal).toBeNull();
    expect(cuerpo.firmado.v).toBe(2);
    expect(cuerpo.firmado.usuario).toBe(a.jefe.usuario);
    expect(cuerpo.firmado.tipo_objeto).toBe('importacion');
    expect(cuerpo.firmado.empresa_id).toBe(a.empresa.empresaId);
    expect(cuerpo.comprobante.estadoActual).toBe('aprobada');
    expect(cuerpo.comprobante.decision).toBe('aprobada');
    expect(cuerpo.comprobante.empresa).toBe(a.empresa.nombre);
    expect(cuerpo.comprobante.anioFiscal).toBe(AF);
    expect(cuerpo.comprobante.cantidad).toBe(2);
    expect(cuerpo.comprobante.tco2).toBe(5);
    expect(String(cuerpo.comprobante.folio)).toMatch(/^UTOH-/);
    // El folio que cubre la firma es el de la solicitud, distinto del folio UTOH.
    expect(String(cuerpo.comprobante.folioSolicitud)).toMatch(/^SOL-IMP-/);
    expect(cuerpo.comprobante.folioSolicitud).toBe(cuerpo.firmado.folio);
    expect(Object.keys(cuerpo.comprobante).sort()).toEqual(['anioFiscal', 'apartado', 'cantidad', 'decision', 'descripcion', 'empresa', 'estadoActual', 'fechaOrden', 'folio', 'folioSolicitud', 'fraccion', 'sustancia', 'tco2']);

    const llave = await env.app.inject({ method: 'GET', url: '/api/v1/llave-publica', remoteAddress: ipNueva() });
    expect(llave.statusCode).toBe(200);
    const { pem, idLlave } = llave.json<{ pem: string; idLlave: string }>();
    expect(pem).toBe(env.firmador.llavePublicaPem());
    expect(idLlave).toBe(cuerpo.idLlave);
    expect(cuerpo.firmado.id_llave).toBe(idLlave);
    expect(verificarFirma(Buffer.from(canonico(cuerpo.firmado)), Buffer.from(cuerpo.firma, 'base64'), pem)).toBe(true);
    // Un campo distinto invalida la firma.
    expect(verificarFirma(Buffer.from(canonico({ ...cuerpo.firmado, motivo: 'otro' })), Buffer.from(cuerpo.firma, 'base64'), pem)).toBe(false);
  });

  it('tras anularla, el mismo código da estadoActual anulada y decision aprobada', async () => {
    const r = await env.post(`/importaciones/${a.importacionId}/anular`, { motivo: 'Error de captura' }, a.tokenJefe);
    expect(r.statusCode, r.body).toBe(200);
    const anulacion = r.json<{ codigoCorto: string }>().codigoCorto;
    const v = await verificar(a.codigo, ipNueva());
    expect(v.json<{ comprobante: Record<string, unknown> }>().comprobante).toMatchObject({ estadoActual: 'anulada', decision: 'aprobada' });
    const w = await verificar(anulacion, ipNueva());
    expect(w.json<{ comprobante: Record<string, unknown>; firmado: Record<string, unknown> }>()).toMatchObject({ comprobante: { estadoActual: 'anulada', decision: 'anulada' }, firmado: { decision: 'anulada' } });
  });

  it('la respuesta no trae datos personales ni de la cadena a ninguna profundidad', async () => {
    const r = await verificar(a.codigo, ipNueva());
    const todas = llaves(r.json());
    for (const prohibida of ['hash', 'usuario_id', 'representante', 'telefono', 'direccion', 'rtn', 'correo']) expect(todas).not.toContain(prohibida);
  });

  it('un código inexistente da 404 y uno mal formado 400', async () => {
    const no = await verificar('FD-0000-0000-0000-0000', ipNueva());
    expect(no.statusCode).toBe(404);
    expect(no.json()).toEqual({ error: NO_ENCONTRADO });
    const mal = await verificar('hola', ipNueva());
    expect(mal.statusCode).toBe(400);
    const minusculas = await verificar(a.codigo.toLowerCase(), ipNueva());
    expect(minusculas.statusCode).toBe(400);
  });

  it('la consulta 31 desde la misma IP en un minuto da 429', async () => {
    const ip = ipNueva();
    for (let i = 0; i < 30; i += 1) expect((await verificar('FD-0000-0000-0000-0000', ip)).statusCode).toBe(404);
    const r = await verificar('FD-0000-0000-0000-0000', ip);
    expect(r.statusCode).toBe(429);
    expect(r.json()).toEqual({ error: LIMITE });
    // Otra IP no se ve afectada.
    expect((await verificar(a.codigo, ipNueva())).statusCode).toBe(200);
  });

  it('una fila importada no trae firma ni contenido firmado y muestra su fecha original', async () => {
    const codigo = `FD-${hex(2)}-${hex(2)}-${hex(2)}-${hex(2)}`.toUpperCase();
    await env.consulta(sql`insert into utoh.resoluciones
      (tipo_objeto, objeto_id, folio, decision, motivo, importada, fecha_original, usuario_nombre, contrato_firma, codigo_corto, hash_anterior)
      values ('registro', ${randomUUID()}::uuid, 'SOL-REG-2013-000001', 'aprobada', 'Histórica', true, '2025-03-04T10:00:00Z', 'ing.antiguo', 2, ${codigo}, null)`);
    const r = await verificar(codigo, ipNueva());
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ contrato: 2, importada: true, firmado: null, firma: null, idLlave: null, fechaOriginal: '2025-03-04T10:00:00.000Z', comprobante: null });
  });
});

describe('encabezados y proxy', () => {
  it('200, 404 y 429 salen con Cache-Control: no-store', async () => {
    const a = await importacionAprobada();
    const ip = ipNueva();
    expect((await verificar(a.codigo, ip)).headers['cache-control']).toBe('no-store');
    expect((await verificar('FD-0000-0000-0000-0000', ip)).headers['cache-control']).toBe('no-store');
    for (let i = 0; i < 30; i += 1) await verificar('FD-0000-0000-0000-0000', ip);
    const limite = await verificar('FD-0000-0000-0000-0000', ip);
    expect(limite.statusCode).toBe(429);
    expect(limite.headers['cache-control']).toBe('no-store');
    // Retry-After: lo que le falta a la ventana de un minuto; CORS deja que el frontend lo lea.
    const espera = Number(limite.headers['retry-after']);
    expect(espera).toBeGreaterThan(0);
    expect(espera).toBeLessThanOrEqual(60);
    expect(String(limite.headers['access-control-expose-headers']).toLowerCase()).toContain('retry-after');
  });

  const conXff = (app: typeof env.app, xff: string) => app.inject({
    method: 'GET', url: '/api/v1/verificar/FD-0000-0000-0000-0000', headers: { origin: ORIGEN, 'x-forwarded-for': xff }, remoteAddress: '10.9.8.7',
  });
  const xffNueva = (): string => `${ipNueva()}`;
  // Una IP que no es de una red privada ni de loopback (ahí estaría el proxy de confianza).
  const ipPublica = (): string => {
    for (;;) {
      const ip = ipNueva();
      if (!/^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip)) return ip;
    }
  };

  it('sin CONFIANZA_PROXY se ignora X-Forwarded-For: todos comparten el límite de la conexión', async () => {
    expect(env.config.confiarProxy).toBe(false);
    const ip = ipNueva();
    const base = { method: 'GET' as const, url: '/api/v1/verificar/FD-0000-0000-0000-0000', headers: { origin: ORIGEN }, remoteAddress: ip };
    for (let i = 0; i < 30; i += 1) await env.app.inject({ ...base, headers: { ...base.headers, 'x-forwarded-for': xffNueva() } });
    const r = await env.app.inject({ ...base, headers: { ...base.headers, 'x-forwarded-for': xffNueva() } });
    expect(r.statusCode).toBe(429);
  });

  it('con CONFIANZA_PROXY el límite es por la IP de X-Forwarded-For', async () => {
    const app = await crearServidor({ config: { ...env.config, confiarProxy: ['uniquelocal'] }, db: dbComo('app'), redis: env.redis, cifrador: env.cifrador, firmador: env.firmador });
    try {
      const visitante = ipPublica();
      for (let i = 0; i < 30; i += 1) expect((await conXff(app, visitante)).statusCode).toBe(404);
      expect((await conXff(app, visitante)).statusCode).toBe(429);
      // Otro visitante detrás del mismo proxy no se ve afectado.
      expect((await conXff(app, xffNueva())).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('con CONFIANZA_PROXY un cliente no falsea su IP anteponiendo entradas a X-Forwarded-For', async () => {
    // El proxy agrega la IP real al final de lo que mandó el cliente: solo esa cuenta.
    const app = await crearServidor({ config: { ...env.config, confiarProxy: ['uniquelocal'] }, db: dbComo('app'), redis: env.redis, cifrador: env.cifrador, firmador: env.firmador });
    try {
      const real = ipPublica();
      for (let i = 0; i < 30; i += 1) expect((await conXff(app, `${xffNueva()}, ${real}`)).statusCode).toBe(404);
      expect((await conXff(app, `${xffNueva()}, ${real}`)).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe('resolucion y anulacion en las respuestas', () => {
  it('GET /importaciones trae resolucion con quién la firmó y anulacion nula', async () => {
    const a = await importacionAprobada();
    const r = await env.get('/importaciones', a.tokenEmpresa);
    expect(r.statusCode).toBe(200);
    const fila = r.json<{ id: string; resolucion: Record<string, unknown> | null; anulacion: unknown }[]>().find((i) => i.id === a.importacionId);
    expect(fila?.resolucion).toEqual({
      codigoCorto: a.codigo, decision: 'aprobada', motivo: 'Cumple «requisitos»', por: a.jefe.usuario, creadaEn: expect.stringMatching(/Z$/) as string, importada: false,
    });
    expect(fila?.anulacion).toBeNull();
    const an = await env.post(`/importaciones/${a.importacionId}/anular`, { motivo: 'Duplicada' }, a.tokenJefe);
    expect(an.statusCode, an.body).toBe(200);
    const despues = (await env.get('/importaciones', a.tokenEmpresa)).json<{ id: string; resolucion: { codigoCorto: string }; anulacion: Record<string, unknown> }[]>().find((i) => i.id === a.importacionId);
    expect(despues?.resolucion.codigoCorto).toBe(a.codigo);
    expect(despues?.anulacion).toMatchObject({ codigoCorto: an.json<{ codigoCorto: string }>().codigoCorto, motivo: 'Duplicada', por: a.jefe.usuario, importada: false });
    expect(Object.keys(despues?.anulacion ?? {}).sort()).toEqual(['codigoCorto', 'creadaEn', 'importada', 'motivo', 'por']);
    // La respuesta de la propia acción también las trae.
    expect(an.json<{ resolucion: unknown; anulacion: unknown }>().anulacion).not.toBeNull();
  });

  it('GET /registro/solicitudes trae resolucion en una solicitud resuelta y null en una pendiente', async () => {
    const jefe = await env.crearUsuario('jefe');
    const empresa = await env.empresaActiva('1');
    const [pendiente, resuelta] = [randomUUID(), randomUUID()];
    const n = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
    await env.consulta(sql`insert into utoh.solicitudes_registro (id, folio, empresa_id, apartado) values (${pendiente}::uuid, ${`SOL-REG-2096-${n()}`}, ${empresa.empresaId}::uuid, '2')`);
    await env.consulta(sql`insert into utoh.solicitudes_registro (id, folio, empresa_id, apartado) values (${resuelta}::uuid, ${`SOL-REG-2096-${n()}`}, ${empresa.empresaId}::uuid, '3')`);
    const token = await env.entrar(jefe);
    const r = await env.conReloj(() => env.post(`/registro/solicitudes/${resuelta}/resolver`, { decision: 'rechazada', motivo: 'Falta el RTN', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json<{ resolucion: unknown }>().resolucion).not.toBeNull();
    const lista = await env.get('/registro/solicitudes?limite=200', tokenDe(r));
    const filas = lista.json<{ id: string; resolucion: Record<string, unknown> | null }[]>();
    expect(filas.find((s) => s.id === pendiente)?.resolucion).toBeNull();
    expect(filas.find((s) => s.id === resuelta)?.resolucion).toEqual({
      codigoCorto: r.json<{ codigoCorto: string }>().codigoCorto, decision: 'rechazada', motivo: 'Falta el RTN', por: jefe.usuario, creadaEn: expect.stringMatching(/Z$/) as string, importada: false,
    });
  });
});
