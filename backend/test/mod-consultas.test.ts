import { randomInt, randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neutralizarCelda } from '../src/modulos/consultas/excel.js';
import { FILAS_MAXIMAS, marcarTruncada, MENSAJE_TRUNCADA } from '../src/modulos/consultas/servicio.js';
import { conContexto } from '../src/db/contexto.js';
import { registrarResolucion } from '../src/firma/resoluciones.js';
import { montarEntorno, NO_PERMISO, SISTEMA, hex, type Empresa, type Entorno } from './ayuda-importaciones.js';

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let env: Entorno;

beforeAll(async () => {
  env = await montarEntorno();
});

afterAll(async () => {
  await env.cerrar();
});

const personal = async (rol: 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing'): Promise<string> => env.entrar(await env.crearUsuario(rol));

async function libro(res: { rawPayload: Buffer }): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
  return wb;
}

const encabezados = (hoja: ExcelJS.Worksheet): string[] => (hoja.getRow(1).values as (string | undefined)[]).slice(1).map((v) => String(v));

/** Empresa sin usuario con un nombre dado y un RTN aleatorio que ninguna otra prueba usa. */
async function empresaConNombre(nombre: string): Promise<{ id: string; rtn: string }> {
  const id = randomUUID();
  const rtn = `0801-2054-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
  await env.consulta(sql`insert into utoh.empresas (id, nombre, rtn, estado) values (${id}::uuid, ${nombre}, ${rtn}, 'activa')`);
  return { id, rtn };
}

async function fila(empresaId: string, apartado: string | null, tipo: string, accion: string): Promise<void> {
  await env.consulta(sql`insert into utoh.bitacora (usuario_id, empresa_id, apartado, tipo, accion)
    values (null, ${empresaId}::uuid, ${apartado}, ${tipo}, ${accion})`);
}

describe('marcarTruncada', () => {
  it('agrega el aviso y registra una advertencia solo cuando la hoja llegó al tope', () => {
    const avisos: Record<string, unknown>[] = [];
    const log = { warn: (o: Record<string, unknown>) => void avisos.push(o) };
    const llena = { nombre: 'Historial', columnas: ['A'], filas: Array.from({ length: FILAS_MAXIMAS }, (_, i) => [i]) };
    const r = marcarTruncada(llena, log);
    expect(r.filas).toHaveLength(FILAS_MAXIMAS + 1);
    expect(r.filas.at(-1)).toEqual([MENSAJE_TRUNCADA]);
    expect(MENSAJE_TRUNCADA).toBe('Exportación truncada a 100 000 filas');
    expect(avisos).toEqual([{ evento: 'exportacion_truncada', hoja: 'Historial', filas: FILAS_MAXIMAS }]);
    const corta = { nombre: 'Corta', columnas: ['A'], filas: [[1]] };
    expect(marcarTruncada(corta, log)).toBe(corta);
    expect(avisos).toHaveLength(1);
  });
});

describe('neutralizarCelda', () => {
  it('antepone un apóstrofo al texto que parece fórmula', () => {
    expect(neutralizarCelda('=HYPERLINK("http://x")')).toBe('\'=HYPERLINK("http://x")');
    for (const t of ['+1', '-1', '@suma', '\tx', '\rx']) expect(neutralizarCelda(t)).toBe(`'${t}`);
  });
  it('deja igual el texto normal, los números y las fechas', () => {
    expect(neutralizarCelda('Hola = mundo')).toBe('Hola = mundo');
    expect(neutralizarCelda(12.5)).toBe(12.5);
    expect(neutralizarCelda(-3)).toBe(-3);
    expect(neutralizarCelda(true)).toBe(true);
  });
  it('un valor vacío queda como texto vacío', () => {
    expect(neutralizarCelda(null)).toBe('');
    expect(neutralizarCelda(undefined)).toBe('');
  });
});

