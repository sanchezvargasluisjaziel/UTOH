import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { dispositivoAdjunto, limpiarNombre, nombreReservado, tieneFirma } from '../src/modulos/importaciones/adjuntos.js';
import { totalTm, validarFormulario } from '../src/modulos/importaciones/formulario.js';
import { errorCantidad, fmtCO2, fmtNum, round5 } from '../src/modulos/importaciones/validacion.js';
import { formularioPrueba, JPG, PDF, PNG } from './ayuda-importaciones.js';

type Obj = Record<string, unknown>;

/** Una copia del formulario válido (1 TM) con el valor de la ruta cambiado: con('proveedor.correo', 'x'). */
function con(ruta: string, valor: unknown, apartado = '1'): Obj {
  const f = formularioPrueba(1, apartado);
  const partes = ruta.split('.');
  const ultima = partes.pop() as string;
  const destino = partes.reduce<Obj>((o, p) => Reflect.get(o, p) as Obj, f);
  Reflect.set(destino, ultima, valor);
  return f;
}
const errorDe = (f: unknown, apartado = '1', cantidad = 1): string | null => {
  const r = validarFormulario(f, apartado, cantidad);
  return r.ok ? null : r.error;
};

// Ruta, etiqueta, largo máximo.
const TEXTOS: [string, string, number][] = [
  ['personaAutorizada', 'Nombre de la persona autorizada', 150],
  ['dniAutorizada', 'DNI de la persona autorizada', 20],
  ['sustancia.codigoAshrae', 'Código ASHRAE', 50],
  ['sustancia.nombreQuimico', 'Nombre químico', 150],
  ['sustancia.nombreComercial', 'Nombre comercial', 150],
  ['sustancia.tipoUso', 'Tipo de uso', 100],
  ['sustancia.fabricante', 'Fabricante', 150],
  ['sustancia.paisFabricacion', 'País de fabricación', 100],
  ['paisProcedencia', 'País de procedencia', 100],
  ['proveedor.nombre', 'Proveedor', 150],
  ['proveedor.direccion', 'Dirección del proveedor', 300],
  ['proveedor.factura', 'Número de factura', 100],
  ['transporte.puertoEmbarque', 'Puerto de embarque', 150],
  ['ingreso.aduanaIngreso', 'Aduana de ingreso', 150],
  ['ingreso.aduanaAforo', 'Aduana de aforo', 150],
  ['ingreso.agenciaAduanera', 'Agencia aduanera', 150],
];

const envase = (extra: Obj): Obj[] => [{ tipo: 'cilindro', descripcion: null, cantidad: 1, pesoKg: 1000, ...extra }];

