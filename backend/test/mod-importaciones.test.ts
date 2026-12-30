import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conContexto } from '../src/db/contexto.js';
import { contextoDeSesion } from '../src/http/ruta.js';
import { AZAR, resolverImportacion, type Azar } from '../src/modulos/importaciones/servicio.js';
import { conFormulario, COOKIE, montarEntorno, NO_PERMISO, type Empresa, type Entorno } from './ayuda-importaciones.js';

const AF = 2098;
const GENERICO_CONFIRMAR = 'Confirma la firma con tu código del segundo factor.';
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

type Cuerpo = Record<string, unknown>;

const cuerpo1 = (sustanciaId: string, extra: Cuerpo = {}): Cuerpo => conFormulario({ apartado: '1', sustanciaId, cantidad: 1, fechaOrden: `${AF}-06-15`, ...extra });
const cuerpo2 = (sustanciaId: string, extra: Cuerpo = {}): Cuerpo => conFormulario({ apartado: '2', sustanciaId, cantidad: 1.5, fechaOrden: `${AF}-06-15`, ...extra });
const cuerpo3 = (sustanciaId: string, extra: Cuerpo = {}): Cuerpo => conFormulario({
  apartado: '3', sustanciaId, cantidad: 2, fechaOrden: `${AF}-06-15`, descripcion: 'Aire acondicionado split', estadoEquipo: 'nuevo',
  tipoArticulo: 'equipo', marca: 'Carrier', origen: 'México', gasTexto: 'Sin gas', ...extra,
});

interface Escenario {
  emp: Empresa;
  sus: { id: string; nombre: string };
  token: string;
}

async function preparar(apartado: '1' | '2' | '3', opciones: { limite?: number; pcg?: number | null; limiteTco2?: number | null } = {}): Promise<Escenario> {
  const emp = await env.empresaActiva(apartado);
  const sus = await env.sustancia(apartado, apartado === '1' ? (opciones.pcg ?? null) : null);
  if (apartado === '1' && opciones.limite !== undefined) await env.cuota(emp.empresaId, sus.id, AF, opciones.limite, opciones.limiteTco2 ?? null);
  return { emp, sus, token: await env.entrar(emp) };
}

interface Importacion {
  id: string;
  folioSolicitud: string;
  folioUtoh: string | null;
  codigoAutorizacion: string | null;
  estado: string;
  cantidad: number;
  pcgAplicado: number | null;
  tco2: number | null;
  vigencia: string | null;
  anioFiscal: number;
  codigoCorto?: string;
  [k: string]: unknown;
}

async function solicitar(e: Escenario, cuerpo: Cuerpo): Promise<Importacion> {
  const r = await env.post('/importaciones', cuerpo, e.token);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<Importacion>();
}

async function jefeListo(): Promise<{ token: string; jefe: Awaited<ReturnType<Entorno['crearUsuario']>> }> {
  const jefe = await env.crearUsuario('jefe');
  return { token: await env.entrar(jefe), jefe };
}

const filasDe = (empresaId: string) => env.consulta<{ id: string; estado: string }>(sql`select id, estado from utoh.importaciones where empresa_id = ${empresaId}::uuid`);

describe('POST /importaciones: mensajes de validateImportData', () => {
  let e2: Escenario;
  let ajena: { id: string; nombre: string };
  beforeAll(async () => {
    e2 = await preparar('2');
    ajena = await env.sustancia('1');
  });

  const casos: [string, (s: string) => Cuerpo, string][] = [
    ['sustancia de otro apartado', () => cuerpo2(ajena.id), 'Seleccione una sustancia o equipo válido para este apartado.'],
    ['sustancia inexistente', () => cuerpo2(randomUUID()), 'Seleccione una sustancia o equipo válido para este apartado.'],
    ['fecha de orden inexistente', (s) => cuerpo2(s, { fechaOrden: `${AF}-02-30` }), 'Capture una fecha de orden válida.'],
    ['fecha de orden con texto', (s) => cuerpo2(s, { fechaOrden: 'ayer' }), 'Capture una fecha de orden válida.'],
    ['fecha de orden fuera de rango', (s) => cuerpo2(s, { fechaOrden: '1999-12-31' }), 'Capture una fecha de orden válida.'],
    ['1 de enero de 2000 (año fiscal 1999)', (s) => cuerpo2(s, { fechaOrden: '2000-01-01' }), 'Capture una fecha de orden válida.'],
    ['fecha de llegada con texto', (s) => cuerpo2(s, { fechaLlegada: '15/07/2098' }), 'La fecha de llegada no es válida.'],
    ['fecha de llegada anterior a la orden', (s) => cuerpo2(s, { fechaLlegada: `${AF}-06-14` }), 'La fecha de llegada no puede ser anterior a la fecha de orden.'],
    ['cantidad con texto', (s) => cuerpo2(s, { cantidad: 'abc' }), 'Capture una cantidad numérica.'],
    ['cantidad cero', (s) => cuerpo2(s, { cantidad: 0 }), 'La cantidad debe ser mayor a cero.'],
    ['cantidad negativa', (s) => cuerpo2(s, { cantidad: -3 }), 'La cantidad debe ser mayor a cero.'],
    ['cantidad por encima del máximo', (s) => cuerpo2(s, { cantidad: 10_000_001 }), 'La cantidad no puede exceder 10,000,000.'],
    ['cantidad con seis decimales', (s) => cuerpo2(s, { cantidad: 1.234567 }), 'La cantidad admite máximo 5 decimales.'],
    ['cantidad menor a la precisión', (s) => cuerpo2(s, { cantidad: 1e-10 }), 'La cantidad admite máximo 5 decimales.'],
  ];
  it.each(casos)('%s', async (_nombre, armar, mensaje) => {
    const r = await env.post('/importaciones', armar(e2.sus.id), e2.token);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: mensaje });
  });

  it('una cantidad escrita como cadena numérica vale, igual que en el frontend', async () => {
    const r = await env.post('/importaciones', cuerpo2(e2.sus.id, { cantidad: ' 2.5 ' }), e2.token);
    expect(r.statusCode).toBe(201);
    expect(r.json<Importacion>().cantidad).toBe(2.5);
  });

  it('sustancia dada de baja en el catálogo', async () => {
    const e = await preparar('2');
    await env.consulta(sql`update utoh.sustancias set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${e.sus.id}::uuid`);
    const r = await env.post('/importaciones', cuerpo2(e.sus.id), e.token);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'La sustancia o equipo está dado de baja en el catálogo.' });
  });

  it('empresa dada de baja o que dejó de estar activa', async () => {
    const baja = await preparar('2');
    await env.consulta(sql`update utoh.empresas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${baja.emp.empresaId}::uuid`);
    const r1 = await env.post('/importaciones', cuerpo2(baja.sus.id), baja.token);
    expect(r1.statusCode).toBe(400);
    expect(r1.json()).toEqual({ error: 'La empresa está dada de baja.' });

    const inactiva = await preparar('2');
    await env.consulta(sql`update utoh.empresas set estado = 'pendiente' where id = ${inactiva.emp.empresaId}::uuid`);
    const r2 = await env.post('/importaciones', cuerpo2(inactiva.sus.id), inactiva.token);
    expect(r2.statusCode).toBe(409);
    expect(r2.json()).toEqual({ error: 'Tu empresa no está activa.' });
    expect(await filasDe(baja.emp.empresaId)).toHaveLength(0);
    expect(await filasDe(inactiva.emp.empresaId)).toHaveLength(0);
  });

  it('nada de lo rechazado dejó filas', async () => {
    expect((await filasDe(e2.emp.empresaId)).every((f) => f.estado === 'pendiente')).toBe(true);
    expect(await filasDe(e2.emp.empresaId)).toHaveLength(1);
  });
});

