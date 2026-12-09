/* Arnés con DOM real (jsdom) para las pruebas que necesitan eventos y plantillas.
   cargarConDom(html, archivos, opciones?) -> { window, document }
   Los scripts de `archivos` son clásicos: se evalúan dentro del window de jsdom (runScripts: 'outside-only'),
   sin cargar nada de la red. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');

/**
 * opciones: { url, swalResult, noSwal }
 */
function cargarConDom(html, archivos = [], opciones = {}) {
    const dom = new JSDOM(html, {
        url: opciones.url || 'http://localhost/index.html',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    const { window } = dom;
    if (!window.crypto || !window.crypto.subtle) {
        Object.defineProperty(window, 'crypto', { value: nodeCrypto.webcrypto, configurable: true });
    }
    if (!window.TextEncoder) window.TextEncoder = TextEncoder;
    if (!window.TextDecoder) window.TextDecoder = TextDecoder;
    window.__swalCalls = [];
    if (!opciones.noSwal) {
        const resultado = opciones.swalResult !== undefined ? opciones.swalResult : { isConfirmed: true, value: '' };
        const fire = (...args) => { window.__swalCalls.push({ method: 'fire', args }); return Promise.resolve(resultado); };
        window.Swal = { fire, mixin: () => ({ fire }), stopTimer() {}, resumeTimer() {}, showValidationMessage() {}, isLoading: () => false };
    }
    for (const f of archivos) {
        const completo = path.isAbsolute(f) ? f : path.join(ROOT, f);
        window.eval(fs.readFileSync(completo, 'utf8') + '\n//# sourceURL=' + completo.replace(/\\/g, '/'));
    }
    return { window, document: window.document };
}

module.exports = { cargarConDom, ROOT };
