/**
 * Forma canónica de un valor para firmarlo: JSON sin espacios con las llaves
 * ordenadas en todos los niveles (orden de unidades UTF-16, el de Array.sort).
 *
 * La usa la firma de las resoluciones (Task 7). No es la misma forma que la cadena
 * de hashes de la base: esa usa jsonb::text, que tiene su propio orden de llaves
 * (por longitud y luego por bytes) y su propio espaciado. Las dos son deterministas,
 * pero no se deben mezclar: lo que se firma se serializa siempre con esta función.
 *
 * Es estricta a propósito: rechaza lo que JSON.stringify omitiría o cambiaría
 * en silencio (undefined, funciones, símbolos, bigint, NaN, infinitos) y los
 * objetos que no son simples (Date, Map, Buffer…), para que quien firma los
 * convierta de forma explícita y la firma no dependa de una conversión implícita.
 */
export function canonico(valor: unknown): string {
  return serializar(valor, new Set<object>(), '$');
}

function serializar(valor: unknown, enCurso: Set<object>, ruta: string): string {
  if (valor === null) return 'null';
  switch (typeof valor) {
    case 'boolean':
    case 'string':
      return JSON.stringify(valor);
    case 'number':
      if (!Number.isFinite(valor)) throw new TypeError(`Número no finito en ${ruta}`);
      return JSON.stringify(valor);
    case 'object':
      break;
    default:
      throw new TypeError(`Valor de tipo ${typeof valor} no se puede firmar en ${ruta}`);
  }

  const objeto = valor;
  if (enCurso.has(objeto)) throw new TypeError(`Referencia circular en ${ruta}`);
  enCurso.add(objeto);
  try {
    if (Array.isArray(objeto)) {
      // Array.from recorre también los huecos (como undefined), que se rechazan.
      return `[${Array.from(objeto, (v: unknown, i) => serializar(v, enCurso, `${ruta}[${i}]`)).join(',')}]`;
    }
    const prototipo = Object.getPrototypeOf(objeto) as unknown;
    if (prototipo !== Object.prototype && prototipo !== null) {
      throw new TypeError(`Solo se firman objetos simples y arreglos; ${ruta} no lo es`);
    }
    if (Object.getOwnPropertySymbols(objeto).length > 0) {
      throw new TypeError(`Las llaves de tipo símbolo no se pueden firmar en ${ruta}`);
    }
    const partes = Object.entries(objeto as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([llave, v]) => `${JSON.stringify(llave)}:${serializar(v, enCurso, `${ruta}.${llave}`)}`);
    return `{${partes.join(',')}}`;
  } finally {
    enCurso.delete(objeto);
  }
}
