import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { analizarRespaldo, MOTIVO_ADJUNTOS, MOTIVO_PERSONAL, MOTIVO_REVISIONES } from '../src/respaldo/validar.js';
import { formularioPrueba } from './ayuda-importaciones.js';

const RAIZ_REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
// eslint-disable-next-line security/detect-non-literal-fs-filename -- archivo fijo de las pruebas
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/respaldo-demo-v2.json', import.meta.url), 'utf8')) as Record<string, unknown>;

type Respaldo = Record<string, unknown> & {
  companies: Record<string, unknown>[];
  quotas: Record<string, unknown>[];
  imports: Record<string, unknown>[];
  users: Record<string, unknown>[];
  registrationRequests: Record<string, unknown>[];
};
const fresco = (): Respaldo => structuredClone(FIXTURE) as Respaldo;

/**
 * Carga las reglas del frontend (js/core/storage.js, js/core/validators.js y js/modals/import-db.js)
 * en un contexto vm, como el arnés de tests/harness.js, para comparar mensajes con los de ahí.
 */
function reglasFrontend(): { validar(data: unknown): string | null } {
  const ctx: Record<string, unknown> = { console };
  ctx['window'] = ctx;
  ctx['registrarAccionesSimples'] = () => undefined;
  ctx['addEventListener'] = () => undefined;
  vm.createContext(ctx);
  for (const archivo of ['js/core/storage.js', 'js/core/validators.js', 'js/modals/import-db.js']) {
    const ruta = resolve(RAIZ_REPO, archivo);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivos fijos del frontend
    vm.runInContext(readFileSync(ruta, 'utf8'), ctx, { filename: ruta });
  }
  const v2 = ctx['validateV2Backup'] as (d: unknown) => string | null;
  const db = ctx['validateDatabasePayload'] as (d: unknown, o: unknown) => string | null;
  return {
    // La rama v2 de buildStateFromBackup: primero la forma del respaldo y después sus registros.
    validar: (data) => {
      const d = data as Respaldo;
      return v2(d) ?? db({ companies: d.companies, quotas: d.quotas, imports: d.imports }, { v2: true });
    },
  };
}

describe('analizarRespaldo con el respaldo de demostración (buildDemoStateV2)', () => {
  it('no tiene errores y da los conteos esperados', () => {
    const a = analizarRespaldo(fresco());
    expect(a.errores).toEqual([]);
    expect(a.importable).toEqual({
      sustancias: 87,
      anios: 3,
      empresas: 3,
      usuariosEmpresa: 3,
      cuotas: 3,
      asignaciones: 3,
      solicitudes: 3,
      importaciones: 4,
      resolucionesHistoricas: 0,
      entradasBitacora: 8,
    });
  });

  it('los 5 usuarios del personal quedan omitidos con el motivo exacto', () => {
    const a = analizarRespaldo(fresco());
    expect(a.omitidos).toHaveLength(5);
    for (const o of a.omitidos) expect(o.motivo).toBe(MOTIVO_PERSONAL);
    expect(MOTIVO_PERSONAL).toBe('Usuario del personal: créalo con usuario:crear.');
    // El elemento identifica el registro sin datos personales (ni usuario ni correo).
    expect(JSON.stringify(a.omitidos)).not.toContain('@');
    expect(JSON.stringify(a.omitidos)).not.toContain('admin.cuota');
  });

  it('es pura: no cambia el objeto que recibe', () => {
    const r = fresco();
    const copia = structuredClone(r);
    analizarRespaldo(r);
    expect(r).toEqual(copia);
  });
});

describe('analizarRespaldo usa los mismos mensajes que el frontend', () => {
  const frontend = reglasFrontend();

  it('un respaldo sin companies', () => {
    const r = fresco();
    delete (r as Record<string, unknown>)['companies'];
    const esperado = frontend.validar(r);
    expect(esperado).toBe('Falta "companies" en el respaldo.');
    expect(analizarRespaldo(r).errores).toEqual([esperado]);
  });

  it('una empresa con un id repetido', () => {
    const r = fresco();
    r.companies[1]!['id'] = r.companies[0]!['id'];
    const esperado = frontend.validar(r);
    expect(esperado).toBe('companies[1]: "id" faltante o repetido.');
    expect(analizarRespaldo(r).errores).toEqual([esperado]);
  });

  it('una cuota de una empresa que no existe y una importación con qty no válida', () => {
    const r = fresco();
    r.quotas[0]!['company'] = 'Otra empresa';
    expect(analizarRespaldo(r).errores).toEqual([frontend.validar(r)]);
    const s = fresco();
    s.imports[2]!['qty'] = 0;
    expect(analizarRespaldo(s).errores).toEqual([frontend.validar(s)]);
  });

  it('una lista que no es lista', () => {
    const r = fresco();
    (r as Record<string, unknown>)['imports'] = {};
    expect(analizarRespaldo(r).errores).toEqual([frontend.validar(r)]);
  });
});

