import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cargarConfigImportacion } from '../src/config/index.js';
import { conContexto } from '../src/db/contexto.js';
import { urlPruebas, dbComo } from './ayuda.js';
import { conFormulario, formularioPrueba, hex, montarEntorno, SISTEMA, type Entorno } from './ayuda-importaciones.js';
import { LLAVE_DATOS_PRUEBAS } from './llave.js';

const RAIZ = resolve(fileURLToPath(new URL('..', import.meta.url)));
// eslint-disable-next-line security/detect-non-literal-fs-filename -- archivo fijo de las pruebas
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/respaldo-demo-v2.json', import.meta.url), 'utf8')) as Respaldo;
const LINEA_CSV = 'Contraseñas temporales: ';

type Registro = Record<string, unknown>;
interface Respaldo {
  companies: Registro[];
  substances: Registro[];
  fiscalYears: Registro[];
  quotas: Registro[];
  imports: Registro[];
  auditLogs: Registro[];
  users: Registro[];
  registrationRequests: Registro[];
  counters: Registro;
  signatureChain: Registro;
}

const codigoCorto = (): string => `FD-${hex(2)}-${hex(2)}-${hex(2)}-${hex(2)}`.toUpperCase();
const seis = (): string => String(randomInt(500_000, 1_000_000)).padStart(6, '0');

/**
 * El respaldo de demostración con nombres, RTN, correos, usuarios, folios y años aleatorios por
 * corrida (la base de pruebas se comparte entre archivos). Años: un año libre Y (2032-2046) en lugar
 * de 2026, con 2025 y 2027 movidos a Y-1 e Y+1. Agrega dos resoluciones firmadas (con short).
 */
