import { describe, expect, it } from 'vitest';
import { canonico } from '../src/cripto/canonico.js';

describe('canonico', () => {
  it('ordena las llaves en todos los niveles y no deja espacios', () => {
    expect(canonico({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
    expect(canonico({ z: { y: { x: 1, w: [3, { v: null, u: true }] } }, a: 'x' })).toBe(
      '{"a":"x","z":{"y":{"w":[3,{"u":true,"v":null}],"x":1}}}',
    );
  });

  it('el mismo contenido con llaves en otro orden da el mismo texto', () => {
    expect(canonico({ a: 1, b: { c: 2, d: 3 } })).toBe(canonico({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('respeta el orden de los arreglos y escapa las cadenas como JSON', () => {
    expect(canonico([3, 1, 2])).toBe('[3,1,2]');
    expect(canonico({ t: 'comillas " y \\ y ñ\n' })).toBe('{"t":"comillas \\" y \\\\ y ñ\\n"}');
  });

  it('acepta valores primitivos y null', () => {
    expect(canonico(null)).toBe('null');
    expect(canonico(false)).toBe('false');
    expect(canonico(12.5)).toBe('12.5');
    expect(canonico('hola')).toBe('"hola"');
  });

  it('rechaza NaN, infinitos y undefined, diciendo dónde', () => {
    expect(() => canonico(NaN)).toThrow('Número no finito en $');
    expect(() => canonico(Infinity)).toThrow('Número no finito en $');
    expect(() => canonico({ a: -Infinity })).toThrow('Número no finito en $.a');
    expect(() => canonico(undefined)).toThrow('Valor de tipo undefined no se puede firmar en $');
    expect(() => canonico({ a: undefined })).toThrow('Valor de tipo undefined no se puede firmar en $.a');
    expect(() => canonico([1, undefined])).toThrow('Valor de tipo undefined no se puede firmar en $[1]');
    expect(() => canonico([1, , 2])).toThrow('Valor de tipo undefined no se puede firmar en $[1]');
    expect(() => canonico({ [Symbol('s')]: 1 })).toThrow('Las llaves de tipo símbolo no se pueden firmar en $');
  });

  it('rechaza funciones, símbolos, bigint y referencias circulares', () => {
    expect(() => canonico(() => 1)).toThrow('Valor de tipo function no se puede firmar en $');
    expect(() => canonico({ f: () => 1 })).toThrow('Valor de tipo function no se puede firmar en $.f');
    expect(() => canonico(Symbol('s'))).toThrow('Valor de tipo symbol no se puede firmar en $');
    expect(() => canonico(10n)).toThrow('Valor de tipo bigint no se puede firmar en $');
    const ciclo: Record<string, unknown> = {};
    ciclo.yo = ciclo;
    expect(() => canonico(ciclo)).toThrow('Referencia circular en $.yo');
  });

  it('rechaza objetos que no son simples (fechas, mapas, búferes) para que quien firma los convierta explícitamente', () => {
    expect(() => canonico({ fecha: new Date(0) })).toThrow('Solo se firman objetos simples y arreglos; $.fecha no lo es');
    expect(() => canonico(new Map())).toThrow('Solo se firman objetos simples y arreglos; $ no lo es');
    expect(() => canonico(Buffer.from('a'))).toThrow('Solo se firman objetos simples y arreglos; $ no lo es');
  });

  it('una referencia repetida que no es ciclo se permite', () => {
    const comun = { x: 1 };
    expect(canonico({ a: comun, b: comun })).toBe('{"a":{"x":1},"b":{"x":1}}');
  });
});