describe('POST /importaciones: permisos y forma', () => {
  it('el jefe y el personal reciben 403, y sin sesión 401', async () => {
    const e = await preparar('2');
    const jefe = await env.crearUsuario('jefe');
    const admin = await env.crearUsuario('admin2');
    for (const u of [jefe, admin]) {
      const r = await env.post('/importaciones', cuerpo2(e.sus.id), await env.entrar(u));
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    expect((await env.post('/importaciones', cuerpo2(e.sus.id))).statusCode).toBe(401);
    expect(await filasDe(e.emp.empresaId)).toHaveLength(0);
  });

  it('un apartado que la empresa no tiene aprobado da 403', async () => {
    const e = await preparar('2');
    const otra = await env.sustancia('3');
    const r = await env.post('/importaciones', cuerpo3(otra.id), e.token);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: NO_PERMISO });
  });

  it('un campo de más, un apartado inexistente o un tipo erróneo dan 400 Datos inválidos.', async () => {
    const e = await preparar('2');
    for (const cambio of [{ estado: 'aprobada' }, { empresaId: randomUUID() }, { apartado: '9' }, { sustanciaId: 'no-es-uuid' }, { cantidad: null }, { fechaOrden: 20980615 }]) {
      const r = await env.post('/importaciones', { ...cuerpo2(e.sus.id), ...cambio }, e.token);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'Datos inválidos.' });
    }
    expect(await filasDe(e.emp.empresaId)).toHaveLength(0);
  });

  it('la fracción la decide el servidor con la de la sustancia del catálogo: la del cliente no se guarda', async () => {
    const e = await preparar('2');
    for (const fraccion of [undefined, null, '', '9999.99.99.99', '2903.39.20.00', '2903']) {
      const r = await env.post('/importaciones', cuerpo2(e.sus.id, fraccion === undefined ? {} : { fraccion }), e.token);
      expect(r.statusCode, String(fraccion)).toBe(201);
      expect(r.json<{ fraccion: string }>().fraccion).toBe('2903.39.10.00');
    }
    const guardadas = await env.consulta<{ fraccion: string }>(sql`select distinct fraccion from utoh.importaciones where empresa_id = ${e.emp.empresaId}::uuid`);
    expect(guardadas).toEqual([{ fraccion: '2903.39.10.00' }]);
  });
});

