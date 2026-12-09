'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function archivosJs(dir) {
    const salida = [];
    for (const nombre of fs.readdirSync(dir)) {
        const ruta = path.join(dir, nombre);
        if (fs.statSync(ruta).isDirectory()) salida.push(...archivosJs(ruta));
        else if (nombre.endsWith('.js')) salida.push(ruta);
    }
    return salida;
}

const HTMLS = ['index.html', 'verificar.html'].map(f => path.join(ROOT, f));
const TODOS = [...HTMLS, ...archivosJs(path.join(ROOT, 'js'))];

function coincidencias(archivos, regex) {
    const halladas = [];
    for (const f of archivos) {
        const lineas = fs.readFileSync(f, 'utf8').split(/\r?\n/);
        lineas.forEach((l, i) => { if (regex.test(l)) halladas.push(`${path.relative(ROOT, f)}:${i + 1}`); });
    }
    return halladas;
}

test('no hay manejadores on*= en línea en el HTML ni en las plantillas', () => {
    assert.deepEqual(coincidencias(TODOS, /\son[a-z]+\s*=\s*["'`\\]/i), []);
});

const REGEX_SIN_COMILLAS = /<[a-z][^>]*\son[a-z]+\s*=\s*[^\s"'`>]/i;

test('no hay manejadores on*= sin comillas dentro de una etiqueta', () => {
    assert.deepEqual(coincidencias(TODOS, REGEX_SIN_COMILLAS), []);
});

test('no hay atributos style= en línea en el HTML ni en las plantillas', () => {
    assert.deepEqual(coincidencias(TODOS, /\sstyle\s*=\s*["'`\\]/i), []);
});

test('no hay URL javascript: en el HTML ni en las plantillas', () => {
    assert.deepEqual(coincidencias(TODOS, /javascript:/i), []);
});

test('los HTML no tienen <script> ni <style> en línea', () => {
    for (const f of HTMLS) {
        const html = fs.readFileSync(f, 'utf8');
        const sinSrc = [...html.matchAll(/<script\b([^>]*)>/gi)].filter(m => !/\bsrc\s*=/.test(m[1]));
        assert.equal(sinSrc.length, 0, `${path.basename(f)} tiene <script> sin src`);
        assert.ok(!/<style\b/i.test(html), `${path.basename(f)} tiene <style> en línea`);
    }
});
