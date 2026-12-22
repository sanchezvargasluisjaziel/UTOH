/* Modo de funcionamiento: demostración (datos en el navegador) o conectado a la API.
   Se decide al cargar la página y no cambia mientras dure. */

// Pregunta a la API si está sirviendo esta página. Tres resultados:
//   'api'          la respuesta es 2xx con JSON { modo: 'api' };
//   'demo'         la página se abrió desde el disco (file:), el servidor contestó un 404 que no es JSON o un
//                  2xx que no es la configuración de la API (GitHub Pages, un servidor de archivos estáticos);
//   'sin-conexion' cualquier otra cosa en http(s): error de red, más de 3 segundos de espera, 5xx, 429, etc.
//                  También un 404 con JSON: lo contesta la API viva (le falta la ruta), no un sitio estático.
//                  El sistema real no debe convertirse en la demostración porque la API tardó o falló.
window.detectarModo = async function(fetchFn = window.fetch) {
    const protocolo = window.location && window.location.protocol;
    if (protocolo === 'file:') return 'demo';
    if (typeof fetchFn !== 'function') return 'demo';
    const control = typeof AbortController === 'function' ? new AbortController() : null;
    let temporizador;
    const limite = new Promise(resolve => {
        temporizador = setTimeout(() => {
            if (control) control.abort();
            resolve('sin-conexion');
        }, 3000);
    });
    const consulta = (async () => {
        let res;
        try {
            res = await fetchFn('/api/v1/config/cliente', { method: 'GET', credentials: 'same-origin', signal: control ? control.signal : undefined });
        } catch (err) {
            return 'sin-conexion';
        }
        if (!res) return 'sin-conexion';
        const tipo = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
        const esJson = tipo.includes('json');
        if (res.status === 404) return esJson ? 'sin-conexion' : 'demo';
        if (!res.ok) return 'sin-conexion';
        if (!esJson) return 'demo';
        try {
            const cuerpo = await res.json();
            return cuerpo && cuerpo.modo === 'api' ? 'api' : 'demo';
        } catch (err) {
            return 'demo';
        }
    })();
    try {
        return await Promise.race([consulta, limite]);
    } finally {
        clearTimeout(temporizador);
    }
};

// Fija el modo y la capa de datos. datosApi puede no existir todavía: el arranque lo avisa (ver app.js).
window.elegirDatos = function(modo) {
    window.UTOH_MODO = modo;
    window.datos = modo === 'api' ? window.datosApi : window.datosDemo;
};

window.esModoApi = function() {
    return window.UTOH_MODO === 'api';
};