describe('POST /importaciones: alta', () => {
  it('apartado 1: crea la solicitud pendiente, con folio, año fiscal, bitácora y sin datos de resolución', async () => {
    const e = await preparar('1', { limite: 10, pcg: 2 });
    const r = await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 4, fechaLlegada: `${AF}-07-01` }), e.token);
    expect(r.statusCode).toBe(201);
    const i = r.json<Importacion>();
    expect(i.folioSolicitud).toMatch(new RegExp(`^SOL-IMP-${AF}-M1-\\d{6}$`));
    expect(i).toMatchObject({
      estado: 'pendiente', empresaId: e.emp.empresaId, empresaNombre: e.emp.nombre, apartado: '1', sustanciaId: e.sus.id, sustanciaNombre: e.sus.nombre,
      fraccion: '2903.39.10.00', cantidad: 4, fechaOrden: `${AF}-06-15`, fechaLlegada: `${AF}-07-01`, anioFiscal: AF,
      folioUtoh: null, codigoAutorizacion: null, pcgAplicado: null, tco2: null, vigencia: null, resueltaEn: null, resueltaPor: null,
      anuladaEn: null, anuladaPor: null, motivoAnulacion: null, descripcion: null, estadoEquipo: null, marca: null,
    });
    expect(Object.keys(i).filter((k) => /cifrado|firma|hash/i.test(k))).toEqual([]);
    const bit = await env.consulta<{ accion: string; apartado: string; usuario_id: string }>(
      sql`select accion, apartado, usuario_id from utoh.bitacora where empresa_id = ${e.emp.empresaId}::uuid and tipo = 'solicitud'`,
    );
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toBe(`Solicitó importación [${i.folioSolicitud}] en "Sustancias reguladas sujetas a cuota": 4 Ton de ${e.sus.nombre} para ${e.emp.nombre} (AF ${AF})`);
    expect(bit[0]).toMatchObject({ apartado: '1', usuario_id: e.emp.id });
  });

  it('el año fiscal siguiente se abre solo y el 1 de enero cuenta para el año anterior', async () => {
    const [{ actual }] = await env.consulta<{ actual: number }>(sql`select utoh.anio_fiscal((now() at time zone 'America/Tegucigalpa')::date) as actual`) as [{ actual: number }];
    const siguiente = actual + 1;
    await env.consulta(sql`delete from utoh.anios_fiscales a where anio = ${siguiente}
      and not exists (select 1 from utoh.cuotas where anio = a.anio) and not exists (select 1 from utoh.importaciones where anio_fiscal = a.anio)`);
    const e = await preparar('2');
    const r = await env.post('/importaciones', cuerpo2(e.sus.id, { fechaOrden: `${siguiente + 1}-01-01` }), e.token);
    expect(r.statusCode, r.body).toBe(201);
    const i = r.json<Importacion>();
    expect(i.anioFiscal).toBe(siguiente);
    expect(i.folioSolicitud).toContain(`SOL-IMP-${siguiente}-M2-`);
    expect(await env.consulta(sql`select 1 from utoh.anios_fiscales where anio = ${siguiente}`)).toHaveLength(1);
  });

  it('los folios consecutivos de un mismo año y apartado no se repiten', async () => {
    const e = await preparar('2');
    const a = await solicitar(e, cuerpo2(e.sus.id));
    const b = await solicitar(e, cuerpo2(e.sus.id));
    expect(a.folioSolicitud).not.toBe(b.folioSolicitud);
  });

  it('apartado 3 con gas de la lista y con gas libre; guarda los campos del equipo y la descripción', async () => {
    const e = await preparar('3');
    const gas = await env.sustancia('2');
    const a = await solicitar(e, cuerpo3(e.sus.id, { gasSustanciaId: gas.id, gasTexto: 'se ignora', cargaGasKg: '1.25', marca: '  Trane ' }));
    expect(a).toMatchObject({
      apartado: '3', cantidad: 2, descripcion: 'Aire acondicionado split', estadoEquipo: 'nuevo', tipoArticulo: 'equipo', marca: 'Trane', origen: 'México',
      gasSustanciaId: gas.id, gasTexto: null, cargaGasKg: 1.25,
    });
    expect(a.folioSolicitud).toMatch(new RegExp(`^SOL-IMP-${AF}-M3-\\d{6}$`));
    const b = await solicitar(e, cuerpo3(e.sus.id, { estadoEquipo: 'usado', tipoArticulo: 'parte' }));
    expect(b).toMatchObject({ estadoEquipo: 'usado', tipoArticulo: 'parte', gasSustanciaId: null, gasTexto: 'Sin gas', cargaGasKg: null });
    // Un equipo usado con un gas sin cuota (apartado 2) sí se puede solicitar.
    const c = await env.post('/importaciones', cuerpo3(e.sus.id, { estadoEquipo: 'usado', gasSustanciaId: gas.id }), e.token);
    expect(c.statusCode).toBe(201);
  });

  it('en los apartados 1 y 2 los campos del equipo y la descripción se ignoran', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id, { descripcion: 'x', marca: 'x', estadoEquipo: 'usado', gasTexto: 'x' }));
    expect(i).toMatchObject({ descripcion: null, marca: null, estadoEquipo: null, gasTexto: null });
  });
});

describe('POST /importaciones: apartado 3, mensajes de validateEquipmentFields y Art. 70', () => {
  let e3: Escenario;
  let gasCuota: { id: string; nombre: string };
  let gasBaja: { id: string; nombre: string };
  let ajena3: { id: string; nombre: string };
  beforeAll(async () => {
    e3 = await preparar('3');
    gasCuota = await env.sustancia('1', 1430);
    gasBaja = await env.sustancia('2');
    ajena3 = await env.sustancia('3');
    await env.consulta(sql`update utoh.sustancias set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${gasBaja.id}::uuid`);
  });

  const largo = (n: number): string => 'x'.repeat(n);
  const casos: [string, () => Cuerpo, number, string][] = [
    ['sin descripción', () => ({ descripcion: '   ' }), 400, 'Capture la descripción del artículo.'],
    ['descripción de 201 caracteres', () => ({ descripcion: largo(201) }), 400, 'La descripción no puede exceder 200 caracteres.'],
    ['cantidad con decimales', () => ({ cantidad: 1.5 }), 400, 'Los equipos se capturan en unidades enteras.'],
    ['sin estado del equipo', () => ({ estadoEquipo: '' }), 400, 'Indica si el equipo es nuevo o usado.'],
    ['estado del equipo desconocido', () => ({ estadoEquipo: 'reparado' }), 400, 'Indica si el equipo es nuevo o usado.'],
    ['sin tipo de artículo', () => ({ tipoArticulo: null }), 400, 'Indica si es un equipo completo o una parte o repuesto.'],
    ['sin marca', () => ({ marca: '   ' }), 400, 'La marca o fabricante es obligatoria.'],
    ['marca de 101 caracteres', () => ({ marca: largo(101) }), 400, 'La marca o fabricante no puede exceder 100 caracteres.'],
    ['sin país de origen', () => ({ origen: '' }), 400, 'El país de origen es obligatorio.'],
    ['país de origen de 101 caracteres', () => ({ origen: largo(101) }), 400, 'El país de origen no puede exceder 100 caracteres.'],
    ['sin gas', () => ({ gasTexto: undefined }), 400, 'Selecciona el gas que contiene el equipo.'],
    ['gas libre en blanco', () => ({ gasTexto: '  ' }), 400, 'Escribe el gas (o "Sin gas").'],
    ['gas libre de 101 caracteres', () => ({ gasTexto: largo(101) }), 400, 'El gas no puede exceder 100 caracteres.'],
    ['gas que no existe', () => ({ gasSustanciaId: randomUUID() }), 400, 'Selecciona un gas válido de la lista.'],
    ['gas que es un equipo (apartado 3)', () => ({ gasSustanciaId: ajena3.id }), 400, 'Selecciona un gas válido de la lista.'],
    ['gas dado de baja', () => ({ gasSustanciaId: gasBaja.id }), 400, 'Selecciona un gas válido de la lista.'],
    ['carga de gas en cero', () => ({ cargaGasKg: 0 }), 400, 'La carga de gas debe ser mayor a 0 y no exceder 10,000 kg.'],
    ['carga de gas por encima del máximo', () => ({ cargaGasKg: 10_001 }), 400, 'La carga de gas debe ser mayor a 0 y no exceder 10,000 kg.'],
    ['carga de gas con texto', () => ({ cargaGasKg: 'mucha' }), 400, 'La carga de gas debe ser mayor a 0 y no exceder 10,000 kg.'],
  ];
  it.each(casos)('%s', async (_nombre, cambio, estado, mensaje) => {
    const r = await env.post('/importaciones', cuerpo3(e3.sus.id, cambio()), e3.token);
    expect(r.statusCode).toBe(estado);
    expect(r.json()).toEqual({ error: mensaje });
  });

  it('Art. 70: un equipo usado con un gas sujeto a cuota da el mensaje del frontend, traducido del disparador', async () => {
    const r = await env.post('/importaciones', cuerpo3(e3.sus.id, { estadoEquipo: 'usado', gasSustanciaId: gasCuota.id }), e3.token);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({
      error: `No se puede solicitar un equipo o parte usado con ${gasCuota.nombre}, un gas sujeto a cuota. Art. 70 del Acuerdo 006-2012 y la prohibición de importar equipos usados con gases sujetos a cuota.`,
    });
    // Nuevo con ese mismo gas sí se permite.
    const nuevo = await env.post('/importaciones', cuerpo3(e3.sus.id, { estadoEquipo: 'nuevo', gasSustanciaId: gasCuota.id }), e3.token);
    expect(nuevo.statusCode).toBe(201);
  });

  it('nada de lo rechazado dejó filas (solo las dos altas buenas)', async () => {
    expect((await filasDe(e3.emp.empresaId)).length).toBe(1);
  });
});

