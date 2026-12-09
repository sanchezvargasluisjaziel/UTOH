'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cargarConDom, ROOT } = require('./dom.js');

const ACCIONES = ['js/core/acciones.js'];

// Documento mínimo con los elementos que cada prueba necesita.
function cargar(cuerpo) {
    return cargarConDom(`<!DOCTYPE html><html><body>${cuerpo}</body></html>`, ACCIONES);
}

function evento(window, tipo, opciones = {}) {
    return new window.Event(tipo, { bubbles: true, cancelable: true, ...opciones });
}

test('clic en un botón con data-accion llama a la acción con el botón', () => {
    const { window, document } = cargar('<button id="b" data-accion="x" data-id="7">Ir</button>');
    const llamadas = [];
    window.registrarAccion('x', el => llamadas.push(el));
    document.getElementById('b').click();
    assert.equal(llamadas.length, 1);
    assert.equal(llamadas[0].dataset.id, '7');
});

test('clic en un span dentro del botón también llama a la acción', () => {
    const { window, document } = cargar('<button data-accion="x" data-id="7"><span id="s">Ir</span></button>');
    const llamadas = [];
    window.registrarAccion('x', el => llamadas.push(el.dataset.id));
    document.getElementById('s').click();
    assert.deepEqual(llamadas, ['7']);
});

test('un botón deshabilitado no dispara la acción', () => {
    const { window, document } = cargar('<button id="b" data-accion="x" disabled>Ir</button>');
    let n = 0;
    window.registrarAccion('x', () => { n++; });
    document.getElementById('b').dispatchEvent(evento(window, 'click'));
    assert.equal(n, 0);
});

test('submit de un form con data-al-enviar llama a la acción y cancela el envío', () => {
    const { window, document } = cargar('<form id="f" data-al-enviar="y"><button type="submit">Enviar</button></form>');
    let recibido = null;
    window.registrarAccion('y', (el, e) => { recibido = e; });
    const e = evento(window, 'submit');
    document.getElementById('f').dispatchEvent(e);
    assert.ok(recibido);
    assert.equal(e.defaultPrevented, true);
});

test('change en un select con data-al-cambiar llama a la acción con el valor', () => {
    const { window, document } = cargar('<select id="s" data-al-cambiar="z"><option value="a">A</option><option value="b">B</option></select>');
    const valores = [];
    window.registrarAccion('z', el => valores.push(el.value));
    const s = document.getElementById('s');
    s.value = 'b';
    s.dispatchEvent(evento(window, 'change'));
    assert.deepEqual(valores, ['b']);
});

test('input en un campo con data-al-escribir llama a la acción', () => {
    const { window, document } = cargar('<input id="i" data-al-escribir="w">');
    let n = 0;
    window.registrarAccion('w', () => { n++; });
    document.getElementById('i').dispatchEvent(evento(window, 'input'));
    assert.equal(n, 1);
});

test('una acción no registrada escribe en console.error y no lanza', () => {
    const { window, document } = cargar('<button id="b" data-accion="nada">Ir</button>');
    const original = window.console.error;
    const mensajes = [];
    window.console.error = (...a) => mensajes.push(a[0]);
    try {
        assert.doesNotThrow(() => document.getElementById('b').click());
    } finally {
        window.console.error = original;
    }
    assert.deepEqual(mensajes, ['Acción no registrada: nada']);
});

test('registrar dos veces el mismo nombre lanza', () => {
    const { window } = cargar('');
    window.registrarAccion('x', () => {});
    assert.throws(() => window.registrarAccion('x', () => {}), { message: 'Acción repetida: x' });
});

test('registrarAccionesSimples llama a la función global sin argumentos', () => {
    const { window, document } = cargar('<button id="b" data-accion="hazAlgo">Ir</button>');
    const args = [];
    window.hazAlgo = (...a) => args.push(a);
    window.registrarAccionesSimples(['hazAlgo']);
    document.getElementById('b').click();
    assert.deepEqual(args, [[]]);
});

// Todas las acciones que aparecen en index.html y en las plantillas de js/ existen en el registro.
function archivosJs(dir) {
    const salida = [];
    for (const nombre of fs.readdirSync(dir)) {
        const ruta = path.join(dir, nombre);
        if (fs.statSync(ruta).isDirectory()) salida.push(...archivosJs(ruta));
        else if (nombre.endsWith('.js')) salida.push(ruta);
    }
    return salida;
}

