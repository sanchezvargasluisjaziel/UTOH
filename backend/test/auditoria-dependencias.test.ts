import { describe, expect, it } from 'vitest';
import { EXCEPCIONES, evaluar, type Excepcion, type SalidaAudit } from '../scripts/auditoria-dependencias.js';

const HOY = new Date('2026-12-08T12:00:00Z');
const lista: Excepcion[] = [{ id: 'GHSA-aaaa-bbbb-cccc', paquete: 'unzipper', severidad: 'high', motivo: 'no alcanzable', vence: '2027-06-30' }];

const alerta = (id: string, name: string, severity = 'high') => ({ source: 1, name, url: `https://github.com/advisories/${id}`, severity, title: 'Algo' });
const salida = (...via: (string | ReturnType<typeof alerta>)[]): SalidaAudit => ({ vulnerabilities: { exceljs: { via }, unzipper: { via } } });

describe('auditoría de dependencias', () => {
  it('acepta una alerta que está en la lista y vigente, y no repite la misma alerta', () => {
    const r = evaluar(salida(alerta('GHSA-aaaa-bbbb-cccc', 'unzipper'), 'unzipper'), lista, HOY);
    expect(r.fallos).toEqual([]);
    expect(r.aceptadas).toHaveLength(1);
    expect(r.aceptadas[0]).toContain('vence 2027-06-30');
  });

  it('falla con una alerta que no está en la lista', () => {
    const r = evaluar(salida(alerta('GHSA-xxxx-yyyy-zzzz', 'unzipper')), lista, HOY);
    expect(r.fallos).toHaveLength(1);
    expect(r.fallos[0]).toContain('GHSA-xxxx-yyyy-zzzz');
  });

  it('falla si el id está en la lista pero el paquete no coincide', () => {
    expect(evaluar(salida(alerta('GHSA-aaaa-bbbb-cccc', 'otro')), lista, HOY).fallos).toHaveLength(1);
  });

  it('falla cuando la excepción ya venció y vuelve a pasar un día antes', () => {
    expect(evaluar(salida(alerta('GHSA-aaaa-bbbb-cccc', 'unzipper')), lista, new Date('2027-07-01T00:00:00Z')).fallos[0]).toContain('venció el 2027-06-30');
    expect(evaluar(salida(alerta('GHSA-aaaa-bbbb-cccc', 'unzipper')), lista, new Date('2027-06-30T23:59:00Z')).fallos).toEqual([]);
  });

  it('ignora las severidades bajas y las dependencias que solo apuntan a otro paquete', () => {
    expect(evaluar(salida(alerta('GHSA-xxxx-yyyy-zzzz', 'unzipper', 'low'), 'unzipper'), lista, HOY).fallos).toEqual([]);
  });

  it('falla si npm audit no devolvió un resultado válido', () => {
    expect(evaluar({ error: { code: 'ENOTFOUND' } }, lista, HOY).fallos).toHaveLength(1);
    expect(evaluar({}, lista, HOY).fallos).toHaveLength(1);
  });

  it('falla si la severidad actual es mayor que la aprobada en la excepción; igual o menor pasa', () => {
    const r = evaluar(salida(alerta('GHSA-aaaa-bbbb-cccc', 'unzipper', 'critical')), lista, HOY);
    expect(r.fallos).toHaveLength(1);
    expect(r.fallos[0]).toContain('severidad');
    expect(evaluar(salida(alerta('GHSA-aaaa-bbbb-cccc', 'unzipper', 'moderate')), lista, HOY).fallos).toEqual([]);
  });

  it('falla con una alerta sin url ni id, o con una severidad desconocida', () => {
    const sinUrl = { source: 1, name: 'unzipper', severity: 'high', title: 'Algo' };
    expect(evaluar({ vulnerabilities: { unzipper: { via: [sinUrl] } } }, lista, HOY).fallos).toHaveLength(1);
    const rara = { ...alerta('GHSA-aaaa-bbbb-cccc', 'unzipper'), severity: 'grave' };
    expect(evaluar({ vulnerabilities: { unzipper: { via: [rara] } } }, lista, HOY).fallos).toHaveLength(1);
    const sinSeveridad = { source: 1, name: 'unzipper', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', title: 'Algo' };
    expect(evaluar({ vulnerabilities: { unzipper: { via: [sinSeveridad] } } }, lista, HOY).fallos).toHaveLength(1);
  });

  it('la misma alerta en un paquete fuera de la lista no queda oculta por la del paquete aceptado', () => {
    const r = evaluar({ vulnerabilities: {
      unzipper: { via: [alerta('GHSA-aaaa-bbbb-cccc', 'unzipper')] },
      otro: { via: [alerta('GHSA-aaaa-bbbb-cccc', 'otro')] },
    } }, lista, HOY);
    expect(r.aceptadas).toHaveLength(1);
    expect(r.fallos).toHaveLength(1);
    expect(r.fallos[0]).toContain('otro');
  });

  it('las excepciones reales llevan id GHSA, motivo y vencimiento con formato de fecha', () => {
    expect(EXCEPCIONES.length).toBeGreaterThan(0);
    for (const e of EXCEPCIONES) {
      expect(e.id).toMatch(/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
      expect(e.motivo.length).toBeGreaterThan(20);
      expect(e.vence).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(['moderate', 'high', 'critical']).toContain(e.severidad);
    }
  });
});