function transformar(suf: string, anio: number): Respaldo {
  const r = structuredClone(FIXTURE);
  const cambioAnio = (a: number): number => a - 2026 + anio;
  const fecha = (f: unknown): unknown => (typeof f === 'string' && /^\d{4}-/.test(f) ? `${cambioAnio(Number(f.slice(0, 4)))}${f.slice(4)}` : f);
  const sustancia = (n: unknown): string => `${String(n)} ${suf}`;
  const empresa = (n: unknown): string => `${String(n)} ${suf}`;
  const correo = (c: unknown): unknown => (typeof c === 'string' && c.includes('@') ? c.replace('@', `.${suf}@`) : c);

  r.substances.forEach((s) => (s['name'] = sustancia(s['name'])));
  r.fiscalYears.forEach((y) => (y['year'] = cambioAnio(Number(y['year']))));
  r.companies.forEach((c) => {
    c['name'] = empresa(c['name']);
    c['rtn'] = `0801-2095-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    c['email'] = correo(c['email']);
    if (Array.isArray(c['assignments'])) (c['assignments'] as Registro[]).forEach((a) => (a['substance'] = sustancia(a['substance'])));
  });
  r.quotas.forEach((q) => {
    q['company'] = empresa(q['company']);
    q['substance'] = sustancia(q['substance']);
    q['year'] = cambioAnio(Number(q['year']));
  });
  r.imports.forEach((i) => {
    i['company'] = empresa(i['company']);
    i['type'] = sustancia(i['type']);
    i['orderDate'] = fecha(i['orderDate']);
    i['arrivalDate'] = fecha(i['arrivalDate']);
    i['fiscalYear'] = cambioAnio(Number(i['fiscalYear']));
    i['requestFolio'] = `SOL-IMP-${anio}-M${String(i['module'])}-${seis()}`;
    i['trackingNumber'] = `UTOH-${anio}-M${String(i['module'])}-${seis()}`;
    i['authCode'] = `${hex(2)}-${hex(2)}-${hex(2)}-UTOH-${hex(2)}`.toUpperCase();
  });
  r.registrationRequests.forEach((s) => (s['folio'] = `SOL-REG-${anio}-${seis()}`));
  r.users.forEach((u) => {
    u['username'] = `${String(u['username'])}.${suf}`;
    u['email'] = correo(u['email']);
  });
  // Aprobada con un PCG distinto del vigente: lo histórico no se recalcula, aunque hoy rebase el límite automático.
  Object.assign(r.imports[1]!, { pcgAplicado: 6000, tco2: 1_800_000 });
  // Dos resoluciones firmadas en el navegador: una importación aprobada y un registro.
  Object.assign(r.imports[0]!['resolution'] as Registro, { short: codigoCorto(), by: 'jefe.anterior', at: '2026-11-20T16:30:00.000Z' });
  Object.assign(r.registrationRequests[0]!['resolution'] as Registro, { short: codigoCorto(), by: 'jefe.anterior', at: '2026-11-18T14:00:00.000Z' });
  // Una importación del apartado 2 con el formulario oficial y un documento, como los guarda la demostración.
  Object.assign(r.imports[2]!, {
    form: formularioPrueba(Number(r.imports[2]!['qty']), '2'),
    adjuntos: [{ id: 'doc_1', tipo: 'factura', nombre: 'factura.pdf', mime: 'application/pdf', tamano: 10, creadoEn: '2026-11-20T16:30:00.000Z' }],
  });
  return r;
}

interface Resultado {
  codigo: number | null;
  salida: string;
  error: string;
}

let env: Entorno;
let carpeta: string;
let archivoLlave: string;
let archivoRespaldo: string;
let respaldo: Respaldo;
let suf: string;
let anio: number;
let r22Id: string;
let simulacion: Resultado;
let importacion: Resultado;
let conteosAntes: Record<string, number>;
let conteosTrasSimular: Record<string, number>;
const csvs: string[] = [];

/** Corre scripts/respaldo-importar.ts como proceso aparte, con un entorno mínimo y explícito. */
function correr(args: string[], entorno: Record<string, string | undefined> = {}): Promise<Resultado> {
  const base: Record<string, string | undefined> = {
    PATH: process.env['PATH'],
    SystemRoot: process.env['SystemRoot'],
    ENTORNO: 'pruebas',
    DATABASE_URL_SISTEMA: urlPruebas('sistema'),
    REDIS_URL: process.env['REDIS_URL'],
    LLAVE_DATOS_ARCHIVO: archivoLlave,
    ...entorno,
  };
  const limpio = Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as Record<string, string>;
  return new Promise((listo, falla) => {
    const hijo = spawn(process.execPath, ['--import', 'tsx', 'scripts/respaldo-importar.ts', ...args], { cwd: RAIZ, env: limpio });
    let salida = '';
    let error = '';
    hijo.stdout.on('data', (d: Buffer) => (salida += d.toString()));
    hijo.stderr.on('data', (d: Buffer) => (error += d.toString()));
    hijo.on('error', falla);
    hijo.on('close', (codigo) => listo({ codigo, salida, error }));
  });
}

/** Conteos de lo que esta corrida importa (no de tablas globales: la base se comparte). */
async function conteos(): Promise<Record<string, number>> {
  const shorts = [respaldo.imports[0], respaldo.registrationRequests[0]].map((x) => (x!['resolution'] as Registro)['short'] as string);
  const [f] = await env.consulta<Record<string, string>>(sql`select
    (select count(*) from utoh.empresas where nombre like ${`% ${suf}`})::text as empresas,
    (select count(*) from utoh.usuarios where usuario::text like ${`%.${suf}`})::text as usuarios,
    (select count(*) from utoh.sustancias where nombre like ${`% ${suf}`})::text as sustancias,
    (select count(*) from utoh.cuotas c join utoh.empresas e on e.id = c.empresa_id where e.nombre like ${`% ${suf}`})::text as cuotas,
    (select count(*) from utoh.asignaciones a join utoh.empresas e on e.id = a.empresa_id where e.nombre like ${`% ${suf}`})::text as asignaciones,
    (select count(*) from utoh.solicitudes_registro s join utoh.empresas e on e.id = s.empresa_id where e.nombre like ${`% ${suf}`})::text as solicitudes,
    (select count(*) from utoh.importaciones i join utoh.empresas e on e.id = i.empresa_id where e.nombre like ${`% ${suf}`})::text as importaciones,
    (select count(*) from utoh.resoluciones where codigo_corto = any(${shorts}::text[]))::text as resoluciones,
    (select count(*) from utoh.bitacora b join utoh.empresas e on e.id = b.empresa_id where e.nombre like ${`% ${suf}`})::text as bitacora`);
  return Object.fromEntries(Object.entries(f!).map(([k, v]) => [k, Number(v)]));
}

const rutaCsv = (salida: string): string => {
  const linea = salida.split('\n').find((l) => l.startsWith(LINEA_CSV));
  expect(linea, 'la salida trae la ruta del CSV').toBeDefined();
  return (linea as string).slice(LINEA_CSV.length).trim();
};

const empresaDe = (nombre: string) => env.consulta<{ id: string; representante_cifrado: string; telefono_cifrado: string; direccion_cifrado: string; estado: string; rtn: string }>(
  sql`select id, representante_cifrado, telefono_cifrado, direccion_cifrado, estado, rtn from utoh.empresas where nombre = ${nombre}`);

beforeAll(async () => {
  env = await montarEntorno();
  carpeta = mkdtempSync(join(tmpdir(), 'utoh-respaldo-'));
  archivoLlave = join(carpeta, 'llave-datos.bin');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivos de la carpeta temporal de la prueba
  writeFileSync(archivoLlave, LLAVE_DATOS_PRUEBAS);
  suf = hex(4);
  anio = randomInt(2032, 2047);
  respaldo = transformar(suf, anio);
  archivoRespaldo = join(carpeta, 'respaldo.json');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivos de la carpeta temporal de la prueba
  writeFileSync(archivoRespaldo, JSON.stringify(respaldo));
  // Una sustancia que ya existe en la base (como las del catálogo sembrado) se reutiliza.
  const filas = await env.consulta<{ id: string }>(sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg, pcg_confirmado)
    values ('1', ${`R-22 ${suf}`}, '2903.71.00.00', 1810, true) returning id`);
  r22Id = filas[0]!.id;

  await env.consulta(sql`insert into utoh.sustancias (apartado, nombre, fraccion, pcg, pcg_confirmado, activo, baja_motivo, baja_en)
    values ('1', ${`R-123 ${suf}`}, '2903.79.00.00', 80, true, false, 'prueba', now())`);

  conteosAntes = await conteos();
  simulacion = await correr([archivoRespaldo]);
  conteosTrasSimular = await conteos();
  importacion = await correr([archivoRespaldo, '--confirmar']);
  if (importacion.codigo === 0) csvs.push(rutaCsv(importacion.salida));
}, 120_000);