describe('POST /importaciones: cuota (apartado 1)', () => {
  it('sin cuota para ese año, o con la cuota dada de baja, usa los mensajes del frontend', async () => {
    const e = await preparar('1');
    const sin = await env.post('/importaciones', cuerpo1(e.sus.id), e.token);
    expect(sin.statusCode).toBe(409);
    expect(sin.json()).toEqual({ error: `${e.emp.nombre} no tiene cuota asignada de ${e.sus.nombre} en el AF ${AF}.` });

    const cuotaId = await env.cuota(e.emp.empresaId, e.sus.id, AF, 5);
    await env.consulta(sql`update utoh.cuotas set activo = false, baja_motivo = 'prueba', baja_en = now() where id = ${cuotaId}::uuid`);
    const baja = await env.post('/importaciones', cuerpo1(e.sus.id), e.token);
    expect(baja.statusCode).toBe(409);
    expect(baja.json()).toEqual({ error: `La cuota de ${e.sus.nombre} para ${e.emp.nombre} en el AF ${AF} está dada de baja.` });
    expect(await filasDe(e.emp.empresaId)).toHaveLength(0);
  });

  it('solicitar por encima de lo disponible, descontando lo pendiente, se rechaza', async () => {
    const e = await preparar('1', { limite: 10 });
    await solicitar(e, cuerpo1(e.sus.id, { cantidad: 6 }));
    const r = await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 6 }), e.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: `La cantidad (6.00 TM) supera la cuota restante (4.00 TM) de ${e.sus.nombre} para ${e.emp.nombre} en el AF ${AF}.` });
    // Lo que sí cabe, cabe, hasta el último centavo.
    const justo = await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 4 }), e.token);
    expect(justo.statusCode).toBe(201);
    const nada = await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 0.01 }), e.token);
    expect(nada.statusCode).toBe(409);
    expect(nada.json()).toEqual({ error: `La cantidad (0.01 TM) supera la cuota restante (0.00 TM) de ${e.sus.nombre} para ${e.emp.nombre} en el AF ${AF}.` });
    expect(await filasDe(e.emp.empresaId)).toHaveLength(2);
  });

  it('el equivalente en TCO2eq por encima del límite en TCO2eq se rechaza aunque quepa en TM', async () => {
    const e = await preparar('1', { limite: 10, pcg: 2, limiteTco2: 8 });
    const r = await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 5 }), e.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'El equivalente (10.00 TCO₂eq) supera la cuota restante en TCO₂eq (8.00 TCO₂eq).' });
    expect((await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 4 }), e.token)).statusCode).toBe(201);
  });

  it('cancelar libera la cuota pendiente', async () => {
    const e = await preparar('1', { limite: 10 });
    const a = await solicitar(e, cuerpo1(e.sus.id, { cantidad: 8 }));
    expect((await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 8 }), e.token)).statusCode).toBe(409);
    expect((await env.post(`/importaciones/${a.id}/cancelar`, {}, e.token)).statusCode).toBe(200);
    expect((await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 8 }), e.token)).statusCode).toBe(201);
  });
});

