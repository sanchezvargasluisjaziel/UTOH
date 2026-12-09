/* Verificación de una resolución firmada, en el navegador, con WebCrypto (ECDSA P-256 con SHA-256).
   La API entrega la firma en DER; WebCrypto la espera como r || s de 32 bytes cada uno (P1363).
   Lo firmado es el UTF-8 de canonico(firmado). Los datos vivos del comprobante (cantidades, empresa, estado)
   NO están cubiertos por la firma: aquí solo se comprueba que no contradigan folio y decisión firmados. */

(function() {
    function hexDe(bytes) {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        return s;
    }

    function bytesDeBase64(texto) {
        const bin = atob(texto);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    async function sha256(bytes) {
        return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    }

    // Lee una longitud DER (forma corta o 0x81 largo mínimo). Devuelve { largo, siguiente }.
    function leerLongitud(der, pos) {
        if (pos >= der.length) throw new Error('DER incompleto');
        const b = der[pos];
        if (b < 0x80) return { largo: b, siguiente: pos + 1 };
        if (b === 0x81) {
            if (pos + 1 >= der.length) throw new Error('DER incompleto');
            const largo = der[pos + 1];
            if (largo < 0x80) throw new Error('Longitud DER no mínima');
            return { largo, siguiente: pos + 2 };
        }
        throw new Error('Longitud DER no válida');
    }

    // Lee un INTEGER positivo y lo devuelve en 32 bytes, con relleno a la izquierda.
    function leerEntero(der, pos) {
        if (der[pos] !== 0x02) throw new Error('Se esperaba un INTEGER');
        const { largo, siguiente } = leerLongitud(der, pos + 1);
        if (largo < 1 || siguiente + largo > der.length) throw new Error('INTEGER incompleto');
        let cuerpo = der.slice(siguiente, siguiente + largo);
        if (cuerpo[0] & 0x80) throw new Error('INTEGER negativo');
        if (cuerpo.length > 1 && cuerpo[0] === 0 && !(cuerpo[1] & 0x80)) throw new Error('INTEGER no mínimo');
        if (cuerpo[0] === 0) cuerpo = cuerpo.slice(1);
        if (cuerpo.length === 0 || cuerpo.every(x => x === 0)) throw new Error('INTEGER en cero');
        if (cuerpo.length > 32) throw new Error('INTEGER fuera de rango');
        const salida = new Uint8Array(32);
        salida.set(cuerpo, 32 - cuerpo.length);
        return { valor: salida, siguiente: siguiente + largo };
    }

    // DER (SEQUENCE { INTEGER r, INTEGER s }) -> 64 bytes r || s. Lanza si el DER está mal formado.
    window.derAP1363 = function(der) {
        if (!der || typeof der.length !== 'number' || der.length < 8) throw new Error('DER incompleto');
        if (der[0] !== 0x30) throw new Error('Se esperaba una SEQUENCE');
        const { largo, siguiente } = leerLongitud(der, 1);
        if (siguiente + largo !== der.length) throw new Error('Longitud de SEQUENCE incorrecta');
        const r = leerEntero(der, siguiente);
        const s = leerEntero(der, r.siguiente);
        if (s.siguiente !== der.length) throw new Error('Bytes sobrantes después de s');
        const salida = new Uint8Array(64);
        salida.set(r.valor, 0);
        salida.set(s.valor, 32);
        return salida;
    };

    function derDePem(pem) {
        const cuerpo = String(pem).replace(/-----BEGIN [^-]+-----/, '').replace(/-----END [^-]+-----/, '').replace(/\s+/g, '');
        return bytesDeBase64(cuerpo);
    }

    // Igual que idDeLlave del backend: SHA-256 hex del DER SPKI, primeros 16 caracteres.
    window.idDeLlave = async function(pem) {
        return hexDe(await sha256(derDePem(pem))).slice(0, 16);
    };

    // codigo_corto de la API: FD- y los primeros 8 bytes del hash en cuatro grupos de cuatro hex mayúsculas.
    async function codigoDeFirmado(firmado) {
        const hash = await sha256(new TextEncoder().encode(window.canonico(firmado)));
        const hex = hexDe(hash.slice(0, 8)).toUpperCase();
        return 'FD-' + hex.slice(0, 4) + '-' + hex.slice(4, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16);
    }
    window.codigoDeFirmado = codigoDeFirmado;

    // Lo vivo del comprobante no puede contradecir lo firmado (folio de la solicitud y decisión).
    window.comprobanteCoherente = function(respuesta) {
        const f = respuesta.firmado;
        const c = respuesta.comprobante;
        if (!f || !c) return true;
        return c.folioSolicitud === f.folio && c.decision === f.decision;
    };

    // La llave vigente no es la que firmó (rotación): no se puede decir ni válida ni inválida.
    window.requiereOtraLlave = function(respuesta, llave) {
        const f = respuesta && respuesta.firmado;
        if (!f || respuesta.importada || Number(respuesta.contrato) !== 2) return false;
        return typeof f.id_llave === 'string' && f.id_llave === respuesta.idLlave && f.id_llave !== llave.idLlave;
    };

    window.verificarComprobante = async function(respuesta, llave) {
        if (respuesta.importada) return 'historico';
        if (!respuesta.firmado || typeof respuesta.firma !== 'string') return 'no_valida';
        const firmado = respuesta.firmado;
        if (!window.comprobanteCoherente(respuesta)) return 'no_valida';
        let datos;
        try {
            datos = new TextEncoder().encode(window.canonico(firmado));
            if (await codigoDeFirmado(firmado) !== respuesta.codigoCorto) return 'no_valida';
        } catch (err) {
            return 'no_valida';
        }
        if (Number(respuesta.contrato) === 2) {
            if (firmado.v !== 2) return 'no_valida';
            if (firmado.id_llave !== llave.idLlave || firmado.id_llave !== respuesta.idLlave) return 'no_valida';
            if (await window.idDeLlave(llave.pem) !== llave.idLlave) return 'no_valida';
        } else if (Number(respuesta.contrato) === 1) {
            if (firmado.v !== undefined) return 'no_valida';
        } else {
            return 'no_valida';
        }
        let firma;
        try {
            firma = window.derAP1363(bytesDeBase64(respuesta.firma));
        } catch (err) {
            return 'no_valida';
        }
        const clave = await crypto.subtle.importKey('spki', derDePem(llave.pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, clave, firma, datos);
        return ok ? 'valida' : 'no_valida';
    };
})();