const OTROS: [string, Obj, string][] = [
  ['DNI corto', con('dniAutorizada', '1234'), 'DNI de la persona autorizada no es válido.'],
  ['DNI con espacios', con('dniAutorizada', '0801 1990 12345'), 'DNI de la persona autorizada no es válido.'],
  ['tipo de sustancia vacío', con('sustancia.tipo', ''), 'Falta: Tipo de sustancia.'],
  ['tipo de sustancia desconocido', con('sustancia.tipo', 'toString'), 'Tipo de sustancia no es válido.'],
  ['sin sustancia', con('sustancia', null), 'Falta: Tipo de sustancia.'],
  ['sin envases', con('envases', null), 'Falta: Presentación (envases).'],
  ['lista de envases vacía', con('envases', []), 'Falta: Presentación (envases).'],
  ['11 envases', con('envases', Array.from({ length: 11 }, () => envase({})[0])), 'Presentación (envases) no es válido.'],
  ['envase sin tipo', con('envases', envase({ tipo: null })), 'Falta: Tipo de envase.'],
  ['envase de tipo desconocido', con('envases', envase({ tipo: 'bolsa' })), 'Tipo de envase no es válido.'],
  ['envase otro sin descripción', con('envases', envase({ tipo: 'otro', descripcion: ' ' })), 'Falta: Descripción del envase.'],
  ['envase otro con descripción larga', con('envases', envase({ tipo: 'otro', descripcion: 'x'.repeat(101) })), 'Descripción del envase no es válido.'],
  ['envase sin cantidad', con('envases', envase({ cantidad: null })), 'Falta: Cantidad de envases.'],
  ['cantidad de envases en cero', con('envases', envase({ cantidad: 0 })), 'Cantidad de envases no es válido.'],
  ['cantidad de envases con decimales', con('envases', envase({ cantidad: 1.5 })), 'Cantidad de envases no es válido.'],
  ['cantidad de envases excesiva', con('envases', envase({ cantidad: 1_000_001 })), 'Cantidad de envases no es válido.'],
  ['cantidad de envases con texto', con('envases', envase({ cantidad: 'dos' })), 'Cantidad de envases no es válido.'],
  ['envase sin peso', con('envases', envase({ pesoKg: '' })), 'Falta: Peso neto por envase.'],
  ['peso en cero', con('envases', envase({ pesoKg: 0 })), 'Peso neto por envase no es válido.'],
  ['peso negativo', con('envases', envase({ pesoKg: -1 })), 'Peso neto por envase no es válido.'],
  ['peso con tres decimales', con('envases', envase({ pesoKg: 13.625 })), 'Peso neto por envase no es válido.'],
  ['peso excesivo', con('envases', envase({ pesoKg: 100_000.01 })), 'Peso neto por envase no es válido.'],
  ['correo sin arroba', con('proveedor.correo', 'ventas'), 'Correo del proveedor no es válido.'],
  ['sin correo', con('proveedor.correo', ''), 'Falta: Correo del proveedor.'],
  ['sin proveedor', con('proveedor', null), 'Falta: Proveedor.'],
  ['medio vacío', con('transporte.medio', ''), 'Falta: Medio de transporte.'],
  ['medio desconocido', con('transporte.medio', 'tren'), 'Medio de transporte no es válido.'],
  ['almacén fiscal largo', con('ingreso.almacenFiscal', 'x'.repeat(151)), 'Almacén fiscal no es válido.'],
  ['sin tránsito interno', con('ingreso.transitoInterno', null), 'Falta: Tránsito interno.'],
  ['tránsito sin destino', con('ingreso.transitoInterno', true), 'Falta: Destino final.'],
  ['cantidad distinta', con('envases', envase({ cantidad: 2 })), 'La cantidad no coincide con los envases capturados.'],
];