describe('POST /importaciones/:id/cancelar', () => {
  it('la empresa cancela una solicitud suya pendiente y queda en bitácora', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const r = await env.post(`/importaciones/${i.id}/cancelar`, {}, e.token);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: i.id, estado: 'cancelada', resueltaEn: expect.any(String) as string, folioUtoh: null });
    const bit = await env.consulta<{ accion: string }>(sql`select accion from utoh.bitacora where empresa_id = ${e.emp.empresaId}::uuid and tipo = 'cancelacion'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toBe(`Canceló la solicitud de importación [${i.folioSolicitud}] en "Sustancias reguladas sin cuota"`);
    const otra = await env.post(`/importaciones/${i.id}/cancelar`, {}, e.token);
    expect(otra.statusCode).toBe(409);
    expect(otra.json()).toEqual({ error: 'Solo se puede cancelar una solicitud pendiente.' });
  });

  it('la de otra empresa o una inexistente dan "No se encontró la solicitud."; el personal da 403', async () => {
    const a = await preparar('2');
    const b = await preparar('2');
    const ajena = await solicitar(b, cuerpo2(b.sus.id));
    const r = await env.post(`/importaciones/${ajena.id}/cancelar`, {}, a.token);
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'No se encontró la solicitud.' });
    expect((await env.post(`/importaciones/${randomUUID()}/cancelar`, {}, a.token)).statusCode).toBe(404);
    expect((await filasDe(b.emp.empresaId))[0]!.estado).toBe('pendiente');
    const jefe = await env.crearUsuario('jefe');
    const j = await env.post(`/importaciones/${ajena.id}/cancelar`, {}, await env.entrar(jefe));
    expect(j.statusCode).toBe(403);
    expect(j.json()).toEqual({ error: NO_PERMISO });
  });

  it('una solicitud ya aprobada no se cancela', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const { token, jefe } = await jefeListo();
    const ap = await env.conReloj(() => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token));
    expect(ap.statusCode).toBe(200);
    const r = await env.post(`/importaciones/${i.id}/cancelar`, {}, e.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'Solo se puede cancelar una solicitud pendiente.' });
  });
});

describe('POST /importaciones/:id/resolver', () => {
  it('el jefe aprueba en el apartado 1: folio, código, PCG, TCO2eq, vigencia, resolución firmada y bitácora', async () => {
    const e = await preparar('1', { limite: 10, pcg: 2.5 });
    const i = await solicitar(e, cuerpo1(e.sus.id, { cantidad: 3.33, fechaOrden: `${AF}-12-20` }));
    const { token, jefe } = await jefeListo();
    const r = await env.conReloj(() => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: ' Documentos en regla ', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode, r.body).toBe(200);
    const a = r.json<Importacion>();
    expect(a).toMatchObject({ id: i.id, estado: 'aprobada', pcgAplicado: 2.5, tco2: 8.325, resueltaPor: jefe.id, anuladaEn: null });
    expect(a.folioUtoh).toMatch(new RegExp(`^UTOH-${AF}-M1-\\d{6}$`));
    expect(a.codigoAutorizacion).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-UTOH-[0-9A-F]{4}$/);
    // 20/12 + 30 días pasaría del 31/12 del año fiscal: el apartado 1 se topa ahí.
    expect(a.vigencia).toBe(`${AF}-12-31`);
    expect(a.codigoCorto).toMatch(/^FD-/);

    const res = await env.consulta<{ decision: string; motivo: string; usuario_id: string; codigo_corto: string; tipo_objeto: string; folio: string; apartado: string }>(
      sql`select decision, motivo, usuario_id, codigo_corto, tipo_objeto, folio, apartado from utoh.resoluciones where objeto_id = ${i.id}::uuid`,
    );
    expect(res).toEqual([{ decision: 'aprobada', motivo: 'Documentos en regla', usuario_id: jefe.id, codigo_corto: a.codigoCorto, tipo_objeto: 'importacion', folio: i.folioSolicitud, apartado: '1' }]);
    const bit = await env.consulta<{ accion: string; usuario_id: string }>(sql`select accion, usuario_id from utoh.bitacora where empresa_id = ${e.emp.empresaId}::uuid and tipo = 'resolucion'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.usuario_id).toBe(jefe.id);
    expect(bit[0]!.accion).toBe(
      `Aprobó la solicitud de importación [${i.folioSolicitud}] de "${e.emp.nombre}" en "Sustancias reguladas sujetas a cuota" (folio ${a.folioUtoh}). Motivo: Documentos en regla. Firma ${a.codigoCorto}`,
    );
    // La empresa ve su importación aprobada con el folio y el código.
    const lista = await env.get('/importaciones', e.token);
    expect(lista.json<Importacion[]>().find((x) => x.id === i.id)).toMatchObject({ estado: 'aprobada', folioUtoh: a.folioUtoh });
  });

  it('la vigencia suma 30 días a la llegada, o a la orden si no hay llegada, y solo se topa en el apartado 1', async () => {
    const e1 = await preparar('1', { limite: 100 });
    const e2 = await preparar('2');
    const a = await solicitar(e1, cuerpo1(e1.sus.id, { fechaLlegada: `${AF}-07-01` }));
    const b = await solicitar(e2, cuerpo2(e2.sus.id, { fechaOrden: `${AF}-12-20` }));
    const { token, jefe } = await jefeListo();
    const ra = await env.conReloj(() => env.post(`/importaciones/${a.id}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token));
    expect(ra.json<Importacion>().vigencia).toBe(`${AF}-07-31`);
    const rb = await env.post(`/importaciones/${b.id}/resolver`, { decision: 'aprobada', motivo: 'ok' }, ra.cookies.find((c) => c.name === COOKIE)?.value);
    const vb = rb.json<Importacion>();
    expect(vb).toMatchObject({ estado: 'aprobada', pcgAplicado: null, tco2: null });
    expect(vb.vigencia).toBe(`${AF + 1}-01-19`);
  });

  it('rechazar no asigna folio ni código y no consume cuota', async () => {
    const e = await preparar('1', { limite: 10 });
    const i = await solicitar(e, cuerpo1(e.sus.id, { cantidad: 9 }));
    const { token, jefe } = await jefeListo();
    const r = await env.conReloj(() => env.post(`/importaciones/${i.id}/resolver`, { decision: 'rechazada', motivo: 'Falta documento', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ estado: 'rechazada', folioUtoh: null, codigoAutorizacion: null, vigencia: null, resueltaPor: jefe.id });
    expect((await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 10 }), e.token)).statusCode).toBe(201);
  });

  it('mensajes del frontend: decisión no válida, motivo obligatorio, inexistente y ya no pendiente', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const { token, jefe } = await jefeListo();
    await env.conReloj(async () => {
      const url = `/importaciones/${i.id}/resolver`;
      const c = (): string => env.codigo(jefe);
      const decision = await env.post(url, { decision: 'quizá', motivo: 'x', codigoTotp: c() }, token);
      expect(decision.statusCode).toBe(400);
      expect(decision.json()).toEqual({ error: 'Decisión no válida.' });
      const motivo = await env.post(url, { decision: 'aprobada', motivo: '   ', codigoTotp: c() }, token);
      expect(motivo.statusCode).toBe(400);
      expect(motivo.json()).toEqual({ error: 'El motivo es obligatorio.' });
      expect((await env.post(url, { decision: 'aprobada', motivo: 'x'.repeat(501), codigoTotp: c() }, token)).statusCode).toBe(400);
      const nada = await env.post(`/importaciones/${randomUUID()}/resolver`, { decision: 'aprobada', motivo: 'x', codigoTotp: c() }, token);
      expect(nada.statusCode).toBe(404);
      expect(nada.json()).toEqual({ error: 'No se encontró la solicitud.' });
      // Nada de lo anterior gastó el código: sigue sirviendo.
      const ok = await env.post(url, { decision: 'aprobada', motivo: 'ok', codigoTotp: c() }, token);
      expect(ok.statusCode).toBe(200);
      const nueva = ok.cookies.find((k) => k.name === COOKIE)?.value;
      const otra = await env.post(url, { decision: 'aprobada', motivo: 'ok' }, nueva);
      expect(otra.statusCode).toBe(409);
      expect(otra.json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
      expect(await env.consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${i.id}::uuid`)).toHaveLength(1);
    });
  });

  it('sin código ni ventana de confirmación, 403 y la solicitud sigue pendiente', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const { token } = await jefeListo();
    const r = await env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'ok' }, token);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: GENERICO_CONFIRMAR, codigo: 'confirmar_firma' });
    expect((await filasDe(e.emp.empresaId))[0]!.estado).toBe('pendiente');
  });

  it('admin1, la empresa y sin sesión no resuelven (403, 403 y 401)', async () => {
    const e = await preparar('1', { limite: 10 });
    const i = await solicitar(e, cuerpo1(e.sus.id));
    const admin = await env.crearUsuario('admin1');
    const r = await env.conReloj(async () => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'x', codigoTotp: env.codigo(admin) }, await env.entrar(admin)));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: NO_PERMISO });
    expect((await env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'x' }, e.token)).statusCode).toBe(403);
    expect((await env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'x' })).statusCode).toBe(401);
    expect((await filasDe(e.emp.empresaId))[0]!.estado).toBe('pendiente');
  });

  it('aprobar por encima de lo aprobado se rechaza; sin contar la propia solicitud, cabe', async () => {
    const e = await preparar('1', { limite: 10 });
    await env.sembrar({ empresaId: e.emp.empresaId, sustanciaId: e.sus.id, cantidad: 7, anio: AF, estado: 'aprobada' });
    // Pendiente de 3: con 7 aprobadas queda justo (10 − 7 = 3), aunque ella misma figure como pendiente.
    const cabe = await env.sembrar({ empresaId: e.emp.empresaId, sustanciaId: e.sus.id, cantidad: 3, anio: AF, estado: 'pendiente' });
    // Pendiente de 6 que ya no cabe (estado sobresuscrito sembrado sin disparadores).
    const sobra = await env.sembrar({ empresaId: e.emp.empresaId, sustanciaId: e.sus.id, cantidad: 6, anio: AF, estado: 'pendiente' });
    const { token, jefe } = await jefeListo();
    await env.conReloj(async () => {
      const mala = await env.post(`/importaciones/${sobra}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token);
      expect(mala.statusCode).toBe(409);
      expect(mala.json()).toEqual({ error: `La cantidad (6.00 TM) supera la cuota restante (3.00 TM) de ${e.sus.nombre} para ${e.emp.nombre} en el AF ${AF}.` });
      // El rechazo no gastó el código ni dejó resolución.
      expect(await env.consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${sobra}::uuid`)).toHaveLength(0);
      const buena = await env.post(`/importaciones/${cabe}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token);
      expect(buena.statusCode, buena.body).toBe(200);
      // Rechazar la sobrante siempre se puede.
      const nueva = buena.cookies.find((c) => c.name === COOKIE)?.value;
      const rechazo = await env.post(`/importaciones/${sobra}/resolver`, { decision: 'rechazada', motivo: 'excede' }, nueva);
      expect(rechazo.statusCode).toBe(200);
    });
  });

  it('un folio UTOH o un código que choquen se reintentan, hasta 5 veces', async () => {
    const e = await preparar('2');
    const previa = await solicitar(e, cuerpo2(e.sus.id));
    const a = await solicitar(e, cuerpo2(e.sus.id));
    const b = await solicitar(e, cuerpo2(e.sus.id));
    const c = await solicitar(e, cuerpo2(e.sus.id));
    const jefe = await env.crearUsuario('jefe');
    const resolver = (id: string, azar: Azar) =>
      conContexto(env.dbApp, contextoDeSesion({ usuarioId: jefe.id, rol: 'jefe', empresaId: null }), (trx) =>
        resolverImportacion(trx, env.firmador, { id, decision: 'aprobada', motivo: 'ok', usuarioId: jefe.id, idPeticion: randomUUID(), confirmadoMfaEn: new Date() },
          { cifrador: env.cifrador, rol: 'jefe', empresaId: null }, azar));
    const fijo = (folios: string[], codigos: string[]): Azar => {
      const f = [...folios];
      const k = [...codigos];
      return { folio: () => f.shift() ?? `UTOH-${AF}-M2-999999`, codigo: () => k.shift() ?? AZAR.codigo() };
    };
    const nuevoFolio = (): string => `UTOH-${AF}-M2-${randomInt(100000, 1000000)}`;
    const folioOcupado = nuevoFolio();
    const codigoOcupado = AZAR.codigo();
    const ap = await resolver(previa.id, fijo([folioOcupado], [codigoOcupado]));
    expect(ap.folioUtoh).toBe(folioOcupado);

    // Choca el folio, luego el código; el tercer intento entra.
    const libre = nuevoFolio();
    const ok = await resolver(a.id, fijo([folioOcupado, libre, libre], [AZAR.codigo(), codigoOcupado, AZAR.codigo()]));
    expect(ok.folioUtoh).toBe(libre);
    expect(ok.codigoAutorizacion).not.toBe(codigoOcupado);

    // Cinco choques seguidos: se da por vencido sin dejar nada a medias.
    await expect(resolver(b.id, fijo(Array<string>(5).fill(folioOcupado), []))).rejects.toMatchObject({
      message: 'No se pudo asignar el folio de la importación. Intenta de nuevo.',
      estado: 409,
    });
    expect((await filasDe(e.emp.empresaId)).find((f) => f.id === b.id)?.estado).toBe('pendiente');
    expect(await env.consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${b.id}::uuid`)).toHaveLength(0);
    // Con cuatro choques, el quinto intento todavía entra.
    const quinto = nuevoFolio();
    const ultimo = await resolver(c.id, fijo([folioOcupado, folioOcupado, folioOcupado, folioOcupado, quinto], []));
    expect(ultimo.folioUtoh).toBe(quinto);
  });

  it('doble clic: una sola resolución y la segunda responde que ya no está pendiente', async () => {
    const e = await preparar('1', { limite: 10 });
    const i = await solicitar(e, cuerpo1(e.sus.id, { cantidad: 2 }));
    const { token, jefe } = await jefeListo();
    await env.conReloj(async () => {
      const url = `/importaciones/${i.id}/resolver`;
      const c = { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) };
      const [a, b] = await Promise.all([env.post(url, c, token), env.post(url, c, token)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const perdedora = a.statusCode === 409 ? a : b;
      expect(perdedora.json()).toEqual({ error: 'La solicitud ya no está pendiente.' });
      expect(await env.consulta(sql`select 1 from utoh.resoluciones where objeto_id = ${i.id}::uuid`)).toHaveLength(1);
    });
  });
});