afterAll(async () => {
  for (const c of csvs) rmSync(c, { force: true });
  rmSync(carpeta, { recursive: true, force: true });
  await env.cerrar();
});

describe('npm run respaldo:importar -- <archivo.json> (sin --confirmar)', () => {
  it('imprime el análisis y no cambia ningún conteo', () => {
    expect(simulacion.codigo, simulacion.error).toBe(0);
    expect(simulacion.salida).toContain('Empresas: 3');
    expect(simulacion.salida).toContain('Usuario del personal: créalo con usuario:crear.');
    expect(simulacion.salida).not.toContain(LINEA_CSV);
    expect(conteosTrasSimular).toEqual(conteosAntes);
    expect(conteosAntes['empresas']).toBe(0);
  });

  it('no imprime datos personales: ni correos, ni RTN, ni representantes', () => {
    for (const salida of [simulacion.salida, importacion.salida]) {
      expect(salida).not.toContain('@');
      expect(salida).not.toContain('0801-2095');
      expect(salida).not.toContain('Marta Elena');
      expect(salida).not.toContain('Ñáñez');
      expect(salida).not.toContain('0801-1990');
    }
  });
});

describe('npm run respaldo:importar -- <archivo.json> --confirmar', () => {
  it('importa todo y deja el CSV con las contraseñas temporales, sin imprimirlas', () => {
    expect(importacion.codigo, importacion.error).toBe(0);
    const ruta = rutaCsv(importacion.salida);
    expect(ruta).toMatch(/[\\/]secretos[\\/]importacion-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta que imprime el comando
    const lineas = readFileSync(ruta, 'utf8').trim().split(/\r?\n/);
    expect(lineas[0]).toBe('usuario,correo,contrasena_temporal');
    expect(lineas).toHaveLength(4);
    for (const l of lineas.slice(1)) {
      const temporal = l.split(',')[2]!;
      expect(temporal).toMatch(/^[A-Za-z0-9_-]{16}$/);
      expect(importacion.salida).not.toContain(temporal);
      expect(importacion.error).not.toContain(temporal);
    }
    if (process.platform !== 'win32') {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta que imprime el comando
      expect(statSync(ruta).mode & 0o777).toBe(0o600);
    }
  });

  it('las empresas guardan representante, teléfono y dirección cifrados que se descifran al original', async () => {
    const [e] = await empresaDe(`FrioMax S.A. ${suf}`);
    expect(e).toBeDefined();
    expect(e!.estado).toBe('activa');
    expect(e!.representante_cifrado.startsWith('v1.')).toBe(true);
    expect(e!.representante_cifrado).not.toContain('Marta');
    expect(env.cifrador.descifrar(e!.representante_cifrado, `empresas.representante.${e!.id}`)).toBe('Ing. Marta Elena Rivera');
    expect(env.cifrador.descifrar(e!.telefono_cifrado, `empresas.telefono.${e!.id}`)).toBe('+504 2550-1001');
    expect(env.cifrador.descifrar(e!.direccion_cifrado, `empresas.direccion.${e!.id}`)).toBe('Blvd. del Norte, San Pedro Sula, Cortés');
  });

  it('los usuarios de empresa deben cambiar la contraseña; con la temporal del CSV la sesión queda en cambiar_contrasena', async () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta que imprime el comando
    const filasCsv = readFileSync(rutaCsv(importacion.salida), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
    const usuarios = await env.consulta<{ usuario: string; debe_cambiar_contrasena: boolean; requiere_mfa: boolean; activo: boolean; hash_contrasena: string; rol: string }>(
      sql`select usuario::text, debe_cambiar_contrasena, requiere_mfa, activo, hash_contrasena, rol from utoh.usuarios where usuario::text like ${`%.${suf}`} order by usuario`);
    expect(usuarios.map((u) => u.usuario).sort()).toEqual(filasCsv.map((f) => f[0]).sort());
    // Solo los usuarios de empresa: el personal se crea con usuario:crear.
    expect(usuarios.map((u) => u.usuario).sort()).toEqual([`climacorp.equipos.sa.${suf}`, `ecogas.honduras.${suf}`, `friomax.sa.${suf}`]);
    for (const u of usuarios) {
      expect(u).toMatchObject({ rol: 'empresa', debe_cambiar_contrasena: true, requiere_mfa: false, activo: true });
      expect(u.hash_contrasena.startsWith('$argon2id$')).toBe(true);
    }
    const friomax = filasCsv.find((f) => f[0] === `friomax.sa.${suf}`)!;
    expect(friomax[1]).toBe(`contacto.${suf}@friomax.demo`);
    const entrada = await env.post('/auth/entrar', { usuario: friomax[0], contrasena: friomax[2] });
    expect(entrada.statusCode, entrada.body).toBe(200);
    expect(entrada.json<{ estado: string }>().estado).toBe('cambiar_contrasena');
    // La contraseña de la demo del navegador nunca se vuelve una credencial real.
    const demo = await env.post('/auth/entrar', { usuario: `ecogas.honduras.${suf}`, contrasena: 'Demo2026!' });
    expect(demo.statusCode).toBe(401);
  });

  it('una importación aprobada conserva folio_utoh, codigo_autorizacion, creada_en y resuelta_en del respaldo', async () => {
    const imp = respaldo.imports[0]!;
    const [f] = await env.consulta<{ folio_utoh: string; codigo_autorizacion: string; creada_en: Date; resuelta_en: Date; estado: string; sustancia_id: string; tco2: string; resuelta_por: string | null }>(
      sql`select folio_utoh, codigo_autorizacion, creada_en, resuelta_en, estado, sustancia_id, tco2::text, resuelta_por from utoh.importaciones where folio_solicitud = ${imp['requestFolio']}`);
    expect(f).toBeDefined();
    expect(f!.estado).toBe('aprobada');
    expect(f!.folio_utoh).toBe(imp['trackingNumber']);
    expect(f!.codigo_autorizacion).toBe(imp['authCode']);
    // requestedAt sin zona horaria se toma como hora de Honduras (UTC-6).
    expect(f!.creada_en.toISOString()).toBe(new Date(`${imp['requestedAt'] as string}-06:00`).toISOString());
    expect(f!.resuelta_en.toISOString()).toBe('2026-11-20T16:30:00.000Z');
    expect(f!.resuelta_por).toBeNull();
    // La sustancia que ya existía se reutilizó y su PCG dio el TCO2eq (120 × 1810).
    expect(f!.sustancia_id).toBe(r22Id);
    expect(Number(f!.tco2)).toBe(217200);
    const r22 = await env.consulta(sql`select 1 from utoh.sustancias where nombre = ${`R-22 ${suf}`}`);
    expect(r22).toHaveLength(1);
  });

  it('una aprobada conserva el PCG y el TCO₂eq con los que se aprobó', async () => {
    const [f] = await env.consulta<{ pcg: number; tco2: number }>(sql`select pcg_aplicado::float8 as pcg, tco2::float8 as tco2
      from utoh.importaciones where folio_solicitud = ${respaldo.imports[1]!['requestFolio']}`);
    expect(f).toEqual({ pcg: 6000, tco2: 1_800_000 });
  });

  it('avisa de las sustancias de la base que difieren del respaldo', () => {
    expect(importacion.salida).toContain(`R-123 ${suf} (apartado 1): el respaldo trae el PCG 77 y la base tiene 80; se conserva el de la base.`);
    expect(importacion.salida).toContain(`R-123 ${suf} (apartado 1): está activa en el respaldo y dada de baja en la base; se conserva como está en la base.`);
    expect(importacion.salida).not.toContain(`R-22 ${suf} (apartado 1)`);
  });

  it('el formulario se importa con los datos personales cifrados; sin formulario queda en null y los documentos se omiten', async () => {
    const leer = async (n: number) => (await env.consulta<{ id: string; formulario: unknown; p: string | null; d: string | null }>(sql`select id, formulario,
      persona_autorizada_cifrado as p, dni_autorizada_cifrado as d from utoh.importaciones where folio_solicitud = ${respaldo.imports.at(n)!['requestFolio']}`))[0]!;
    const con = await leer(2);
    const { personaAutorizada, dniAutorizada, ...publico } = formularioPrueba(45, '2');
    expect(con.formulario).toEqual(publico);
    expect(env.cifrador.descifrar(con.p!, `importaciones.persona_autorizada.${con.id}`)).toBe(personaAutorizada);
    expect(env.cifrador.descifrar(con.d!, `importaciones.dni_autorizada.${con.id}`)).toBe(dniAutorizada);
    expect(await leer(0)).toMatchObject({ formulario: null, p: null, d: null });
    expect(await env.consulta(sql`select 1 from utoh.adjuntos where importacion_id = ${con.id}::uuid`)).toHaveLength(0);
    expect(simulacion.salida).toContain('Documentos de las importaciones (1): El respaldo solo trae su nombre, tipo y tamaño, no los archivos.');
  });

  it('una solicitud de registro aprobada conserva sus fechas y no lleva quien la resolvió', async () => {
    const s = respaldo.registrationRequests[0]!;
    const [f] = await env.consulta<{ estado: string; creada_en: Date; vence_en: Date; resuelta_en: Date; resuelta_por: string | null }>(
      sql`select estado, creada_en, vence_en, resuelta_en, resuelta_por from utoh.solicitudes_registro where folio = ${s['folio']}`);
    expect(f).toMatchObject({ estado: 'aprobada', resuelta_por: null });
    expect(f!.creada_en.toISOString()).toBe(s['createdAt']);
    expect(f!.vence_en.toISOString()).toBe(s['expiresAt']);
    expect(f!.resuelta_en.toISOString()).toBe('2026-11-18T14:00:00.000Z');
  });

  it('GET /verificar/<short importado> responde importada, sin firma y con la fecha original del respaldo', async () => {
    const res = respaldo.imports[0]!['resolution'] as Registro;
    const r = await env.get(`/verificar/${String(res['short'])}`);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ importada: true, firmado: null, firma: null, fechaOriginal: '2026-11-20T16:30:00.000Z', contrato: 2 });
    const [fila] = await env.consulta<{ contrato_firma: number; usuario_nombre: string; usuario_id: string | null; firma: Buffer | null; motivo: string; tipo_objeto: string }>(
      sql`select contrato_firma, usuario_nombre, usuario_id, firma, motivo, tipo_objeto from utoh.resoluciones where codigo_corto = ${res['short']}`);
    expect(fila).toEqual({ contrato_firma: 2, usuario_nombre: 'jefe.anterior', usuario_id: null, firma: null, motivo: res['reason'], tipo_objeto: 'importacion' });
  });

  it('una solicitud nueva de la API recibe un folio mayor que el mayor importado', async () => {
    const importados = respaldo.imports.filter((i) => i['module'] === '2').map((i) => Number(String(i['requestFolio']).slice(-6)));
    const mayor = Math.max(...importados);
    const e = await env.empresaActiva('2');
    const token = await env.entrar(e);
    const sus = await env.sustancia('2');
    const r = await env.post('/importaciones', conFormulario({ apartado: '2', sustanciaId: sus.id, cantidad: 5, fechaOrden: `${anio}-03-10` }), token);
    expect(r.statusCode, r.body).toBe(201);
    const folio = r.json<{ folioSolicitud: string }>().folioSolicitud;
    expect(folio.startsWith(`SOL-IMP-${anio}-M2-`)).toBe(true);
    expect(Number(folio.slice(-6))).toBeGreaterThan(mayor);
  });

  it('deja una fila de seguridad con el resumen y la bitácora vieja resumida por empresa', async () => {
    const [frio] = await empresaDe(`FrioMax S.A. ${suf}`);
    const generales = await env.consulta<{ detalle: { entradas: { fecha: string; usuario: string; modulo: string; accion: string }[]; omitidas: number } }>(
      sql`select detalle from utoh.bitacora where tipo = 'general' and empresa_id = ${frio!.id}::uuid`);
    expect(generales).toHaveLength(1);
    const { entradas, omitidas } = generales[0]!.detalle;
    expect(omitidas).toBe(0);
    const esperadas = respaldo.auditLogs.filter((a) => a['companyId'] === 'c1');
    expect(entradas).toHaveLength(esperadas.length);
    expect(entradas[0]).toEqual({ fecha: esperadas[0]!['timestamp'], usuario: esperadas[0]!['user'], modulo: esperadas[0]!['module'], accion: esperadas[0]!['action'] });

    const seguridad = await env.consulta<{ detalle: Record<string, number>; usuario_id: string | null }>(
      sql`select detalle, usuario_id from utoh.bitacora where tipo = 'seguridad' and accion = 'Importó un respaldo JSON v2' order by n desc limit 1`);
    expect(seguridad[0]!.usuario_id).toBeNull();
    expect(seguridad[0]!.detalle).toMatchObject({ empresas: 3, usuariosEmpresa: 3, importaciones: 4, resolucionesHistoricas: 2 });
  });

  it('correr la importación dos veces: la segunda falla sin cambiar nada', async () => {
    const antes = await conteos();
    expect(antes).toMatchObject({ empresas: 3, usuarios: 3, sustancias: 87, cuotas: 3, asignaciones: 3, importaciones: 4, solicitudes: 3, resoluciones: 2 });
    const segunda = await correr([archivoRespaldo, '--confirmar']);
    expect(segunda.codigo).not.toBe(0);
    expect(segunda.error).toContain(`La base ya tiene la empresa "FrioMax S.A. ${suf}". No se importó nada.`);
    expect(segunda.salida).not.toContain(LINEA_CSV);
    expect(await conteos()).toEqual(antes);
  }, 60_000);

  it('verificar_cadena de las tres tablas no reporta problemas', async () => {
    for (const tabla of ['bitacora', 'resoluciones', 'bajas']) {
      expect(await env.consulta(sql`select * from utoh.verificar_cadena(${tabla})`), tabla).toEqual([]);
    }
  });
});

