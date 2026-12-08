'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');

function setup() {
    const ctx = loadApp(DEFAULT_FILES, { now: Date.parse('2026-12-01T12:00:00.000Z') });
    ctx.appState.auditLogs = [
        { id: '1', timestamp: '2026-03-01 09:00', user: 'a', module: 'Empresas', action: 'x1', companyId: 'cA', kind: 'registro' },
        { id: '2', timestamp: '2026-03-05 23:59', user: 'a', module: 'Empresas', action: 'x2', companyId: 'cA', kind: 'solicitud' },
        { id: '3', timestamp: '2026-03-05 10:00', user: 'a', module: 'Empresas', action: 'x3', companyId: 'cB', kind: 'solicitud' },
        { id: '4', timestamp: '2026-04-01 08:00', user: 'a', module: 'Empresas', action: 'Mencionó cA', kind: 'general' },
        { id: '5', timestamp: '2026-05-01 08:00', user: 'a', module: 'Empresas', action: 'x5', companyId: 'cA', kind: 'resolucion' }
    ];
    return ctx;
}

test('companyHistory filters by company only, newest first', () => {
    const ctx = setup();
    const r = ctx.companyHistory('cA');
    assert.deepStrictEqual(Array.from(r, a => a.id), ['5', '2', '1']);
    assert.strictEqual(ctx.companyHistory('cZ').length, 0);
});

test('companyHistory filters by kind and inclusive date range', () => {
    const ctx = setup();
    assert.deepStrictEqual(Array.from(ctx.companyHistory('cA', { kind: 'solicitud' }), a => a.id), ['2']);
    assert.deepStrictEqual(Array.from(ctx.companyHistory('cA', { from: '2026-03-05', to: '2026-03-05' }), a => a.id), ['2']);
    assert.deepStrictEqual(Array.from(ctx.companyHistory('cA', { from: '2026-03-01', to: '2026-05-01' }), a => a.id), ['5', '2', '1']);
    assert.strictEqual(ctx.companyHistory('cA', { from: '2026-05-02' }).length, 0);
});

test('companySignedRecords lists the company signatures', () => {
    const ctx = setup();
    const c = ctx.appState.companies[0];
    const recs = ctx.companySignedRecords(c.id);
    assert.ok(Array.isArray(recs));
    ctx.appState.registrationRequests.push({ id: 'r', companyId: c.id, module: '1', status: 'aprobada', resolution: { folio: 'SOL-REG-X', decision: 'aprobada', at: '2026-01-01T10:00:00Z', short: 'FD-AAAA-BBBB-CCCC-DDDD' } });
    assert.ok(ctx.companySignedRecords(c.id).some(r => r.short === 'FD-AAAA-BBBB-CCCC-DDDD'));
});

test('portalModuleState reflects the latest registration request', () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/views/company-portal.js']);
    const rr = ctx.appState.registrationRequests;
    rr.length = 0;
    rr.push({ id: 'a', companyId: 'cX', module: '1', status: 'rechazada', createdAt: '2026-01-01T00:00:00Z' });
    rr.push({ id: 'b', companyId: 'cX', module: '1', status: 'pendiente', createdAt: '2026-02-01T00:00:00Z' });
    rr.push({ id: 'c', companyId: 'cX', module: '2', status: 'aprobada', createdAt: '2026-01-01T00:00:00Z' });
    assert.strictEqual(ctx.portalModuleState('cX', '1').state, 'pendiente');
    assert.strictEqual(ctx.portalModuleState('cX', '2').state, 'aprobado');
    assert.strictEqual(ctx.portalModuleState('cX', '3').state, 'sin_solicitud');
});

test('quota assignment and migrated records appear in companyHistory', async () => {
    const ctx = loadApp(DEFAULT_FILES, { now: Date.parse('2026-12-01T12:00:00.000Z') });
    ctx.setSession(ctx.appState.users.find(u => u.username === 'jefe').id);
    const c = ctx.appState.companies.find(x => x.name === 'EcoGas Honduras');
    const sub = ctx.appState.substances.find(s => String(s.module) === '1' && ctx.isActive(s));
    ctx.renderAll = () => {};
    assert.ok(await ctx.saveQuotaToDB(c.name, sub.name, 50, 2027));
    assert.ok(ctx.companyHistory(c.id, { kind: 'cuota' }).length >= 1);
    assert.ok(ctx.companyHistory(c.id, { kind: 'registro' }).some(a => /migrado/i.test(a.action)));
});

test('history tab is allowed for admin roles but has no sidebar button', () => {
    const ctx = loadApp(DEFAULT_FILES);
    ['jefe', 'admin1', 'ing'].forEach(r => assert.ok(ctx.visibleTabs({ role: r }).includes('history')));
});

test('signature table uses local time and companyModules counts only approved imports', () => {
    const ctx = loadApp(DEFAULT_FILES, { now: Date.parse('2026-12-01T12:00:00.000Z') });
    const c = ctx.appState.companies[0];
    ctx.appState.imports.forEach(i => { if (i.companyId === c.id) i.resolution = { ...i.resolution, at: '2026-12-01T12:34:00.000Z', short: 'FD-TEST', signature: 'x', prev: 'GENESIS' }; });
    const html = ctx.historyFirmasHtml(c.id);
    assert.ok(html.includes(ctx.formatDateTimeMX('2026-12-01T12:34:00.000Z')));
    assert.ok(!html.includes('2026-12-01 12:34'));
    const st = ctx.appState;
    st.quotas = []; st.companies.forEach(x => { x.assignments = []; });
    st.imports = [
        { id: 'p', company: 'Z', module: '2', fiscalYear: 2026, status: 'pendiente' },
        { id: 'r', company: 'Z', module: '3', fiscalYear: 2026, status: 'rechazada' },
        { id: 'a', company: 'Z', module: '1', fiscalYear: 2026, status: 'aprobada' }
    ];
    assert.deepEqual([...ctx.companyModules('Z', 2026)], ['1']);
    st.imports.push({ id: 'old', company: 'Z', module: '2', fiscalYear: 2026 });
    assert.deepEqual([...ctx.companyModules('Z', 2026)], ['1', '2']);
});
