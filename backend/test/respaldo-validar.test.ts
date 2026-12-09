import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { analizarRespaldo, MOTIVO_PERSONAL } from '../src/respaldo/validar.js';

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
