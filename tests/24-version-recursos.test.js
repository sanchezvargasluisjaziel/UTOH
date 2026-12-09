'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const VERSION = '20261208';

// Solo <script src> y <link href> (no <a>); se excluyen data:, # y URLs de otro origen.
function referencias(html) {
    const refs = [];
    for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]*)"/g)) refs.push(m[1]);
    for (const m of html.matchAll(/<link\b[^>]*\bhref="([^"]*)"/g)) refs.push(m[1]);
    return refs.filter((r) => r && !r.startsWith('data:') && !r.startsWith('#') && !/^(https?:|\/\/)/.test(r));
}

test('todo script y hoja de estilo local de index.html y verificar.html lleva ?v=' + VERSION, () => {
    for (const h of ['index.html', 'verificar.html']) {
        const html = fs.readFileSync(path.join(ROOT, h), 'utf8');
        const refs = referencias(html);
        assert.ok(refs.length > 0, `${h} no referencia nada`);
        for (const r of refs) {
            assert.ok(r.endsWith('?v=' + VERSION), `${h}: ${r} no termina en ?v=${VERSION}`);
        }
    }
});
