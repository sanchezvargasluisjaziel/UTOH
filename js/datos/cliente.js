/* Cliente de la API (modo conectado): una sola puerta para las peticiones.
   Sesión por cookie (credentials 'same-origin'); no guarda nada en localStorage ni sessionStorage. */
(function() {
    const PREFIJO = '/api/v1';
    const MENSAJE_RED = 'No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.';
    const MENSAJE_SESION_TERMINADA = 'Tu sesión terminó. Vuelve a entrar.';
    const MENSAJE_EN_CURSO = 'La solicitud ya se está resolviendo.';
    const MENSAJE_CONFIRMACION_CANCELADA = 'Se canceló la confirmación.';
    const MENSAJE_GENERICO = 'Ocurrió un error. Intenta de nuevo.';
    // La API marca el 403 de confirmar la firma con codigo 'confirmar_firma'; el texto queda como respaldo.
    const CODIGO_CONFIRMAR_FIRMA = 'confirmar_firma';
    const MENSAJE_CONFIRMAR_FIRMA = 'Confirma la firma con tu código del segundo factor.';

    // Varias peticiones en paralelo pueden dar 401 a la vez: la sesión se termina una sola vez
    // hasta que una petición vuelva a pasar (por ejemplo, un nuevo acceso).
    let sesionTerminada = false;
    function terminarSesion() {
        if (sesionTerminada) return;
        sesionTerminada = true;
        if (typeof window.alTerminarSesion === 'function') window.alTerminarSesion();
    }

    function direccion(ruta, consulta) {
        let url = PREFIJO + ruta;
        const pares = Object.keys(consulta || {})
            .filter(k => consulta[k] !== undefined && consulta[k] !== null)
            .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(consulta[k])));
        if (pares.length) url += '?' + pares.join('&');
        return url;
    }

    // tipoArchivo: el cuerpo es un archivo y se envía tal cual con ese Content-Type (no como JSON).
    function opcionesDe(metodo, cuerpo, tipoArchivo) {
        const init = { method: metodo, credentials: 'same-origin' };
        if (tipoArchivo) {
            init.headers = { 'Content-Type': tipoArchivo };
            init.body = cuerpo;
            return init;
        }
        if (cuerpo !== undefined) {
            init.headers = { 'Content-Type': 'application/json' };
            init.body = JSON.stringify(cuerpo);
        }
        return init;
    }

    // Una sola petición, sin reglas de sesión ni de confirmación.
    async function enviar(metodo, ruta, cuerpo, opciones) {
        let res;
        try {
            res = await window.fetch(direccion(ruta, opciones && opciones.consulta), opcionesDe(metodo, cuerpo, opciones && opciones.tipoArchivo));
        } catch (err) {
            return { ok: false, estado: 0, error: MENSAJE_RED };
        }
        const tipo = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
        let datos = null;
        let esJson = false;
        if (tipo.includes('application/json')) {
            try { datos = await res.json(); esJson = true; } catch (err) { esJson = false; }
        } else if (res.status === 204) {
            esJson = true;
        }
        if (!esJson) return { ok: false, estado: res.status, error: MENSAJE_GENERICO };
        if (res.ok) { sesionTerminada = false; return { ok: true, estado: res.status, datos }; }
        let error = datos && typeof datos.error === 'string' && datos.error ? datos.error : MENSAJE_GENERICO;
        if (res.status >= 500 && datos && datos.idPeticion) error = `${error} (referencia ${datos.idPeticion})`;
        const codigo = datos && typeof datos.codigo === 'string' ? datos.codigo : undefined;
        return codigo ? { ok: false, estado: res.status, error, codigo } : { ok: false, estado: res.status, error };
    }

    const pideConfirmarFirma = r => !r.ok && r.estado === 403 && (r.codigo === CODIGO_CONFIRMAR_FIRMA || r.error === MENSAJE_CONFIRMAR_FIRMA);

    async function pedir(metodo, ruta, cuerpo, opciones) {
        const o = opciones || {};
        let r = await enviar(metodo, ruta, cuerpo, o);
        if (!r.ok && r.estado === 401 && !o.sinSesion) {
            terminarSesion();
            return { ok: false, estado: 401, error: MENSAJE_SESION_TERMINADA };
        }
        if (pideConfirmarFirma(r)) {
            const codigo = typeof window.pedirCodigoConfirmacion === 'function' ? await window.pedirCodigoConfirmacion() : null;
            if (codigo === null || codigo === undefined) return { ok: false, estado: 403, error: MENSAJE_CONFIRMACION_CANCELADA };
            // El diálogo real ya confirmó con el servidor (devuelve { confirmado: true }); un código suelto se confirma aquí.
            const yaConfirmado = typeof codigo === 'object' && codigo.confirmado === true;
            const conf = yaConfirmado ? { ok: true } : await enviar('POST', '/auth/confirmar', { codigoTotp: codigo });
            if (!conf.ok) {
                if (conf.estado === 401) terminarSesion();
                return conf.estado === 401 ? { ok: false, estado: 401, error: MENSAJE_SESION_TERMINADA } : conf;
            }
            // Se repite una sola vez; lo que responda (aunque sea otro 403) es el resultado.
            r = await enviar(metodo, ruta, cuerpo, o);
            if (!r.ok && r.estado === 401 && !o.sinSesion) {
                terminarSesion();
                return { ok: false, estado: 401, error: MENSAJE_SESION_TERMINADA };
            }
        }
        return r;
    }

    // Descarga binaria (respaldo .xlsx). El nombre sale de content-disposition.
    async function pedirArchivo(ruta) {
        let res;
        try {
            res = await window.fetch(direccion(ruta), opcionesDe('GET'));
        } catch (err) {
            return { ok: false, error: MENSAJE_RED };
        }
        if (res.status === 401) {
            terminarSesion();
            return { ok: false, error: MENSAJE_SESION_TERMINADA };
        }
        if (!res.ok) {
            let error = MENSAJE_GENERICO;
            try {
                const d = await res.json();
                if (d && typeof d.error === 'string' && d.error) error = d.error;
                if (res.status >= 500 && d && d.idPeticion) error = `${error} (referencia ${d.idPeticion})`;
            } catch (err) { /* se queda el mensaje genérico */ }
            return { ok: false, error };
        }
        sesionTerminada = false;
        const blob = await res.blob();
        const disp = String((res.headers && res.headers.get('content-disposition')) || '');
        const m = /filename\*=UTF-8''([^;]+)/i.exec(disp) || /filename="?([^";]+)"?/i.exec(disp);
        let nombre = 'archivo';
        if (m) { try { nombre = decodeURIComponent(m[1]); } catch (err) { nombre = m[1]; } }
        return { ok: true, blob, nombre };
    }

    // Sube un archivo como cuerpo binario. Usa pedir(): mismas reglas de sesión, red y mensajes que el resto.
    const subirArchivo = (ruta, archivo, tipoArchivo, consulta) => pedir('POST', ruta, archivo, { consulta, tipoArchivo });

    // Pide todas las páginas con limite/desplazamiento hasta recibir menos de `limite` filas.
    async function pedirTodo(ruta, limite, consulta) {
        const filas = [];
        let desplazamiento = 0;
        for (;;) {
            const r = await pedir('GET', ruta, undefined, { consulta: Object.assign({}, consulta, { limite, desplazamiento }) });
            if (!r.ok) return r;
            const pagina = Array.isArray(r.datos) ? r.datos : [];
            filas.push(...pagina);
            if (pagina.length < limite) return { ok: true, estado: r.estado, datos: filas };
            desplazamiento += limite;
        }
    }

    // Una sola operación a la vez por clave (doble clic al firmar).
    const enVuelo = new Set();
    async function unaVez(clave, fn) {
        if (enVuelo.has(clave)) return { ok: false, error: MENSAJE_EN_CURSO };
        enVuelo.add(clave);
        try {
            return await fn();
        } finally {
            enVuelo.delete(clave);
        }
    }

    window.clienteApi = {
        pedir, pedirArchivo, subirArchivo, pedirTodo, unaVez,
        MENSAJE_RED, MENSAJE_SESION_TERMINADA, MENSAJE_EN_CURSO, MENSAJE_CONFIRMACION_CANCELADA
    };
})();