describe('validarFormulario', () => {
  it('acepta el formulario completo y separa los datos personales', () => {
    const r = validarFormulario(formularioPrueba(1), '1', 1);
    if (!r.ok) throw new Error(r.error);
    expect(r.formulario.persona).toEqual({ personaAutorizada: 'María José Ñáñez', dniAutorizada: '0801-1990-12345' });
    expect(JSON.stringify(r.formulario.publico)).not.toMatch(/Ñáñez|0801-1990|personaAutorizada|dniAutorizada/);
    expect(r.formulario.totalTm).toBe(1);
  });

  it.each(TEXTOS)('%s: vacío, largo máximo y uno de más', (ruta, etiqueta, max) => {
    expect(errorDe(con(ruta, '   '))).toBe(`Falta: ${etiqueta}.`);
    expect(errorDe(con(ruta, undefined))).toBe(`Falta: ${etiqueta}.`);
    expect(errorDe(con(ruta, '1'.repeat(max)))).toBeNull();
    expect(errorDe(con(ruta, '1'.repeat(max + 1)))).toBe(`${etiqueta} no es válido.`);
  });

  it.each(OTROS)('%s', (_nombre, f, mensaje) => {
    expect(errorDe(f)).toBe(mensaje);
  });

  it('avisa del primer dato que falta, en el orden del diseño', () => {
    const orden = ['Nombre de la persona autorizada', 'DNI de la persona autorizada', 'Tipo de sustancia', 'Código ASHRAE'];
    const f: Obj = { sustancia: {} };
    expect(errorDe(undefined)).toBe(`Falta: ${orden[0]}.`);
    expect(errorDe(f)).toBe(`Falta: ${orden[0]}.`);
    f['personaAutorizada'] = 'Ana';
    expect(errorDe(f)).toBe(`Falta: ${orden[1]}.`);
    f['dniAutorizada'] = '08011990';
    expect(errorDe(f)).toBe(`Falta: ${orden[2]}.`);
    f['sustancia'] = { tipo: 'mezcla' };
    expect(errorDe(f)).toBe(`Falta: ${orden[3]}.`);
  });

  it('quita los espacios de los extremos y deja en null lo que no aplica', () => {
    const f = con('proveedor.nombre', '  Proveedor  ');
    Object.assign(f['ingreso'] as Obj, { almacenFiscal: ' ', destinoFinal: 'se ignora' });
    f['envases'] = envase({ descripcion: 'se ignora', cantidad: '1', pesoKg: '1000' });
    const r = validarFormulario(f, '1', 1);
    if (!r.ok) throw new Error(r.error);
    expect(r.formulario.publico.proveedor.nombre).toBe('Proveedor');
    expect(r.formulario.publico.ingreso).toMatchObject({ almacenFiscal: null, destinoFinal: null });
    expect(r.formulario.publico.envases).toEqual([{ tipo: 'cilindro', descripcion: null, cantidad: 1, pesoKg: 1000 }]);
  });

  it('en el apartado 3 no pide sustancia ni envases, no compara la cantidad y los guarda en null', () => {
    const r = validarFormulario(formularioPrueba(1, '1'), '3', 7);
    if (!r.ok) throw new Error(r.error);
    expect(r.formulario.publico).toMatchObject({ sustancia: null, envases: null });
    expect(r.formulario.totalTm).toBeNull();
    expect(errorDe(con('paisProcedencia', '', '3'), '3')).toBe('Falta: País de procedencia.');
  });

  it('rechaza lo que un jsonb no puede guardar', () => {
    expect(errorDe(con('proveedor.nombre', 'a\0b'))).toBe('Proveedor no es válido.');
    expect(errorDe(con('proveedor.nombre', 'a\ud800b'))).toBe('Proveedor no es válido.');
    expect(errorDe(con('proveedor.nombre', 'Hielo 🧊'))).toBeNull();
  });
});

describe('toneladas de los envases', () => {
  it.each([
    [[{ cantidad: 25, pesoKg: 13.62 }], 0.3405],
    [[{ cantidad: 1, pesoKg: 0.01 }], 0.00001],
    [[{ cantidad: 3, pesoKg: 11.35 }, { cantidad: 7, pesoKg: 0.8 }], 0.03965],
    // 0.1 + 0.2 en punto flotante da 0.30000000000000004.
    [[{ cantidad: 1, pesoKg: 100 }, { cantidad: 1, pesoKg: 200 }], 0.3],
    [Array.from({ length: 10 }, () => ({ cantidad: 1_000_000, pesoKg: 100_000 })), 1_000_000_000],
  ])('%j = %d TM exactas', (envases, tm) => {
    expect(totalTm(envases)).toBe(tm);
  });

  it('la cantidad admite 5 decimales y los mensajes los muestran; el TCO2eq sigue con 2', () => {
    expect(errorCantidad(0.3405, '1')).toBeNull();
    expect(errorCantidad(0.00001, '2')).toBeNull();
    expect(errorCantidad(0.000001, '2')).toBe('La cantidad admite máximo 5 decimales.');
    expect(errorCantidad(9_999_999.99999, '1')).toBeNull();
    expect([fmtNum(0.3405), fmtNum(12.5), fmtNum(1234), fmtNum(0.00001)]).toEqual(['0.3405', '12.50', '1,234.00', '0.00001']);
    expect(fmtCO2(616.305)).toMatch(/^616\.3[01] TCO₂eq$/);
    expect(round5(0.1 + 0.2)).toBe(0.3);
  });
});