describe('GET /exportar/:tipo', () => {
  it('exporta empresas como Excel y neutraliza las fórmulas en todas las celdas de texto', async () => {
    const jefe = await personal('jefe');
    const e = await empresaConNombre(`=1+1 ${hex(6)}`);
    const res = await env.get('/exportar/empresas', jefe);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe(MIME);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(String(res.headers['content-disposition'])).toMatch(/^attachment; filename="UTOH_empresas_\d{4}-\d{2}-\d{2}\.xlsx"/);
    const hoja = (await libro(res)).getWorksheet('Empresas') as ExcelJS.Worksheet;
    expect(encabezados(hoja)).toEqual(['Razón social', 'RTN', 'Representante legal', 'Correo', 'Teléfono', 'Dirección', 'Estado', 'Motivo de baja', 'Fecha de alta']);
    let encontrada = false;
    hoja.eachRow((r) => {
      if (r.getCell(2).value === e.rtn) {
        encontrada = true;
        expect(r.getCell(1).value).toMatch(/^'=1\+1 /);
        expect(r.getCell(1).type).toBe(ExcelJS.ValueType.String);
        expect(r.getCell(7).value).toBe('Activa');
      }
    });
    expect(encontrada).toBe(true);
  });

  it('el respaldo del jefe lleva todas las hojas del frontend', async () => {
    const res = await env.get('/exportar/respaldo', await personal('jefe'));
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-disposition'])).toMatch(/filename="UTOH_respaldo_\d{4}-\d{2}-\d{2}\.xlsx"/);
    const wb = await libro(res);
    expect(wb.worksheets.map((h) => h.name)).toEqual([
      'Empresas', 'Solicitudes de registro', 'Cuotas', 'Sujetas a cuota', 'Sin cuota', 'Equipos', 'Usuarios', 'Historial',
    ]);
    expect(encabezados(wb.getWorksheet('Sujetas a cuota') as ExcelJS.Worksheet)).toEqual([
      'Folio solicitud', 'Folio UTOH', 'Empresa', 'Sustancia/Equipo', 'Fracción', 'Cantidad', 'Unidad', 'Fecha orden', 'Fecha llegada', 'AF', 'Estado',
      'Motivo', 'Resuelto por', 'Fecha resolución', 'Firma (FD)', 'Vigente hasta',
      'Proveedor', 'Número de factura', 'Medio de transporte', 'Aduana de ingreso',
    ]);
    expect(encabezados(wb.getWorksheet('Equipos') as ExcelJS.Worksheet).slice(20)).toEqual([
      'Condición', 'Tipo', 'Marca', 'Origen', 'Gas', 'Carga kg', 'Clasificación',
    ]);
    expect(encabezados(wb.getWorksheet('Usuarios') as ExcelJS.Worksheet)).toEqual(['Usuario', 'Correo', 'Rol', 'Empresa', 'Activo', 'Alta', 'Último acceso']);
    expect(encabezados(wb.getWorksheet('Historial') as ExcelJS.Worksheet)).toEqual(['Fecha', 'Usuario', 'Apartado', 'Empresa', 'Tipo', 'Acción']);
  });

  it('exporta importaciones y cuotas con sus columnas y neutraliza el texto', async () => {
    const jefe = await personal('jefe');
    const empresa = await env.empresaActiva('1');
    const sus = await env.sustancia('1');
    await env.cuota(empresa.empresaId, sus.id, 2055, 40, 100);
    await env.sembrar({ empresaId: empresa.empresaId, sustanciaId: sus.id, cantidad: 7.5, anio: 2055, estado: 'aprobada' });
    await env.consulta(sql`update utoh.empresas set nombre = ${`=SUMA(1) ${hex(4)}`} where id = ${empresa.empresaId}::uuid`);

    const imp = await libro(await env.get('/exportar/importaciones-1', jefe));
    const hojaI = imp.getWorksheet('Sujetas a cuota') as ExcelJS.Worksheet;
    let vistaI = false;
    hojaI.eachRow((r) => {
      const nombre = r.getCell(3).value;
      if (typeof nombre === 'string' && nombre.includes('SUMA(1)')) {
        vistaI = true;
        expect(r.getCell(3).value).toMatch(/^'=SUMA/);
        expect(r.getCell(6).value).toBe(7.5);
        expect(r.getCell(7).value).toBe('TM');
        expect(r.getCell(10).value).toBe(2055);
        expect(r.getCell(11).value).toBe('Aprobada');
      }
    });
    expect(vistaI).toBe(true);

    const cu = await libro(await env.get('/exportar/cuotas', jefe));
    const hojaC = cu.getWorksheet('Cuotas') as ExcelJS.Worksheet;
    expect(encabezados(hojaC)).toEqual(['Empresa', 'Sustancia', 'Año', 'Cuota (TM)', 'Cuota (TM CO2eq)', 'Estado', 'Motivo de baja']);
    let vistaC = false;
    hojaC.eachRow((r) => {
      if (r.getCell(2).value === sus.nombre) {
        vistaC = true;
        expect(r.getCell(1).value).toMatch(/^'=SUMA/);
        expect([r.getCell(3).value, r.getCell(4).value, r.getCell(5).value, r.getCell(6).value]).toEqual([2055, 40, 100, 'Activa']);
      }
    });
    expect(vistaC).toBe(true);
  });

  it('no exporta datos personales cifrados: el jefe los ve descifrados y el admin no', async () => {
    const e = await empresaConNombre(`Datos ${hex(6)}`);
    const rep = `Rep ${hex(4)}`;
    await env.consulta(sql`update utoh.empresas set representante_cifrado = ${env.cifrador.cifrar(rep, `empresas.representante.${e.id}`)}
      where id = ${e.id}::uuid`);
    const buscar = async (token: string): Promise<unknown> => {
      const hoja = (await libro(await env.get('/exportar/empresas', token))).getWorksheet('Empresas') as ExcelJS.Worksheet;
      let valor: unknown;
      hoja.eachRow((r) => {
        if (r.getCell(2).value === e.rtn) valor = r.getCell(3).value;
      });
      return valor;
    };
    expect(await buscar(await personal('jefe'))).toBe(rep);
    expect(await buscar(await personal('admin1'))).toBe('');
    // Ninguna celda del respaldo del ing lleva texto cifrado: se leen con exceljs, no en el binario comprimido.
    const cifrado = (await env.consulta<{ c: string }>(sql`select representante_cifrado as c from utoh.empresas where id = ${e.id}::uuid`))[0]!.c;
    const wb = await libro(await env.get('/exportar/respaldo', await personal('ing')));
    let celdas = 0;
    for (const hoja of wb.worksheets) {
      hoja.eachRow((fila) =>
        fila.eachCell((celda) => {
          celdas += 1;
          expect(celda.text).not.toContain(cifrado);
          expect(celda.text).not.toMatch(/^v1\./);
        }),
      );
    }
    expect(celdas).toBeGreaterThan(0);
  });

  it('el admin solo exporta lo de su apartado', async () => {
    const admin2 = await personal('admin2');
    expect((await env.get('/exportar/importaciones-2', admin2)).statusCode).toBe(200);
    for (const t of ['importaciones-1', 'importaciones-3', 'cuotas', 'usuarios', 'historial', 'solicitudes-registro']) {
      const r = await env.get(`/exportar/${t}`, admin2);
      expect(r.statusCode, t).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
    const wb = await libro(await env.get('/exportar/respaldo', admin2));
    expect(wb.worksheets.map((h) => h.name)).toEqual(['Empresas', 'Sin cuota']);
    const wb1 = await libro(await env.get('/exportar/respaldo', await personal('admin1')));
    expect(wb1.worksheets.map((h) => h.name)).toEqual(['Empresas', 'Cuotas', 'Sujetas a cuota']);
  });

  it('el ing exporta todo y la empresa no puede exportar', async () => {
    expect((await env.get('/exportar/respaldo', await personal('ing'))).statusCode).toBe(200);
    const empresa: Empresa = await env.empresaActiva('1');
    const token = await env.entrar(empresa);
    for (const t of ['respaldo', 'empresas', 'importaciones-1']) {
      const r = await env.get(`/exportar/${t}`, token);
      expect(r.statusCode, t).toBe(403);
      expect(r.json()).toEqual({ error: NO_PERMISO });
    }
  });

  it('OpenAPI documenta la exportación como archivo', async () => {
    const doc = (await env.get('/openapi.json')).json<{ paths: Record<string, { get: { responses: { 200: { content: Record<string, unknown> } } } }> }>();
    expect(doc.paths['/api/v1/exportar/{tipo}']?.get.responses[200].content).toEqual({ [MIME]: { schema: { type: 'string', format: 'binary' } } });
  });

  it('sin sesión es 401 y un tipo desconocido es 400', async () => {
    expect((await env.get('/exportar/empresas')).statusCode).toBe(401);
    expect((await env.get('/exportar/otra-cosa', await personal('jefe'))).statusCode).toBe(400);
  });
});

describe('GET /bitacora', () => {
  it('admin2 no ve filas del apartado 1 ni de sesión, y pedir el apartado 1 es 403', async () => {
    const e = await empresaConNombre(`Bit ${hex(6)}`);
    await fila(e.id, '1', 'general', 'fila del apartado 1');
    await fila(e.id, '2', 'general', 'fila del apartado 2');
    await fila(e.id, null, 'sesion', 'fila de sesión');
    const admin2 = await personal('admin2');
    const r = await env.get(`/bitacora?empresa=${e.id}`, admin2);
    expect(r.statusCode).toBe(200);
    const { movimientos } = r.json<{ movimientos: { accion: string; apartado: string | null }[] }>();
    expect(movimientos.map((m) => m.accion)).toEqual(['fila del apartado 2']);

    const general = await env.get('/bitacora?limite=200', admin2);
    const todos = general.json<{ movimientos: { apartado: string | null; tipo: string }[] }>().movimientos;
    expect(todos.every((m) => m.apartado === '2')).toBe(true);

    expect((await env.get('/bitacora?apartado=1', admin2)).statusCode).toBe(403);

    const jefe = await env.get(`/bitacora?empresa=${e.id}`, await personal('jefe'));
    expect(jefe.json<{ movimientos: { accion: string }[] }>().movimientos.map((m) => m.accion).sort()).toEqual([
      'fila de sesión', 'fila del apartado 1', 'fila del apartado 2',
    ]);
  });

  it('la empresa no consulta la bitácora general', async () => {
    const token = await env.entrar(await env.empresaActiva('1'));
    const r = await env.get('/bitacora', token);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: NO_PERMISO });
  });

  it('limite máximo 200: 201 y 0 dan 400', async () => {
    const jefe = await personal('jefe');
    expect((await env.get('/bitacora?limite=201', jefe)).statusCode).toBe(400);
    expect((await env.get('/bitacora?limite=0', jefe)).statusCode).toBe(400);
    expect((await env.get('/bitacora?limite=200', jefe)).statusCode).toBe(200);
    expect((await env.get('/bitacora?antesDe=abc', jefe)).statusCode).toBe(400);
  });

  it('pagina por n, de la más nueva a la más vieja', async () => {
    const e = await empresaConNombre(`Pag ${hex(6)}`);
    for (const a of ['uno', 'dos', 'tres']) await fila(e.id, '2', 'general', a);
    const jefe = await personal('jefe');
    interface Pagina { movimientos: { n: number; accion: string; creadaEn: string; usuario: string; tipo: string; empresaId: string }[]; siguiente: number | null }
    const p1 = (await env.get(`/bitacora?empresa=${e.id}&limite=2`, jefe)).json<Pagina>();
    expect(p1.movimientos.map((m) => m.accion)).toEqual(['tres', 'dos']);
    expect(p1.movimientos[0]?.n).toBeGreaterThan(p1.movimientos[1]?.n as number);
    expect(p1.siguiente).toBe(p1.movimientos[1]?.n);
    expect(p1.movimientos[0]).toMatchObject({ tipo: 'general', usuario: 'Sistema', empresaId: e.id });
    expect(Number.isNaN(Date.parse(p1.movimientos[0]?.creadaEn as string))).toBe(false);
    const p2 = (await env.get(`/bitacora?empresa=${e.id}&limite=2&antesDe=${p1.siguiente}`, jefe)).json<Pagina>();
    expect(p2.movimientos.map((m) => m.accion)).toEqual(['uno']);
    expect(p2.siguiente).toBeNull();
  });

  it('filtra por tipo y por apartado, y no devuelve hashes ni datos internos', async () => {
    const e = await empresaConNombre(`Fil ${hex(6)}`);
    await fila(e.id, '1', 'cuota', 'a');
    await fila(e.id, '2', 'edicion', 'b');
    const jefe = await personal('jefe');
    const porTipo = (await env.get(`/bitacora?empresa=${e.id}&tipo=cuota`, jefe)).json<{ movimientos: { accion: string }[] }>();
    expect(porTipo.movimientos.map((m) => m.accion)).toEqual(['a']);
    const porApartado = await env.get(`/bitacora?empresa=${e.id}&apartado=2`, jefe);
    expect(porApartado.json<{ movimientos: { accion: string }[] }>().movimientos.map((m) => m.accion)).toEqual(['b']);
    expect(porApartado.payload).not.toMatch(/hash|ip_hmac|detalle/);
    expect((await env.get('/bitacora?tipo=inventado', jefe)).statusCode).toBe(400);
  });

  it('filtra por fechas inclusivas (desde y hasta)', async () => {
    const e = await empresaConNombre(`Fec ${hex(6)}`);
    await fila(e.id, '2', 'general', 'hoy');
    const jefe = await personal('jefe');
    const hoy = new Date().toISOString().slice(0, 10);
    const manana = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const ayer = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const lista = async (q: string) => (await env.get(`/bitacora?empresa=${e.id}&${q}`, jefe)).json<{ movimientos: unknown[] }>().movimientos.length;
    expect(await lista(`desde=${ayer}&hasta=${manana}`)).toBe(1);
    expect(await lista(`desde=${manana}`)).toBe(0);
    expect(await lista(`hasta=${ayer}`)).toBe(0);
    expect((await env.get('/bitacora?desde=2026-13-45', jefe)).statusCode).toBe(400);
    expect(hoy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('GET /historial/empresas/:id', () => {
  it('la empresa ve el suyo y no el de otra; el jefe ve cualquiera', async () => {
    const mia: Empresa = await env.empresaActiva('1');
    const otra: Empresa = await env.empresaActiva('1');
    await fila(mia.empresaId, '1', 'cuota', 'movimiento mío');
    await fila(otra.empresaId, '1', 'cuota', 'movimiento ajeno');
    const token = await env.entrar(mia);

    const propio = await env.get(`/historial/empresas/${mia.empresaId}`, token);
    expect(propio.statusCode).toBe(200);
    const cuerpo = propio.json<{ movimientos: { accion: string }[]; firmas: unknown[]; siguiente: number | null }>();
    expect(cuerpo.movimientos.map((m) => m.accion)).toContain('movimiento mío');
    expect(cuerpo.movimientos.map((m) => m.accion)).not.toContain('movimiento ajeno');
    expect(Array.isArray(cuerpo.firmas)).toBe(true);

    const ajeno = await env.get(`/historial/empresas/${otra.empresaId}`, token);
    expect(ajeno.statusCode).toBe(403);
    expect(ajeno.json()).toEqual({ error: NO_PERMISO });

    const jefe = await env.get(`/historial/empresas/${otra.empresaId}`, await personal('jefe'));
    expect(jefe.json<{ movimientos: { accion: string }[] }>().movimientos.map((m) => m.accion)).toContain('movimiento ajeno');
  });

  it('filtra por tipo y fechas, y el admin solo ve las filas de su apartado', async () => {
    const e = await empresaConNombre(`His ${hex(6)}`);
    await fila(e.id, '1', 'cuota', 'del 1');
    await fila(e.id, '2', 'cuota', 'del 2');
    await fila(e.id, '2', 'edicion', 'edición del 2');
    const admin2 = await personal('admin2');
    const lista = async (token: string, q = '') =>
      (await env.get(`/historial/empresas/${e.id}${q}`, token)).json<{ movimientos: { accion: string }[] }>().movimientos.map((m) => m.accion);
    expect(await lista(admin2)).toEqual(['edición del 2', 'del 2']);
    const jefe = await personal('jefe');
    expect(await lista(jefe, '?tipo=edicion')).toEqual(['edición del 2']);
    expect(await lista(jefe, '?desde=2999-01-01')).toEqual([]);
    expect((await env.get(`/historial/empresas/${e.id}?limite=201`, jefe)).statusCode).toBe(400);
    expect((await env.get('/historial/empresas/no-es-uuid', jefe)).statusCode).toBe(400);
  });

  it('incluye las firmas (resoluciones) de la empresa con su código corto', async () => {
    const empresa = await env.empresaActiva('1');
    const jefeU = await env.crearUsuario('jefe');
    const folio = `SOL-REG-2054-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    const { codigoCorto } = await conContexto(env.dueno, SISTEMA, (trx) =>
      registrarResolucion(trx, env.firmador, {
        tipoObjeto: 'registro', objetoId: randomUUID(), folio, decision: 'aprobada', motivo: 'Todo en orden', usuarioId: jefeU.id,
        usuarioNombre: jefeU.usuario, empresaId: empresa.empresaId, apartado: '1', confirmadoMfaEn: new Date(),
      }),
    );
    const token = await env.entrar(jefeU);
    const { firmas } = (await env.get(`/historial/empresas/${empresa.empresaId}`, token)).json<{
      firmas: { folio: string; tipo: string; decision: string; codigoCorto: string; motivo: string; creadaEn: string }[];
    }>();
    expect(firmas).toHaveLength(1);
    expect(firmas[0]).toMatchObject({ folio, tipo: 'Registro', decision: 'aprobada', codigoCorto, motivo: 'Todo en orden' });
    expect(Number.isNaN(Date.parse(firmas[0]?.creadaEn as string))).toBe(false);
    // La propia empresa también ve sus firmas.
    const propias = (await env.get(`/historial/empresas/${empresa.empresaId}`, await env.entrar(empresa))).json<{ firmas: unknown[] }>();
    expect(propias.firmas).toHaveLength(1);
  });
});

describe('fechas de los filtros', () => {
  it('el año 0000 es 400, no un error del servidor', async () => {
    const e = await env.empresaActiva('1');
    const jefe = await personal('jefe');
    for (const url of ['/bitacora', `/historial/empresas/${e.empresaId}`]) {
      for (const q of ['desde=0000-01-01', 'hasta=0000-12-31']) expect((await env.get(`${url}?${q}`, jefe)).statusCode, url).toBe(400);
      expect((await env.get(`${url}?desde=0001-01-01`, jefe)).statusCode).toBe(200);
    }
  });
});
