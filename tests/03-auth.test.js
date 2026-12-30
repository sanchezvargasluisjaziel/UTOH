'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');

const find = (ctx, role) => ctx.appState.users.find(u => u.role === role);

test('hashPassword is deterministic and matches precomputed jefe hash', async () => {
    const ctx = loadApp();
    const jefe = find(ctx, 'jefe');
    const h1 = await ctx.hashPassword('Demo2026!', jefe.salt);
    const h2 = await ctx.hashPassword('Demo2026!', jefe.salt);
    assert.strictEqual(h1, h2);
    assert.strictEqual(h1, jefe.passwordHash);
});

test('login ok, bad password, inactive user', async () => {
    const ctx = loadApp();
    const ok = await ctx.login('JEFE', 'Demo2026!');
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ctx.currentUser().username, 'jefe');
    assert.ok(ok.user.lastLoginAt);
    assert.strictEqual((await ctx.login('jefe', 'mala')).reason, 'credenciales');
    assert.strictEqual((await ctx.login('nadie', 'Demo2026!')).reason, 'credenciales');
    find(ctx, 'ing').active = false;
    assert.strictEqual((await ctx.login('ing.sistemas', 'Demo2026!')).reason, 'inactivo');
    await ctx.logout();
    assert.strictEqual(ctx.currentUser(), null);
});

test('login without subtle', async () => {
    const ctx = loadApp();
    ctx.crypto = undefined;
    const r = await ctx.login('jefe', 'Demo2026!');
    assert.deepStrictEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: 'sin_crypto' });
});

test('empresa login states', async () => {
    const ctx = loadApp();
    const emp = find(ctx, 'empresa');
    const ok = await ctx.login(emp.username, 'Demo2026!');
    assert.strictEqual(ok.ok, true);
    assert.ok(ctx.appState.auditLogs[0].action === 'Inició sesión' && ctx.appState.auditLogs[0].companyId === emp.companyId);
    ctx.appState.registrationRequests.forEach(r => { if (r.companyId === emp.companyId) { r.status = 'pendiente'; r.expiresAt = '2030-01-01T00:00:00.000Z'; } });
    let r = await ctx.login(emp.username, 'Demo2026!');
    assert.strictEqual(r.reason, 'empresa_pendiente');
    assert.strictEqual(r.detail.expiresAt, '2030-01-01T00:00:00.000Z');
    assert.strictEqual((await ctx.login(emp.username, 'mala')).reason, 'credenciales');
    ctx.appState.registrationRequests.forEach(x => { if (x.companyId === emp.companyId) { x.status = 'rechazada'; x.resolution = { reason: 'Falta RTN' }; } });
    r = await ctx.login(emp.username, 'Demo2026!');
    assert.strictEqual(r.reason, 'empresa_rechazada');
    assert.strictEqual(r.detail.reason, 'Falta RTN');
    ctx.appState.registrationRequests.forEach(x => { if (x.companyId === emp.companyId) x.status = 'vencida'; });
    assert.strictEqual((await ctx.login(emp.username, 'Demo2026!')).reason, 'empresa_vencida');
    ctx.appState.companies.find(c => c.id === emp.companyId).status = 'baja';
    assert.strictEqual((await ctx.login(emp.username, 'Demo2026!')).reason, 'empresa_baja');
});