describe('misma respuesta que la demostración (js/core/formulario-importacion.js)', () => {
  const ctx: Obj = {};
  ctx['window'] = ctx;
  vm.createContext(ctx);
  const ruta = resolve(fileURLToPath(new URL('../..', import.meta.url)), 'js/core/formulario-importacion.js');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- archivo fijo del frontend
  vm.runInContext(readFileSync(ruta, 'utf8'), ctx, { filename: ruta });
  const demo = ctx['formularioImportacion'] as { preparar(f: unknown, mod: string, tm: number): { error?: string; form?: unknown } };

  it('los mismos mensajes para los mismos errores', () => {
    const casos = [...TEXTOS.flatMap(([r, , max]) => [con(r, ' '), con(r, '1'.repeat(max + 1))]), ...OTROS.map(([, f]) => f), {}, null];
    for (const f of casos) {
      for (const apartado of ['1', '3']) expect(errorDe(f, apartado), JSON.stringify(f)).toBe(demo.preparar(f, apartado, 1).error ?? null);
    }
  });

  it('el mismo objeto cuando es válido', () => {
    for (const apartado of ['1', '3']) {
      const f = con('proveedor.nombre', ' Uno ', apartado);
      const r = validarFormulario(f, apartado, 1);
      if (!r.ok) throw new Error(r.error);
      // Ida y vuelta por JSON: los objetos de la demostración son de otro contexto de vm.
      expect({ ...r.formulario.persona, ...r.formulario.publico }).toEqual(JSON.parse(JSON.stringify(demo.preparar(f, apartado, 1).form)));
    }
  });
});

describe('archivos', () => {
  it('los primeros bytes deben ser los del tipo declarado', () => {
    expect([tieneFirma(PDF, 'application/pdf'), tieneFirma(JPG, 'image/jpeg'), tieneFirma(PNG, 'image/png')]).toEqual([true, true, true]);
    expect(tieneFirma(PDF, 'image/png')).toBe(false);
    expect(tieneFirma(PNG, 'application/pdf')).toBe(false);
    expect(tieneFirma(Buffer.from('%PD'), 'application/pdf')).toBe(false);
    expect(tieneFirma(Buffer.alloc(0), 'image/jpeg')).toBe(false);
    expect(tieneFirma(PDF, 'text/html')).toBe(false);
  });

  it.each([
    ['C:\\fakepath\\factura.pdf', 'factura.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['a\r\nSet-Cookie: x.pdf', 'aSet-Cookie: x.pdf'],
    ['factura\u202Efdp.exe', 'facturafdp.exe'],
    ['', 'documento'],
    ['..', 'documento'],
    ['carpeta/', 'documento'],
    ['Póliza ñ 2026.pdf', 'Póliza ñ 2026.pdf'],
  ])('nombre %j queda en %j', (entrada, salida) => {
    expect(limpiarNombre(entrada)).toBe(salida);
  });

  it('un nombre largo se recorta a 150 y conserva la extensión', () => {
    const n = limpiarNombre(`${'🧊'.repeat(200)}.pdf`);
    expect([...n]).toHaveLength(150);
    expect(n.endsWith('🧊.pdf')).toBe(true);
  });

  it('Content-Disposition no se puede partir y lleva el nombre real en filename*', () => {
    expect(dispositivoAdjunto('Póliza "1"; ñ.pdf')).toBe(`attachment; filename="Poliza _1__ n.pdf"; filename*=UTF-8''P%C3%B3liza%20%221%22%3B%20%C3%B1.pdf`);
    expect(dispositivoAdjunto("d'(1)*.pdf")).toContain('filename*=UTF-8\'\'d%27%281%29%2A.pdf');
    expect(nombreReservado({ tipo: 'poder', mime: 'image/jpeg' })).toBe('poder.jpg');
  });
});
