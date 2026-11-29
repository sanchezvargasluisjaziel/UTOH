'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, DEFAULT_FILES } = require('./harness');

const FILES = [...DEFAULT_FILES, 'js/views/quotas.js'];
const byName = (ctx, name) => ctx.appState.users.find(u => u.username === name);
const options = html => [...html.matchAll(/<select id="quota_module"[\s\S]*?<\/select>/g)].map(m => [...m[0].matchAll(/<option value="(\d)"/g)].map(x => x[1]))[0];

test('renderQuotas scopes quotas and assignments by admin module', () => {
    const ctx = loadApp(FILES, { now: Date.parse('2026-06-01T12:00:00Z') });
    ctx.setSession(byName(ctx, 'jefe').id);
    const jefe = ctx.renderQuotas();
    assert.match(jefe, /Cuotas Activas/);
    assert.match(jefe, /Isobutano/);
    assert.match(jefe, /Split System/);
    assert.deepEqual(options(jefe), ['1', '2', '3']);

    ctx.setSession(byName(ctx, 'admin.cuota').id);
    const a1 = ctx.renderQuotas();
    assert.match(a1, /Cuotas Activas/);
    assert.doesNotMatch(a1, /Isobutano/);
    assert.doesNotMatch(a1, /Split System/);
    assert.deepEqual(options(a1), ['1']);

    ctx.setSession(byName(ctx, 'admin.sincuota').id);
    const a2 = ctx.renderQuotas();
    assert.doesNotMatch(a2, /Cuotas Activas/);
    assert.match(a2, /Isobutano/);
    assert.doesNotMatch(a2, /Split System/);
    assert.deepEqual(options(a2), ['2']);

    ctx.setSession(byName(ctx, 'admin.equipos').id);
    const a3 = ctx.renderQuotas();
    assert.doesNotMatch(a3, /Isobutano/);
    assert.match(a3, /Split System/);
    assert.deepEqual(options(a3), ['3']);
});
