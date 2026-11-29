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