describe('analizarRespaldo: lo que la base exigiría al importar', () => {
  it('rechaza lo que no es un objeto o no es un respaldo v2', () => {
    expect(analizarRespaldo(null).errores).toHaveLength(1);
    expect(analizarRespaldo([]).errores).toHaveLength(1);
    expect(analizarRespaldo({ companies: [], quotas: [], imports: [] }).errores[0]).toContain('v2');
  });

  it('una aprobada del apartado 1 sin cuota es un error', () => {
    const r = fresco();
    r.quotas = r.quotas.filter((q) => q['substance'] !== 'R-22');
    const a = analizarRespaldo(r);
    expect(a.errores.some((e) => e.startsWith('imports[0]') && e.includes('cuota'))).toBe(true);
  });

  it('las aprobadas que exceden la cuota son un error', () => {
    const r = fresco();
    const q = r.quotas.find((x) => x['substance'] === 'R-410A')!;
    q['limit'] = 299;
    const a = analizarRespaldo(r);
    expect(a.errores.some((e) => e.includes('excede') && e.includes('R-410A'))).toBe(true);
  });

  it('la cuota se compara con 5 decimales, no con 2', () => {
    const r = fresco();
    r.quotas.find((x) => x['substance'] === 'R-410A')!['limit'] = 300;
    const extra = structuredClone(r.imports[1]!);
    Object.assign(extra, { id: 'imp-extra', qty: 0.00001, status: 'pendiente', requestFolio: 'SOL-IMP-2026-M1-999999' });
    delete extra['resolution'];
    r.imports.push(extra);
    expect(analizarRespaldo(r).errores).toEqual([expect.stringContaining('suman 300.00001 TM')]);
    extra['qty'] = 0.000001;
    expect(analizarRespaldo(r).errores).toContain('imports[4]: la cantidad admite máximo 5 decimales.');
  });

  it('la revisión del encargado no se importa y sus movimientos no quedan en la fila de la empresa', () => {
    const r = fresco();
    r.imports[0]!['review'] = { opinion: 'no_recomendada', reason: 'Interna', by: 'admin.cuota', at: '2026-12-01T12:00:00.000Z' };
    const movimiento = { timestamp: '2026-12-01 12:00', user: 'admin.cuota', module: 'x', action: 'Interna', companyId: 'c1' };
    (r['auditLogs'] as Record<string, unknown>[]).push({ ...movimiento, kind: 'revision' }, { ...movimiento, action: 'Normal', kind: 'solicitud' });
    const a = analizarRespaldo(r);
    expect(a.errores).toEqual([]);
    expect(a.omitidos).toContainEqual({ elemento: 'Revisiones del encargado (1)', motivo: MOTIVO_REVISIONES });
    const de = (accion: string) => a.plan?.bitacora.find((x) => x.accion === accion)?.empresaClave;
    expect([de('Interna'), de('Normal')]).toEqual([null, 'c1']);
  });

  it('valida el formulario (form) si viene, y cuenta los documentos como omitidos', () => {
    const r = fresco();
    const imp = r.imports[2]!;
    imp['form'] = formularioPrueba(45, '2');
    imp['adjuntos'] = [{ id: 'd1' }, { id: 'd2' }];
    const bien = analizarRespaldo(r);
    expect(bien.errores).toEqual([]);
    expect(bien.plan!.importaciones[2]!.formulario).toMatchObject({ persona: { dniAutorizada: '0801-1990-12345' }, totalTm: 45 });
    expect(bien.plan!.importaciones[0]!.formulario).toBeNull();
    expect(bien.omitidos).toContainEqual({ elemento: 'Documentos de las importaciones (2)', motivo: MOTIVO_ADJUNTOS });

    imp['form'] = { ...formularioPrueba(45, '2'), paisProcedencia: '' };
    expect(analizarRespaldo(r).errores).toEqual(['imports[2].form: Falta: País de procedencia.']);
    imp['form'] = formularioPrueba(44, '2');
    expect(analizarRespaldo(r).errores).toEqual(['imports[2].form: La cantidad no coincide con los envases capturados.']);
    imp['form'] = 'texto';
    expect(analizarRespaldo(r).errores).toEqual(['imports[2].form: Falta: Nombre de la persona autorizada.']);
    imp['form'] = null;
    expect(analizarRespaldo(r).errores).toEqual([]);
  });

  it('el PCG aplicado y el TCO₂eq de una aprobada viajan en el plan, y se rechazan si no son números válidos', () => {
    const r = fresco();
    Object.assign(r.imports[0]!, { pcgAplicado: 1700, tco2: 204_000 });
    expect(analizarRespaldo(r).plan?.importaciones[0]).toMatchObject({ pcgAplicado: 1700, tco2: 204_000 });
    expect(analizarRespaldo(fresco()).plan?.importaciones[0]).toMatchObject({ pcgAplicado: null, tco2: null });
    // En los apartados 2 y 3 no aplican: se ignoran, porque la base no los admite.
    const otro = fresco();
    Object.assign(otro.imports[2]!, { pcgAplicado: 3, tco2: 135 });
    expect(analizarRespaldo(otro).plan?.importaciones[2]).toMatchObject({ pcgAplicado: null, tco2: null });
    for (const [campo, malo] of [['pcgAplicado', 0], ['pcgAplicado', '1700'], ['tco2', -1], ['tco2', 'x']] as const) {
      const m = fresco();
      Object.assign(m.imports[0]!, { [campo]: malo });
      const { errores, plan } = analizarRespaldo(m);
      expect(errores, `${campo} ${String(malo)}`).toEqual([`imports[0]: "${campo}" no es un número válido.`]);
      expect(plan).toBeNull();
    }
  });

  it('un RTN que no tiene 14 dígitos es un error (la base lo rechazaría)', () => {
    const r = fresco();
    r.companies[0]!['rtn'] = '0801-1990';
    expect(analizarRespaldo(r).errores.some((e) => e.startsWith('companies[0]') && e.includes('RTN'))).toBe(true);
  });

  it('cuenta las resoluciones firmadas (con short) y rechaza un short repetido o mal formado', () => {
    const r = fresco();
    const res = r.imports[0]!['resolution'] as Record<string, unknown>;
    res['short'] = 'FD-A1F3-9C0E-77B2-04DD';
    res['by'] = 'jefe';
    const reg = r.registrationRequests[0]!['resolution'] as Record<string, unknown>;
    reg['short'] = 'FD-B2C4-0000-1111-2222';
    reg['by'] = 'jefe';
    expect(analizarRespaldo(r).errores).toEqual([]);
    expect(analizarRespaldo(r).importable.resolucionesHistoricas).toBe(2);

    reg['short'] = 'FD-A1F3-9C0E-77B2-04DD';
    expect(analizarRespaldo(r).errores.some((e) => e.includes('repetid'))).toBe(true);
    reg['short'] = 'firma-cualquiera';
    expect(analizarRespaldo(r).errores.some((e) => e.includes('short'))).toBe(true);
  });

  it('un usuario de empresa sin empresa conocida es un error y uno con rol desconocido también', () => {
    const r = fresco();
    const u = r.users.find((x) => x['role'] === 'empresa')!;
    u['companyId'] = 'no-existe';
    expect(analizarRespaldo(r).errores.some((e) => e.startsWith('users['))).toBe(true);
    const s = fresco();
    s.users[0]!['role'] = 'superjefe';
    expect(analizarRespaldo(s).errores.some((e) => e.startsWith('users[0]'))).toBe(true);
  });

  it('un usado del apartado 3 con un gas sujeto a cuota es un error (Art. 70)', () => {
    const r = fresco();
    const imp = r.imports.find((i) => i['module'] === '3')!;
    imp['condition'] = 'usado';
    imp['gasSubstanceId'] = 's4'; // R-22, apartado 1
    expect(analizarRespaldo(r).errores.some((e) => e.includes('Art. 70'))).toBe(true);
  });
});