describe('POST /importaciones/:id/anular', () => {
  async function aprobada(): Promise<{ e: Escenario; i: Importacion; token: string; jefe: Awaited<ReturnType<Entorno['crearUsuario']>> }> {
    const e = await preparar('1', { limite: 10 });
    const i = await solicitar(e, cuerpo1(e.sus.id, { cantidad: 8 }));
    const { token, jefe } = await jefeListo();
    const r = await env.conReloj(() => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token));
    expect(r.statusCode).toBe(200);
    return { e, i, token: r.cookies.find((c) => c.name === COOKIE)?.value ?? token, jefe };
  }

  it('anular exige el segundo factor: sin código ni ventana, 403 y la importación sigue aprobada', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const { token, jefe } = await jefeListo();
    const ap = await env.conReloj(() => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token));
    expect(ap.statusCode).toBe(200);
    // Otro jefe, recién entrado y sin ventana de confirmación.
    const sinVentana = await env.entrar(await env.crearUsuario('jefe'));
    const r = await env.post(`/importaciones/${i.id}/anular`, { motivo: 'Error de captura' }, sinVentana);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: GENERICO_CONFIRMAR, codigo: 'confirmar_firma' });
    expect((await filasDe(e.emp.empresaId))[0]!.estado).toBe('aprobada');
  });

  it('el jefe anula con su código: queda anulada, con resolución anulada firmada, bitácora y la cuota liberada', async () => {
    const { e, i, jefe } = await aprobada();
    expect((await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 3 }), e.token)).statusCode).toBe(409);
    const otro = await env.crearUsuario('jefe');
    const r = await env.conReloj(async () => env.post(`/importaciones/${i.id}/anular`, { motivo: ' Error de captura ', codigoTotp: env.codigo(otro) }, await env.entrar(otro)));
    expect(r.statusCode, r.body).toBe(200);
    const a = r.json<Importacion>();
    expect(a).toMatchObject({ id: i.id, estado: 'anulada', anuladaPor: otro.id, motivoAnulacion: 'Error de captura', resueltaPor: jefe.id });
    expect(a.anuladaEn).toEqual(expect.any(String));
    expect(a.folioUtoh).not.toBeNull();
    expect(a.codigoCorto).toMatch(/^FD-/);
    const res = await env.consulta<{ decision: string; motivo: string; usuario_id: string; tipo_objeto: string }>(
      sql`select decision, motivo, usuario_id, tipo_objeto from utoh.resoluciones where objeto_id = ${i.id}::uuid order by n`,
    );
    expect(res.map((x) => [x.decision, x.tipo_objeto])).toEqual([['aprobada', 'importacion'], ['anulada', 'importacion']]);
    expect(res[1]).toMatchObject({ motivo: 'Error de captura', usuario_id: otro.id });
    const bit = await env.consulta<{ accion: string }>(sql`select accion from utoh.bitacora where empresa_id = ${e.emp.empresaId}::uuid and accion like 'Anuló%'`);
    expect(bit).toHaveLength(1);
    expect(bit[0]!.accion).toBe(`Anuló la importación [${a.folioUtoh}] de "${e.emp.nombre}" en "Sustancias reguladas sujetas a cuota". Motivo: Error de captura. Firma ${a.codigoCorto}`);
    // La cuota que ocupaba vuelve a estar disponible.
    expect((await env.post('/importaciones', cuerpo1(e.sus.id, { cantidad: 10 }), e.token)).statusCode).toBe(201);
  });

  it('mensajes del frontend: inexistente, solo aprobadas, motivo obligatorio; los demás reciben 403', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const { token, jefe } = await jefeListo();
    await env.conReloj(async () => {
      const c = (): string => env.codigo(jefe);
      const nada = await env.post(`/importaciones/${randomUUID()}/anular`, { motivo: 'x', codigoTotp: c() }, token);
      expect(nada.statusCode).toBe(404);
      expect(nada.json()).toEqual({ error: 'No se encontró la importación.' });
      const pendiente = await env.post(`/importaciones/${i.id}/anular`, { motivo: 'x', codigoTotp: c() }, token);
      expect(pendiente.statusCode).toBe(409);
      expect(pendiente.json()).toEqual({ error: 'Solo se puede anular una importación aprobada.' });
    });
    const ap = await env.conReloj(() => env.post(`/importaciones/${i.id}/resolver`, { decision: 'aprobada', motivo: 'ok', codigoTotp: env.codigo(jefe) }, token));
    const t2 = ap.cookies.find((c) => c.name === COOKIE)?.value;
    const sinMotivo = await env.post(`/importaciones/${i.id}/anular`, { motivo: '  ' }, t2);
    expect(sinMotivo.statusCode).toBe(400);
    expect(sinMotivo.json()).toEqual({ error: 'El motivo es obligatorio.' });

    const admin = await env.crearUsuario('admin2');
    const ra = await env.conReloj(async () => env.post(`/importaciones/${i.id}/anular`, { motivo: 'x', codigoTotp: env.codigo(admin) }, await env.entrar(admin)));
    expect(ra.statusCode).toBe(403);
    expect(ra.json()).toEqual({ error: NO_PERMISO });
    expect((await env.post(`/importaciones/${i.id}/anular`, { motivo: 'x' }, e.token)).statusCode).toBe(403);
    expect((await env.post(`/importaciones/${i.id}/anular`, { motivo: 'x' })).statusCode).toBe(401);
    expect((await filasDe(e.emp.empresaId))[0]!.estado).toBe('aprobada');
  });

  it('anular dos veces: la segunda responde que solo se anula una aprobada', async () => {
    const { i, token } = await aprobada();
    const primera = await env.post(`/importaciones/${i.id}/anular`, { motivo: 'Error' }, token);
    expect(primera.statusCode).toBe(200);
    const segunda = await env.post(`/importaciones/${i.id}/anular`, { motivo: 'Error' }, primera.cookies.find((c) => c.name === COOKIE)?.value ?? token);
    expect(segunda.statusCode).toBe(409);
    expect(segunda.json()).toEqual({ error: 'Solo se puede anular una importación aprobada.' });
  });
});

