'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const HTMLS = ['index.html', 'verificar.html'];

// Solo <script src> y <link href> (no <a>); se excluyen data: y #.
function referencias(html) {
    const refs = [];
    for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]*)"/g)) refs.push(m[1]);
    for (const m of html.matchAll(/<link\b[^>]*\bhref="([^"]*)"/g)) refs.push(m[1]);
    return refs.filter((r) => r && !r.startsWith('data:') && !r.startsWith('#'));
}

test('index.html y verificar.html no cargan nada de otro origen', () => {
    for (const h of HTMLS) {
        const html = fs.readFileSync(path.join(ROOT, h), 'utf8');
        for (const r of referencias(html)) {
            assert.ok(!/^(https?:|\/\/)/.test(r), `${h} carga ${r}`);
        }
    }
});

test('todo archivo local referenciado existe', () => {
    for (const h of HTMLS) {
        const html = fs.readFileSync(path.join(ROOT, h), 'utf8');
        for (const r of referencias(html)) {
            const limpio = r.split('?')[0];
            assert.ok(fs.existsSync(path.join(ROOT, limpio)), `${h}: no existe ${limpio}`);
        }
    }
});

test('cada carpeta de vendor trae su LICENSE', () => {
    const vendor = path.join(ROOT, 'vendor');
    const carpetas = fs.readdirSync(vendor, { withFileTypes: true }).filter((d) => d.isDirectory());
    assert.ok(carpetas.length >= 4);
    for (const d of carpetas) {
        assert.ok(fs.existsSync(path.join(vendor, d.name, 'LICENSE')), `falta LICENSE en vendor/${d.name}`);
    }
});

test('css/app.css trae Inter local', () => {
    const css = fs.readFileSync(path.join(ROOT, 'css', 'app.css'), 'utf8');
    assert.ok(css.includes('@font-face'));
    assert.ok(/font-family:\s*["']?Inter["']?/.test(css));
    assert.ok(css.includes('url(../vendor/fuentes/'));
});

test('ninguna clase usada falta en css/app.css', async () => {
    const { clasesFaltantes } = await import('../scripts/revisar-clases.mjs');
    assert.deepEqual(clasesFaltantes(), []);
});
