'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');

const FILES = [...DEFAULT_FILES, 'js/views/login.js', 'js/core/app.js'];
const byName = (ctx, name) => ctx.appState.users.find(u => u.username === name);

test('currentUserLabel and landing tab per role', async () => {
    const ctx = loadApp(FILES);
    assert.strictEqual(ctx.currentUserLabel(), 'Sistema');
    assert.strictEqual(ctx.landingTab(byName(ctx, 'jefe')), 'requests');
    assert.strictEqual(ctx.landingTab(byName(ctx, 'admin.cuota')), 'requests');
    assert.strictEqual(ctx.landingTab(byName(ctx, 'ing.sistemas')), 'quotas');
    assert.strictEqual(ctx.landingTab(byName(ctx, 'friomax.sa')), 'portal');
    await ctx.login('jefe', 'Demo2026!');
    assert.strictEqual(ctx.currentUserLabel(), 'Jefe UTOH (jefe)');
});

test('switchTab sends a hidden tab to the role landing tab', async () => {
    const ctx = loadApp(FILES);
    await ctx.login('friomax.sa', 'Demo2026!');
    ctx.switchTab('years');
    assert.strictEqual(ctx.appState.activeTab, 'portal');
    await ctx.login('jefe', 'Demo2026!');
    ctx.switchTab('years');
    assert.strictEqual(ctx.appState.activeTab, 'years');
});

test('formatDateTimeMX formats dd/mm/aaaa hh:mm', () => {
    const ctx = loadApp(FILES);
    assert.match(ctx.formatDateTimeMX('2026-12-05T14:30:00'), /^05\/12\/2026 14:30$/);
});

test('el botón "+ Año" solo se muestra a quien tiene la pestaña de años', () => {
    const ctx = loadApp(FILES);
    const el = () => { const set = new Set(); return { classList: { toggle(c, on) { if (on) set.add(c); else set.delete(c); }, contains: c => set.has(c) } }; };
    const els = { 'fiscal-year-control': el(), 'fiscal-year-add': el() };
    ctx.document.getElementById = id => els[id] || null;
    ctx.appState.activeTab = 'quotas';
    const oculto = name => { ctx.updateFiscalYearControl(byName(ctx, name)); return els['fiscal-year-add'].classList.contains('hidden'); };
    assert.strictEqual(oculto('jefe'), false);
    assert.strictEqual(oculto('ing.sistemas'), false);
    assert.strictEqual(oculto('admin.cuota'), true);
    assert.strictEqual(oculto('friomax.sa'), true);
    assert.strictEqual(els['fiscal-year-control'].classList.contains('hidden'), false);
});
