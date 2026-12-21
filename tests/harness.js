/* Arnés de pruebas: carga los scripts clásicos de la app en un contexto vm
   donde window === globalThis, sin navegador ni build. */
'use strict';
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

// Scripts de index.html que no tocan el DOM al cargar. Cada tarea agrega los suyos.
const DEFAULT_FILES = [
    'js/data/substances-catalog.js',
    'js/data/pcg-honduras.js',
    'js/data/demo-data.js',
    'js/core/acciones.js',
    'js/core/storage.js',
    'js/core/migrate.js',
    'js/core/state.js',
    'js/core/helpers.js',
    'js/core/auth.js',
    'js/core/permissions.js',
    'js/core/signature.js',
    'js/core/tco2.js',
    'js/core/receipt-link.js',
    'js/core/validators.js',
    'js/core/formulario-importacion.js',
    'js/core/ui.js',
    'js/datos/modo.js',
    'js/datos/demo.js',
    'js/datos/cliente.js',
    'js/datos/traduccion.js',
    'js/datos/api.js',
    'js/services/db.js',
    'js/services/requests.js',
    'js/services/export-xlsx.js',
    'js/views/documentos.js',
    'js/views/requests.js',
    'js/views/history.js',
    'js/views/tools.js',
    'js/modals/import-db.js'
];

function memoryStorage(initial) {
    const map = new Map(Object.entries(initial || {}));
    return {
        getItem: k => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(String(k), String(v)); },
        removeItem: k => { map.delete(k); },
        clear: () => map.clear(),
        key: i => Array.from(map.keys())[i] ?? null,
        get length() { return map.size; }
    };
}

function makeSwal(context, opts) {
    const defaultResult = () => (opts.swalResult !== undefined ? opts.swalResult : { isConfirmed: true, value: '' });
    const record = (method, args) => context.__swalCalls.push({ method, args });
    const fire = function (...args) {
        record('fire', args);
        return Promise.resolve(defaultResult());
    };
    return {
        fire,
        mixin(mixOpts) {
            record('mixin', [mixOpts]);
            return { fire, mixinOpts: mixOpts };
        },
        stopTimer() { record('stopTimer', []); },
        resumeTimer() { record('resumeTimer', []); },
        showValidationMessage(...a) { record('showValidationMessage', a); },
        isLoading() { return false; }
    };
}

/**
 * loadApp(files = DEFAULT_FILES, opts) -> context
 * opts: { localStorage, sessionStorage, swalResult, now, noSwal, modo = 'demo', fetch }
 * Al terminar de cargar elige la capa de datos (elegirDatos(modo)) y, en demo, la inicia con datosDemo.iniciar()
 * (así las pruebas ven el estado hidratado como antes). En modo 'api' no se inicia nada.
 */
function loadApp(files = DEFAULT_FILES, opts = {}) {
    const context = {};
    context.window = context;
    context.globalThis = context;
    context.self = context;
    context.localStorage = memoryStorage(opts.localStorage);
    context.sessionStorage = memoryStorage(opts.sessionStorage);
    context.document = {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {} })
    };
    context.addEventListener = () => {};
    context.crypto = nodeCrypto.webcrypto;
    context.TextEncoder = TextEncoder;
    context.TextDecoder = TextDecoder;
    context.btoa = btoa;
    context.atob = atob;
    context.console = console;
    context.setTimeout = setTimeout;
    context.clearTimeout = clearTimeout;
    context.AbortController = AbortController;
    context.URL = URL;
    context.URLSearchParams = URLSearchParams;
    context.Blob = Blob;
    if (opts.fetch) context.fetch = opts.fetch;
    context.setInterval = setInterval;
    context.clearInterval = clearInterval;
    context.__swalCalls = [];
    if (!opts.noSwal) context.Swal = makeSwal(context, opts);

    vm.createContext(context);
    if (opts.now !== undefined) {
        vm.runInContext(`(() => { const fixed = ${Number(opts.now)}; const RealDate = Date;
            class FixedDate extends RealDate {
                constructor(...a) { if (a.length === 0) super(fixed); else super(...a); }
                static now() { return fixed; }
            }
            globalThis.Date = FixedDate; })()`, context);
    }
    for (const f of files) {
        const full = path.isAbsolute(f) ? f : path.join(ROOT, f);
        vm.runInContext(fs.readFileSync(full, 'utf8'), context, { filename: full });
    }
    const modo = opts.modo || 'demo';
    context.elegirDatos(modo);
    // iniciar() es síncrona en lo que importa: hidrata el estado antes de devolver el contexto
    if (modo === 'demo' && context.datosDemo) context.datosDemo.iniciar();
    return context;
}

module.exports = { loadApp, DEFAULT_FILES, ROOT };