describe('errores del comando', () => {
  it('con ENTORNO ausente termina con código distinto de cero y no escribe', async () => {
    const r = await correr([archivoRespaldo, '--confirmar'], { ENTORNO: undefined });
    expect(r.codigo).not.toBe(0);
    expect(r.error).toContain('ENTORNO');
    expect(r.salida).not.toContain(LINEA_CSV);
  }, 30_000);

  it('JSON inválido, un respaldo con errores o un archivo de más de 10 MB terminan con código distinto de cero', async () => {
    const malo = join(carpeta, 'malo.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivos de la carpeta temporal de la prueba
    writeFileSync(malo, '{ esto no es json');
    const r1 = await correr([malo, '--confirmar']);
    expect(r1.codigo).not.toBe(0);
    expect(r1.error).toContain('JSON');

    const conErrores = join(carpeta, 'con-errores.json');
    const copia = transformar(hex(4), anio);
    copia.companies[1]!['id'] = copia.companies[0]!['id'];
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivos de la carpeta temporal de la prueba
    writeFileSync(conErrores, JSON.stringify(copia));
    const r2 = await correr([conErrores, '--confirmar']);
    expect(r2.codigo).not.toBe(0);
    expect(r2.error).toContain('companies[1]: "id" faltante o repetido.');
    expect(r2.salida).not.toContain(LINEA_CSV);

    const grande = join(carpeta, 'grande.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivos de la carpeta temporal de la prueba
    writeFileSync(grande, Buffer.alloc(10 * 1024 * 1024 + 1, 0x20));
    const r3 = await correr([grande]);
    expect(r3.codigo).not.toBe(0);
    expect(r3.error).toContain('10 MB');

    expect((await correr([])).codigo).not.toBe(0);
  }, 90_000);
});

describe('cargarConfigImportacion', () => {
  it('pide ENTORNO, DATABASE_URL_SISTEMA, REDIS_URL y LLAVE_DATOS_ARCHIVO, y no lee la URL de la API', () => {
    const c = cargarConfigImportacion({
      ENTORNO: 'pruebas', DATABASE_URL_SISTEMA: 'postgresql://s:x@127.0.0.1:5433/utoh', REDIS_URL: 'redis://u:x@127.0.0.1:6380',
      LLAVE_DATOS_ARCHIVO: 'secretos/llave.bin', DATABASE_URL_APP: 'postgresql://a:x@127.0.0.1:5433/utoh',
    });
    expect(c).toEqual({ entorno: 'pruebas', db: { urlSistema: 'postgresql://s:x@127.0.0.1:5433/utoh' }, redisUrl: 'redis://u:x@127.0.0.1:6380', llaveDatosArchivo: 'secretos/llave.bin' });
    expect(() => cargarConfigImportacion({ ENTORNO: 'pruebas' })).toThrow(/DATABASE_URL_SISTEMA.*REDIS_URL.*LLAVE_DATOS_ARCHIVO|LLAVE_DATOS_ARCHIVO/);
  });
});

describe('migración 0012', () => {
  it('fuera de sistema las fechas las sigue fijando la base', async () => {
    const jefe = await env.crearUsuario('jefe');
    const e = await env.empresaActiva('2');
    const sus = await env.sustancia('2');
    const solicitudId = randomUUID();
    await conContexto(env.dueno, SISTEMA, async (trx) => {
      await sql`insert into utoh.solicitudes_registro (id, folio, empresa_id, apartado)
        values (${solicitudId}::uuid, ${`SOL-REG-2095-${seis()}`}, ${e.empresaId}::uuid, '3')`.execute(trx);
    });
    const REVERTIR = new Error('revertir');
    // utoh_app con contexto jefe: resuelve con resuelta_en de 2020 y queda la hora del servidor.
    await conContexto(env.dbApp, { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, async (trx) => {
      const { rows } = await sql<{ ok: boolean }>`update utoh.solicitudes_registro set estado = 'aprobada', resuelta_en = '2020-01-01', resuelta_por = ${jefe.id}::uuid
        where id = ${solicitudId}::uuid returning abs(extract(epoch from (resuelta_en - now()))) < 5 as ok`.execute(trx);
      expect(rows[0]?.ok).toBe(true);
      throw REVERTIR;
    }).catch((x: unknown) => { if (x !== REVERTIR) throw x; });
    // utoh_app con contexto empresa (el jefe no solicita): creada_en de 2020 queda en now().
    await conContexto(env.dbApp, { rol: 'empresa', usuarioId: e.id, empresaId: e.empresaId, apartado: null }, async (trx) => {
      // Fuera de sistema el folio debe ser el que acaba de emitir siguiente_numero (0020).
      const { rows: numero } = await sql<{ n: string }>`select utoh.siguiente_numero('SOL-IMP-2095-M2')::text as n`.execute(trx);
      const { rows } = await sql<{ ok: boolean }>`insert into utoh.importaciones
        (folio_solicitud, empresa_id, apartado, sustancia_id, fraccion, cantidad, fecha_orden, creada_en, importada)
        values (${`SOL-IMP-2095-M2-${String(numero[0]?.n).padStart(6, '0')}`}, ${e.empresaId}::uuid, '2', ${sus.id}::uuid, '2903.39.10.00', 5, '2095-06-15', '2020-01-01', true)
        returning abs(extract(epoch from (creada_en - now()))) < 5 and not importada as ok`.execute(trx);
      expect(rows[0]?.ok).toBe(true);
      throw REVERTIR;
    }).catch((x: unknown) => { if (x !== REVERTIR) throw x; });
  });

  it('fuera de sistema anulada_en también la fija la base', async () => {
    const jefe = await env.crearUsuario('jefe');
    const e = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    await env.cuota(e.empresaId, sus.id, 2095, 1000);
    const id = await env.sembrar({ empresaId: e.empresaId, sustanciaId: sus.id, cantidad: 5, anio: 2095, estado: 'aprobada' });
    const REVERTIR = new Error('revertir');
    await conContexto(env.dbApp, { rol: 'jefe', usuarioId: jefe.id, empresaId: null, apartado: null }, async (trx) => {
      const { rows } = await sql<{ ok: boolean }>`update utoh.importaciones set estado = 'anulada', anulada_en = '2020-01-01', anulada_por = ${jefe.id}::uuid,
        motivo_anulacion = 'Prueba de fecha' where id = ${id}::uuid returning abs(extract(epoch from (anulada_en - now()))) < 5 as ok`.execute(trx);
      expect(rows[0]?.ok).toBe(true);
      throw REVERTIR;
    }).catch((x: unknown) => { if (x !== REVERTIR) throw x; });
  });

  it('consecutivo_al_menos: solo utoh_sistema la ejecuta, nunca baja el consecutivo y valida la clave', async () => {
    const [p] = await env.consulta<{ app: boolean; lectura: boolean; sistema: boolean; definer: boolean }>(sql`select
        has_function_privilege('utoh_app', 'utoh.consecutivo_al_menos(text, bigint)', 'execute') as app,
        has_function_privilege('utoh_lectura', 'utoh.consecutivo_al_menos(text, bigint)', 'execute') as lectura,
        has_function_privilege('utoh_sistema', 'utoh.consecutivo_al_menos(text, bigint)', 'execute') as sistema,
        (select prosecdef from pg_proc where oid = 'utoh.consecutivo_al_menos(text, bigint)'::regprocedure) as definer`);
    expect(p).toEqual({ app: false, lectura: false, sistema: true, definer: true });

    const clave = `SOL-REG-${randomInt(2051, 2061)}`;
    const sistema = dbComo('sistema');
    const ultimo = async (): Promise<string | undefined> =>
      (await env.consulta<{ u: string }>(sql`select ultimo::text as u from utoh.consecutivos where clave = ${clave}`))[0]?.u;
    await conContexto(sistema, SISTEMA, (trx) => sql`select utoh.consecutivo_al_menos(${clave}, 40)`.execute(trx));
    expect(await ultimo()).toBe('40');
    await conContexto(sistema, SISTEMA, (trx) => sql`select utoh.consecutivo_al_menos(${clave}, 7)`.execute(trx));
    expect(await ultimo()).toBe('40');
    await expect(conContexto(sistema, SISTEMA, (trx) => sql`select utoh.consecutivo_al_menos('OTRA-CLAVE', 7)`.execute(trx)))
      .rejects.toMatchObject({ code: '22023' });
    // Sin contexto sistema no avanza nada.
    await expect(sistema.transaction().execute((trx) => sql`select utoh.consecutivo_al_menos(${clave}, 90)`.execute(trx)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(sql`select utoh.consecutivo_al_menos(${clave}, 90)`.execute(env.dbApp)).rejects.toMatchObject({ code: '42501' });
    expect(await ultimo()).toBe('40');
  });

  it('una resolución importada solo puede llevar el contrato 2', async () => {
    await expect(env.consulta(sql`insert into utoh.resoluciones
      (tipo_objeto, objeto_id, decision, motivo, importada, fecha_original, usuario_nombre, contrato_firma, codigo_corto)
      values ('registro', ${randomUUID()}::uuid, 'aprobada', 'Histórica', true, '2025-03-04T10:00:00Z', 'ing.antiguo', 1, ${codigoCorto()})`))
      .rejects.toMatchObject({ code: '23514' });
  });
});