describe('GET /importaciones', () => {
  it('la empresa ve solo las suyas, aunque mande ?empresa=<otra>', async () => {
    const a = await preparar('2');
    const b = await preparar('2');
    const ia = await solicitar(a, cuerpo2(a.sus.id));
    const ib = await solicitar(b, cuerpo2(b.sus.id));
    for (const consulta of ['', `?empresa=${b.emp.empresaId}`, `?empresa=${a.emp.empresaId}`]) {
      const r = await env.get(`/importaciones${consulta}`, a.token);
      expect(r.statusCode).toBe(200);
      const ids = r.json<Importacion[]>().map((x) => x.id);
      expect(ids).toContain(ia.id);
      expect(ids).not.toContain(ib.id);
    }
    expect((await env.get('/importaciones')).statusCode).toBe(401);
  });

  it('el jefe y el ing ven todo y filtran por apartado, año, estado y empresa', async () => {
    const a = await preparar('2');
    const b = await preparar('1', { limite: 10 });
    const ia = await solicitar(a, cuerpo2(a.sus.id));
    const ib = await solicitar(b, cuerpo1(b.sus.id));
    await env.post(`/importaciones/${ib.id}/cancelar`, {}, b.token);
    for (const rol of ['jefe', 'ing'] as const) {
      const t = await env.entrar(await env.crearUsuario(rol));
      const todas = (await env.get(`/importaciones?anio=${AF}&limite=200`, t)).json<Importacion[]>().map((x) => x.id);
      expect(todas).toEqual(expect.arrayContaining([ia.id, ib.id]));
      expect((await env.get(`/importaciones?empresa=${a.emp.empresaId}`, t)).json<Importacion[]>().map((x) => x.id)).toEqual([ia.id]);
      expect((await env.get(`/importaciones?empresa=${b.emp.empresaId}&estado=cancelada`, t)).json<Importacion[]>().map((x) => x.id)).toEqual([ib.id]);
      expect((await env.get(`/importaciones?empresa=${b.emp.empresaId}&estado=pendiente`, t)).json()).toEqual([]);
      expect((await env.get(`/importaciones?empresa=${a.emp.empresaId}&apartado=1`, t)).json()).toEqual([]);
      expect((await env.get(`/importaciones?empresa=${a.emp.empresaId}&anio=${AF - 1}`, t)).json()).toEqual([]);
    }
    expect((await env.get(`/importaciones?empresa=${a.emp.empresaId}&limite=0`, await env.entrar(await env.crearUsuario('jefe')))).statusCode).toBe(400);
  });

  it('un admin ve solo su apartado; pedir otro apartado da 403', async () => {
    const a = await preparar('2');
    const b = await preparar('1', { limite: 10 });
    const ia = await solicitar(a, cuerpo2(a.sus.id));
    const ib = await solicitar(b, cuerpo1(b.sus.id));
    const t = await env.entrar(await env.crearUsuario('admin2'));
    const sin = (await env.get('/importaciones?limite=200', t)).json<Importacion[]>();
    expect(sin.every((x) => x.apartado === '2')).toBe(true);
    expect(sin.map((x) => x.id)).toContain(ia.id);
    expect(sin.map((x) => x.id)).not.toContain(ib.id);
    expect((await env.get('/importaciones?apartado=2', t)).statusCode).toBe(200);
    const otro = await env.get('/importaciones?apartado=1', t);
    expect(otro.statusCode).toBe(403);
    expect(otro.json()).toEqual({ error: NO_PERMISO });
  });
});