const REGEX_SIMPLES = /registrarAccionesSimples\(\[([^\]]*)\]/g;
const scriptsDe = html => [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)]
    .map(m => m[1]).filter(s => !s.startsWith('vendor/'));

test('index.html con todos sus scripts: cada acción usada tiene una acción registrada', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const scripts = scriptsDe(html);
    const { window } = cargarConDom(html, scripts);
    const registradas = new Set(window.accionesRegistradas());
    window.close(); // app.js programa un intervalo; se cancela para que el proceso termine

    const usadas = new Set();
    const buscar = texto => {
        for (const m of texto.matchAll(/data-(?:accion|al-cambiar|al-enviar|al-escribir)="([A-Za-z_$][\w$]*)"/g)) usadas.add(m[1]);
    };
    buscar(html);
    archivosJs(path.join(ROOT, 'js')).forEach(f => buscar(fs.readFileSync(f, 'utf8')));

    assert.ok(usadas.size > 0);
    const faltan = [...usadas].filter(n => !registradas.has(n));
    assert.deepEqual(faltan, []);
});

test('verificar.html con sus scripts carga sin errores', () => {
    const html = fs.readFileSync(path.join(ROOT, 'verificar.html'), 'utf8');
    const scripts = scriptsDe(html);
    assert.ok(scripts.includes('js/core/acciones.js'));
    const errores = [];
    const original = console.error;
    console.error = (...a) => errores.push(a);
    let window;
    try {
        ({ window } = cargarConDom(html, scripts, { url: 'http://localhost/verificar.html' }));
    } finally {
        console.error = original;
    }
    window.close();
    assert.deepEqual(errores, []);
});

test('cada función de registrarAccionesSimples existe en el window cargado', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const scripts = scriptsDe(html);
    const { window } = cargarConDom(html, scripts);
    const nombres = new Set();
    for (const f of archivosJs(path.join(ROOT, 'js'))) {
        for (const m of fs.readFileSync(f, 'utf8').matchAll(REGEX_SIMPLES)) {
            m[1].split(',').map(s => s.trim().replace(/['"]/g, '')).filter(Boolean).forEach(n => nombres.add(n));
        }
    }
    assert.ok(nombres.size > 0);
    const faltan = [...nombres].filter(n => typeof window[n] !== 'function');
    window.close();
    assert.deepEqual(faltan, []);
});

test('las acciones dinámicas de Herramientas están registradas', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const scripts = scriptsDe(html);
    const { window } = cargarConDom(html, scripts);
    window.can = () => true;
    window.currentUser = () => ({ role: 'ing', username: 'x' });
    window.localStorage.setItem(window.LEGACY_STORAGE_KEY, '{}');
    const salida = window.renderTools();
    const registradas = new Set(window.accionesRegistradas());
    const usadas = [...salida.matchAll(/data-accion="([^"]+)"/g)].map(m => m[1]);
    window.close();
    assert.ok(usadas.length >= 5, 'se esperaban 5 botones en Herramientas');
    assert.deepEqual(usadas.filter(n => !registradas.has(n)), []);
});

test('registrarAccionesSimples avisa si la función no existe al hacer clic', () => {
    const { window, document } = cargar('<button id="b" data-accion="fantasma">Ir</button>');
    window.registrarAccionesSimples(['fantasma']);
    const mensajes = [];
    const original = window.console.error;
    window.console.error = (...a) => mensajes.push(a[0]);
    try { document.getElementById('b').click(); } finally { window.console.error = original; }
    assert.deepEqual(mensajes, ['La función de la acción no existe: fantasma']);
});

test('un clic en un control deshabilitado no dispara acciones de los ancestros', () => {
    const { window, document } = cargar('<div data-accion="afuera"><button id="b" data-accion="x" disabled>Ir</button></div>');
    const llamadas = [];
    window.registrarAccion('x', () => llamadas.push('x'));
    window.registrarAccion('afuera', () => llamadas.push('afuera'));
    document.getElementById('b').dispatchEvent(evento(window, 'click'));
    assert.deepEqual(llamadas, []);
});

test('una acción interna que vuelve a dibujar no corta las de los ancestros', () => {
    const { window, document } = cargar('<div id="d" data-accion="afuera"><button id="b" data-accion="x">Ir</button></div>');
    const llamadas = [];
    window.registrarAccion('x', () => { llamadas.push('x'); document.getElementById('d').innerHTML = ''; });
    window.registrarAccion('afuera', () => llamadas.push('afuera'));
    document.getElementById('b').click();
    assert.deepEqual(llamadas, ['x', 'afuera']);
});