describe('texto que la base no puede guardar', () => {
  it('el carácter nulo y medio emoji se avisan al simular, en cualquier parte del respaldo', () => {
    const a = fresco();
    (a['auditLogs'] as Record<string, unknown>[])[0]!['action'] = 'Editó\0algo';
    expect(analizarRespaldo(a)).toMatchObject({ plan: null, errores: ['auditLogs[0].action: tiene un carácter que no se puede guardar. Corrige ese texto en el archivo.'] });
    const b = fresco();
    b.imports[1]!['form'] = { proveedor: { nombre: 'Uno \ud83d' } };
    expect(analizarRespaldo(b).errores).toEqual(['imports[1].form.proveedor.nombre: tiene un carácter que no se puede guardar. Corrige ese texto en el archivo.']);
    const c = fresco();
    c.companies[0]!['address'] = 'Colonia 😀';
    expect(analizarRespaldo(c).errores).toEqual([]);
  });

  it('la carga de gas admite máximo 5 decimales, como en la API', () => {
    const r = fresco();
    const imp = r.imports.find((x) => x['module'] === '3')!;
    imp['gasChargeKg'] = 1.1234567;
    expect(analizarRespaldo(r).errores).toEqual([`imports[${r.imports.indexOf(imp)}]: la carga de gas admite máximo 5 decimales.`]);
  });
});