describe('las rutas están en el OpenAPI', () => {
  it('se documentan las cinco rutas de /importaciones', async () => {
    const r = await env.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    const paths = Object.keys(r.json<{ paths: Record<string, unknown> }>().paths);
    for (const p of ['/api/v1/importaciones', '/api/v1/importaciones/{id}/cancelar', '/api/v1/importaciones/{id}/resolver', '/api/v1/importaciones/{id}/anular']) {
      expect(paths).toContain(p);
    }
  });
});

describe('año fiscal y carga de gas de una solicitud', () => {
  it('una empresa no abre un año fiscal cualquiera: solo el vigente y el siguiente', async () => {
    const e = await preparar('2');
    await env.consulta(sql`delete from utoh.anios_fiscales where anio = 2094`);
    const r = await env.post('/importaciones', cuerpo2(e.sus.id, { fechaOrden: '2095-01-01' }), e.token);
    expect(r.statusCode, r.body).toBe(400);
    expect(r.json()).toEqual({ error: 'El Año Fiscal 2094 no está abierto. Revisa la fecha de orden.' });
    expect(await env.consulta(sql`select 1 from utoh.anios_fiscales where anio = 2094`)).toHaveLength(0);
    // Abierto por la UTOH, sí se acepta.
    await env.consulta(sql`insert into utoh.anios_fiscales (anio) values (2094)`);
    const abierto = await env.post('/importaciones', cuerpo2(e.sus.id, { fechaOrden: '2095-01-01' }), e.token);
    expect(abierto.statusCode, abierto.body).toBe(201);
  });

  it('la carga de gas admite máximo 5 decimales', async () => {
    const e = await preparar('3');
    const bien = await solicitar(e, cuerpo3(e.sus.id, { cargaGasKg: 1.12345 }));
    expect(bien['cargaGasKg']).toBe(1.12345);
    for (const cargaGasKg of [1.123456, 1e-9]) {
      const r = await env.post('/importaciones', cuerpo3(e.sus.id, { cargaGasKg }), e.token);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'La carga de gas admite máximo 5 decimales.' });
    }
  });

  it('medio emoji en el motivo de una resolución es 400', async () => {
    const e = await preparar('2');
    const i = await solicitar(e, cuerpo2(e.sus.id));
    const { token, jefe } = await jefeListo();
    const r = await env.post(`/importaciones/${i.id}/resolver`, { decision: 'rechazada', motivo: 'No \ud83d', codigoTotp: env.codigo(jefe) }, token);
    expect(r.statusCode).toBe(400);
  });
});
