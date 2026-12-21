/* fetch falso para las pruebas del frontend.
   crearFetchFalso(rutas) -> fetch, con fetch.llamadas = [{ metodo, url, cuerpo, consulta, encabezados }].
   La llave de cada ruta es 'MÉTODO /ruta' (sin cadena de consulta). El valor puede ser:
     - una Respuesta,
     - un arreglo de Respuestas (se consume en orden; la última se repite al agotarse),
     - una función (peticion) => Respuesta.
   Respuesta = { estado, cuerpo?, encabezados? } o { red: true } para rechazar como error de red.
   Un cuerpo de texto se entrega como text/html; cualquier otro valor, como JSON.
   Lo que no coincide responde 404 { error: 'No encontrado.' }. */
'use strict';

function crearFetchFalso(rutas = {}) {
    const colas = new Map();

    function elegir(llave) {
        const valor = rutas[llave];
        if (Array.isArray(valor)) {
            if (!colas.has(llave)) colas.set(llave, valor.slice());
            const cola = colas.get(llave);
            return cola.length > 1 ? cola.shift() : cola[0];
        }
        return valor;
    }

    function fetchFalso(entrada, init = {}) {
        const texto = typeof entrada === 'string' ? entrada : String(entrada && entrada.url);
        const url = new URL(texto, 'http://localhost');
        const metodo = String(init.method || 'GET').toUpperCase();
        let cuerpo = init.body;
        if (typeof cuerpo === 'string') {
            try { cuerpo = JSON.parse(cuerpo); } catch (err) { /* se conserva el texto */ }
        }
        const peticion = { metodo, url: url.pathname, cuerpo, consulta: Object.fromEntries(url.searchParams), encabezados: { ...(init.headers || {}) } };
        fetchFalso.llamadas.push(peticion);

        let respuesta = elegir(`${metodo} ${url.pathname}`);
        if (typeof respuesta === 'function') respuesta = respuesta(peticion);
        if (!respuesta) respuesta = { estado: 404, cuerpo: { error: 'No encontrado.' } };
        if (respuesta.red) return Promise.reject(new TypeError('Failed to fetch'));

        const encabezados = { ...(respuesta.encabezados || {}) };
        let datos = null;
        if (respuesta.cuerpo !== undefined) {
            if (typeof respuesta.cuerpo === 'string') {
                datos = respuesta.cuerpo;
                if (!Object.keys(encabezados).some(k => k.toLowerCase() === 'content-type')) encabezados['content-type'] = 'text/html; charset=utf-8';
            } else {
                datos = JSON.stringify(respuesta.cuerpo);
                if (!Object.keys(encabezados).some(k => k.toLowerCase() === 'content-type')) encabezados['content-type'] = 'application/json; charset=utf-8';
            }
        }
        const sinCuerpo = [204, 205, 304].includes(respuesta.estado);
        return Promise.resolve(new Response(sinCuerpo ? null : datos, { status: respuesta.estado, headers: encabezados }));
    }
    fetchFalso.llamadas = [];
    return fetchFalso;
}

module.exports = { crearFetchFalso };
