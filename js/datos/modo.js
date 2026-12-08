/* Modo de funcionamiento: demostración (datos en el navegador) o conectado a la API.
   Se decide al cargar la página y no cambia mientras dure. */

// Pregunta a la API si está sirviendo esta página. Solo es 'api' si la respuesta es JSON { modo: 'api' };
// una página sin API (GitHub Pages, file://), un error de red o más de 3 segundos de espera dan 'demo'.
window.detectarModo = async function(fetchFn = window.fetch) {
    if (typeof fetchFn !== 'function') return 'demo';
    const control = typeof AbortController === 'function' ? new AbortController() : null;
    let temporizador;
    const limite = new Promise(resolve => {
        temporizador = setTimeout(() => {
            if (control) control.abort();
            resolve('demo');
        }, 3000);
    });
    const consulta = (async () => {
        try {
            const res = await fetchFn('/api/v1/config/cliente', { method: 'GET', credentials: 'same-origin', signal: control ? control.signal : undefined });
            if (!res || !res.ok) return 'demo';
            const tipo = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
            if (!tipo.includes('application/json')) return 'demo';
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
