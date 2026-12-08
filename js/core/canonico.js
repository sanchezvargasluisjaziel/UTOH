/* Forma canónica de un valor para firmarlo o comprobar una firma: JSON sin espacios con las llaves
   ordenadas en todos los niveles (orden de unidades UTF-16, el de Array.sort).
   Es la misma regla de backend/src/cripto/canonico.ts, incluidos los rechazos: undefined, funciones,
   símbolos, bigint, NaN, infinitos, objetos que no son simples (Date, Map…) y referencias circulares.
   Cualquier cambio aquí debe hacerse también allá: la verificación compara byte por byte. */

window.canonico = function(valor) {
    function serializar(v, enCurso, ruta) {
        if (v === null) return 'null';
        switch (typeof v) {
            case 'boolean':
            case 'string':
                return JSON.stringify(v);
            case 'number':
                if (!Number.isFinite(v)) throw new TypeError('Número no finito en ' + ruta);
                return JSON.stringify(v);
            case 'object':
                break;
            default:
                throw new TypeError('Valor de tipo ' + typeof v + ' no se puede firmar en ' + ruta);
        }
        if (enCurso.has(v)) throw new TypeError('Referencia circular en ' + ruta);
        enCurso.add(v);
        try {
            if (Array.isArray(v)) {
                return '[' + Array.from(v, (x, i) => serializar(x, enCurso, ruta + '[' + i + ']')).join(',') + ']';
            }
            // Sin instanceof ni identidad de Object.prototype: el valor puede venir de otro contexto de ejecución.
            const prototipo = Object.getPrototypeOf(v);
            const simple = Object.prototype.toString.call(v) === '[object Object]' &&
                (prototipo === null || Object.getPrototypeOf(prototipo) === null);
            if (!simple) throw new TypeError('Solo se firman objetos simples y arreglos; ' + ruta + ' no lo es');
            if (Object.getOwnPropertySymbols(v).length > 0) throw new TypeError('Las llaves de tipo símbolo no se pueden firmar en ' + ruta);
            const partes = Object.entries(v)
                .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
                .map(([llave, x]) => JSON.stringify(llave) + ':' + serializar(x, enCurso, ruta + '.' + llave));
            return '{' + partes.join(',') + '}';
        } finally {
            enCurso.delete(v);
        }
    }
    return serializar(valor, new Set(), '$');
};