test('can matrix', () => {
    const ctx = loadApp();
    const a2 = find(ctx, 'admin2'), ing = find(ctx, 'ing'), jefe = find(ctx, 'jefe');
    assert.strictEqual(ctx.can(a2, 'editCatalog', '2'), true);
    assert.strictEqual(ctx.can(a2, 'editCatalog', '1'), false);
    assert.strictEqual(ctx.can(a2, 'decide'), false);
    assert.strictEqual(ctx.can(a2, 'review', '2'), true);
    assert.strictEqual(ctx.can(a2, 'review', '1'), false);
    assert.strictEqual(ctx.can(ing, 'review'), false);
    assert.strictEqual(ctx.can(jefe, 'review', '2'), false);
    assert.strictEqual(ctx.can(a2, 'viewRequests'), true);
    assert.strictEqual(ctx.can(ing, 'decide'), false);
    assert.strictEqual(ctx.can(ing, 'editCompanies'), false);
    assert.strictEqual(ctx.can(ing, 'techTools'), true);
    assert.strictEqual(ctx.can(ing, 'viewRequests'), false);
    assert.strictEqual(ctx.can(jefe, 'decide'), true);
    assert.strictEqual(ctx.can(jefe, 'techTools'), false);
    assert.strictEqual(ctx.can(jefe, 'requestImport'), false);
    const emp = find(ctx, 'empresa');
    ctx.appState.registrationRequests = [{ id: 'r1', companyId: emp.companyId, module: '2', status: 'aprobada' }];
    assert.strictEqual(ctx.can(emp, 'requestImport', '2'), true);
    assert.strictEqual(ctx.can(emp, 'requestImport', '1'), false);
    assert.strictEqual(ctx.can(emp, 'viewModule', '2'), true);
    assert.strictEqual(ctx.can(emp, 'decide'), false);
    assert.strictEqual(ctx.can(null, 'viewModule', '1'), false);
});

test('userModules and visibleTabs', () => {
    const ctx = loadApp();
    const emp = find(ctx, 'empresa');
    assert.deepStrictEqual([...ctx.userModules(find(ctx, 'admin3'))], ['3']);
    assert.deepStrictEqual([...ctx.userModules(find(ctx, 'ing'))], ['1', '2', '3']);
    const tabs = ctx.visibleTabs(find(ctx, 'jefe'));
    // En la demostración el jefe no tiene Herramientas: ahí no hay accesos que restablecer (decisión 2.3 B).
    assert.deepStrictEqual([...tabs], ['requests', 'quotas', 'mod1', 'mod2', 'mod3', 'companies', 'substances', 'years', 'audit', 'history']);
    assert.ok(!tabs.includes('portal'));
    assert.strictEqual(ctx.canResetAccess(find(ctx, 'jefe')), true);
    assert.strictEqual(ctx.canResetAccess(find(ctx, 'ing')), true);
    ['admin1', 'admin2', 'admin3', 'empresa'].forEach(r => assert.strictEqual(ctx.canResetAccess(find(ctx, r)), false, r));
    assert.strictEqual(ctx.canResetAccess(null), false);
    assert.deepStrictEqual([...ctx.visibleTabs(emp)], ['portal', 'history']);
    assert.deepStrictEqual([...ctx.visibleTabs(find(ctx, 'admin1'))], ['requests', 'mod1', 'quotas', 'companies', 'substances', 'audit', 'history']);
    assert.deepStrictEqual([...ctx.visibleTabs(find(ctx, 'ing'))], ['quotas', 'mod1', 'mod2', 'mod3', 'companies', 'substances', 'years', 'audit', 'tools', 'history']);
    assert.deepStrictEqual([...ctx.visibleTabs(null)], []);
});

test('logAudit uses session user and falls back to Sistema', async () => {
    const ctx = loadApp();
    ctx.logAudit('x');
    assert.strictEqual(ctx.appState.auditLogs[0].user, 'Sistema');
    await ctx.login('jefe', 'Demo2026!');
    ctx.logAudit('y', 'Empresas', { companyId: 'c1', kind: 'sesion' });
    assert.strictEqual(ctx.appState.auditLogs[0].user, 'Jefe UTOH (jefe)');
    assert.strictEqual(ctx.appState.auditLogs[0].kind, 'sesion');
    assert.strictEqual(ctx.getMonitoredCompanyFilter(), null);
});

test('in API mode the jefe gets the tools tab to reset access; demo hides it', () => {
    const api = loadApp(undefined, { modo: 'api' });
    assert.deepStrictEqual([...api.visibleTabs({ role: 'jefe' })], ['requests', 'quotas', 'mod1', 'mod2', 'mod3', 'companies', 'substances', 'years', 'audit', 'tools', 'history']);
    assert.ok(api.visibleTabs({ role: 'ing' }).includes('tools'));
    assert.ok(!api.visibleTabs({ role: 'admin1' }).includes('tools'));
    const demo = loadApp();
    assert.ok(!demo.visibleTabs({ role: 'jefe' }).includes('tools'));
    assert.ok(demo.visibleTabs({ role: 'ing' }).includes('tools'));
});
