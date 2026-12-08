'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, DEFAULT_FILES } = require('./harness');

const NOW = Date.parse('2026-11-29T12:00:00Z');
const plain = x => JSON.parse(JSON.stringify(x));
const load = (opts = {}) => loadApp(DEFAULT_FILES, { now: NOW, ...opts });

function demoV1(ctx) {
    return JSON.parse(JSON.stringify({
        companies: ctx.DEMO_COMPANIES,
        substances: ctx.OFFICIAL_UTOH_SUBSTANCES,
        fiscalYears: [{ id: 'fy1', year: 2025 }, { id: 'fy2', year: 2026 }],
        quotas: ctx.DEMO_QUOTAS,
        imports: ctx.DEMO_IMPORTS,
        auditLogs: []
    }));
}

test('formatRTN', () => {
    const ctx = load();
    assert.equal(ctx.formatRTN('08011990100001'), '0801-1990-100001');
    assert.equal(ctx.formatRTN('0801-1990-100001'), '0801-1990-100001');
    assert.equal(ctx.formatRTN('123'), null);
    assert.equal(ctx.normalizeRTN('0801-1990 100001'), '08011990100001');
});

test('validateCompanyData rtn rules', () => {
    const ctx = load();
    ctx.appState.companies = [
        { id: 'a', name: 'Uno', rtn: '0801-1990-100001', email: 'uno@x.com', status: 'activa' },
        { id: 'b', name: 'Dos', rtn: '0501-1995-200002', email: 'dos@x.com', status: 'sin_registro' }
    ];
    assert.match(ctx.validateCompanyData({ name: 'Nueva', rtn: '0801199010000' }), /14/);
    assert.match(ctx.validateCompanyData({ name: 'Nueva', rtn: '0801-1990-10000A' }), /RTN/);
    assert.match(ctx.validateCompanyData({ name: 'Nueva', rtn: '08011990100001' }), /RTN/);
    assert.match(ctx.validateCompanyData({ name: 'Nueva', rtn: '0801 1990 100001' }), /RTN/);
    assert.equal(ctx.validateCompanyData({ name: 'Nueva', rtn: '05011995200002' }), null);
    // Nombre: único frente a CUALQUIER otra empresa (también sin_registro y baja), salvo la que se reutiliza
    assert.match(ctx.validateCompanyData({ name: 'Dos', rtn: '05011995200002' }), /Ya existe una empresa llamada/);
    assert.equal(ctx.validateCompanyData({ name: 'Dos', rtn: '05011995200002', excludeId: 'b' }), null);
    assert.match(ctx.validateCompanyData({ name: 'Nueva', rtn: '0101-1990-000001', email: 'UNO@x.com' }), /correo/i);
    assert.equal(ctx.validateCompanyData({ name: 'Nueva', rtn: '0101-1990-000001', email: 'dos@x.com' }), null);
    assert.equal(ctx.validateCompanyData({ name: 'Uno', rtn: '0101-1990-000001', excludeId: 'a' }), null);
});

test('companyUsername', () => {
    const ctx = load();
    assert.equal(ctx.companyUsername('FrioMax S.A.'), 'friomax.sa');
    assert.equal(ctx.companyUsername('ClimaCorp Equipos S.A.'), 'climacorp.equipos.sa');
    assert.equal(ctx.companyUsername('EcoGas Honduras'), 'ecogas.honduras');
    assert.equal(ctx.companyUsername('  Ñandú -- Ópera!! '), 'nandu.opera');
    assert.equal(ctx.companyUsername('EcoGas Honduras', ['ecogas.honduras']), 'ecogas.honduras.2');
    assert.equal(ctx.companyUsername('EcoGas Honduras', ['ecogas.honduras', 'ecogas.honduras.2']), 'ecogas.honduras.3');
});

test('nextFolio', () => {
    const ctx = load();
    const st = { counters: {} };
    assert.equal(ctx.nextFolio(st, 'SOL-REG-2026'), 'SOL-REG-2026-000001');
    assert.equal(ctx.nextFolio(st, 'SOL-REG-2026'), 'SOL-REG-2026-000002');
    assert.equal(st.counters['SOL-REG-2026'], 2);
});

test('migrate basic', () => {
    const ctx = load();
    const v1 = demoV1(ctx);
    const before = JSON.stringify(v1);
    const v2 = ctx.migrateV1toV2(v1, {});
    assert.equal(JSON.stringify(v1), before, 'no muta la entrada');
    assert.equal(v2.companies.length, 3);
    assert.ok(v2.companies.every(c => c.status === 'activa'));
    assert.equal(v2.users.length, 8);
    assert.equal(v2.users.filter(u => u.role === 'empresa').length, 3);
    assert.deepEqual(plain(v2.users.filter(u => u.role !== 'empresa').map(u => u.role)), ['jefe', 'admin1', 'admin2', 'admin3', 'ing']);
    assert.ok(v2.imports.every(i => i.status === 'aprobada' && i.companyId && i.migrated === true && i.resolution.signature === null));
    assert.equal(v2.imports.find(i => i.id === 'imp4').condition, 'nuevo');
    assert.equal(v2.imports.find(i => i.id === 'imp4').itemKind, 'equipo');
    const byCompany = {};
    v2.registrationRequests.forEach(r => { (byCompany[r.companyId] = byCompany[r.companyId] || []).push(r.module); });
    assert.deepEqual(plain(byCompany), { c1: ['1'], c2: ['2'], c3: ['3'] });
    assert.deepEqual(plain(v2.registrationRequests.map(r => r.folio)),
        ['SOL-REG-2026-000001', 'SOL-REG-2026-000002', 'SOL-REG-2026-000003']);
    const r = v2.registrationRequests[0];
    assert.equal(r.status, 'aprobada');
    assert.equal(r.resolution.by, 'sistema');
    assert.equal(r.resolution.signature, null);
    assert.equal(Date.parse(r.expiresAt) - Date.parse(r.createdAt), 5 * 24 * 60 * 60 * 1000);
    assert.deepEqual(plain(v2.signatureChain), { last: null, count: 0 });
    assert.ok(v2.quotas.every(q => q.active === true));
    assert.ok(v2.substances.every(s => s.active === true));
    assert.ok(v2.substances.filter(s => String(s.module) === '3').every(s => s.kind === 'equipo' || s.kind === 'parte'));
    const crypto = require('node:crypto');
    v2.users.forEach(u => {
        const h = crypto.createHash('sha256').update(u.salt + ':Demo2026!', 'utf8').digest('hex');
        assert.equal(u.passwordHash, h, u.username);
        assert.equal(u.active, true);
    });
    assert.deepEqual(plain(v2.users.filter(u => u.role === 'empresa').map(u => u.username)), ['friomax.sa', 'ecogas.honduras', 'climacorp.equipos.sa']);
});

test('migrate tolerates dirty v1', () => {
    const ctx = load();
    const v1 = demoV1(ctx);
    v1.companies.push({ id: 'c9', name: 'Sucia', rtn: 'ABC' });
    v1.imports.push({ id: 'impX', module: '1', company: 'No Existe', type: 'R-22', qty: 5, orderDate: '2026-02-02', fiscalYear: 2026 });
    const v2 = ctx.migrateV1toV2(v1, {});
    const dirty = v2.companies.find(c => c.id === 'c9');
    assert.equal(dirty.rtnInvalid, true);
    assert.equal(dirty.rtn, 'ABC');
    assert.equal(v2.companies.find(c => c.id === 'c1').rtnInvalid, undefined);
    const orphan = v2.imports.find(i => i.id === 'impX');
    assert.equal(orphan.companyId, null);
    assert.equal(orphan.company, 'No Existe');
});

test('v1 untouched', () => {
    const probe = load();
    const v1 = JSON.stringify(demoV1(probe));
    const ctx = load({ localStorage: { utoh_state_v1: v1 } });
    assert.equal(ctx.localStorage.getItem('utoh_state_v1'), v1);
    assert.ok(ctx.localStorage.getItem('utoh_state_v2'));
    assert.equal(ctx.appState.users.length, 8);
    assert.equal(ctx.appState.companies[0].status, 'activa');
});

test('hydration prefers v2, falls back to demo v2', () => {
    const plain = load();
    assert.equal(plain.appState.users.length, 8);
    assert.equal(plain.appState.registrationRequests.length, 3);
    assert.equal(plain.localStorage.getItem('utoh_state_v2'), null);
    const saved = JSON.parse(JSON.stringify(plain.appState));
    saved.companies[0].name = 'Renombrada';
    const v1 = JSON.stringify(demoV1(plain));
    const ctx = load({ localStorage: { utoh_state_v2: JSON.stringify(saved), utoh_state_v1: v1 } });
    assert.equal(ctx.appState.companies[0].name, 'Renombrada');
    assert.equal(ctx.localStorage.getItem('utoh_state_v1'), v1);
});

test('malformed v2 is rejected', () => {
    const plain = load();
    const bad = JSON.parse(JSON.stringify(plain.appState));
    bad.counters = [];
    const ctx = load({ localStorage: { utoh_state_v2: JSON.stringify(bad) } });
    assert.equal(ctx.loadPersistedState(), null);
    assert.equal(ctx.appState.users.length, 8);
    const bad2 = JSON.parse(JSON.stringify(plain.appState));
    delete bad2.signatureChain;
    assert.equal(load({ localStorage: { utoh_state_v2: JSON.stringify(bad2) } }).loadPersistedState(), null);
});

test('migrate tolerates non-array assignments and duplicate names', () => {
    const ctx = load();
    const v1 = demoV1(ctx);
    v1.companies[0].assignments = 'x';
    v1.companies.push({ id: 'cdup', name: 'FrioMax S.A.', rtn: '0101-1990-000001' });
    const v2 = ctx.migrateV1toV2(v1, {});
    assert.equal(v2.companies.length, 4);
    const names = v2.users.map(u => u.username);
    assert.equal(new Set(names).size, names.length);
    assert.equal(v2.imports.find(i => i.id === 'imp1').resolution.reason, 'Migrado de la versión anterior');
    assert.equal(v2.registrationRequests[0].resolution.reason, 'Migrado de la versión anterior');
});

test('reset with v1 present gives demo v2 and marker clears on first save', async () => {
    const probe = load();
    const v1 = JSON.stringify(demoV1(probe));
    const first = load({ localStorage: { utoh_state_v1: v1 } });
    first.customConfirm = (t, m, cb) => cb();
    first.location = { reload() {} };
    first.setSession('u_ing_sistemas');
    await first.resetToDemoData();
    assert.equal(first.localStorage.getItem('utoh_state_v2'), null);
    assert.equal(first.localStorage.getItem('utoh_demo_reset'), '1');
    const store = {
        utoh_state_v1: first.localStorage.getItem('utoh_state_v1'),
        utoh_demo_reset: '1'
    };
    const next = load({ localStorage: store });
    assert.equal(next.appState.companies.length, 3);
    assert.equal(next.localStorage.getItem('utoh_state_v2'), null);
    next.savePersistedState();
    assert.ok(next.localStorage.getItem('utoh_state_v2'));
    assert.equal(next.localStorage.getItem('utoh_demo_reset'), null);
    assert.equal(next.localStorage.getItem('utoh_state_v1'), v1);
});

test('migrate throwing falls back to demo without saving', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const tmp = path.join(os.tmpdir(), 'utoh-throwing-migrate.js');
    fs.writeFileSync(tmp, 'window.migrateV1toV2 = function() { throw new Error("boom"); };');
    const probe = load();
    const v1 = JSON.stringify(demoV1(probe));
    const files = DEFAULT_FILES.slice();
    files.splice(files.indexOf('js/core/migrate.js') + 1, 0, tmp);
    // buildDemoStateV2 necesita la migración real: se restaura tras construir el demo
    fs.writeFileSync(tmp, 'window.__real = window.migrateV1toV2; const b = window.buildDemoStateV2; window.buildDemoStateV2 = function() { window.migrateV1toV2 = window.__real; const r = b(); window.migrateV1toV2 = function() { throw new Error("boom"); }; return r; };');
    const warn = console.warn;
    console.warn = () => {};
    let ctx;
    try { ctx = loadApp(files, { now: NOW, localStorage: { utoh_state_v1: v1 } }); } finally { console.warn = warn; }
    assert.equal(ctx.appState.companies.length, 3);
    assert.equal(ctx.appState.users.length, 8);
    assert.equal(ctx.localStorage.getItem('utoh_state_v2'), null);
    assert.equal(ctx.localStorage.getItem('utoh_state_v1'), v1);
    fs.unlinkSync(tmp);
});

test('migrated resolutions are aprobada and marked migrated', () => {
    const ctx = load();
    const v2 = ctx.migrateV1toV2(demoV1(ctx), {});
    assert.ok(v2.imports.length > 0);
    v2.imports.forEach(i => {
        assert.equal(i.resolution.decision, 'aprobada');
        assert.equal(i.resolution.migrated, true);
    });
    v2.registrationRequests.forEach(r => {
        assert.equal(r.resolution.decision, 'aprobada');
        assert.equal(r.resolution.migrated, true);
    });
    ctx.appState.companies = v2.companies;
    ctx.appState.registrationRequests = v2.registrationRequests;
    const html = ctx.registroDetailHtml(v2.registrationRequests[0]);
    assert.match(html, /Aprobada/);
    assert.doesNotMatch(html, /Rechazada/);
    assert.match(html, /Registro migrado de la versión anterior \(sin firma\)/);
    assert.doesNotMatch(html, /Firma undefined/);
});

test('migrated company without modules becomes sin_registro with inactive user', () => {
    const ctx = load();
    const v1 = demoV1(ctx);
    v1.companies.push({ id: 'c9', name: 'Sin Apartados', rtn: '0101-1990-000009' });
    const v2 = ctx.migrateV1toV2(v1, {});
    const c9 = v2.companies.find(c => c.id === 'c9');
    assert.equal(c9.status, 'sin_registro');
    assert.equal(v2.users.find(u => u.companyId === 'c9').active, false);
    assert.equal(v2.registrationRequests.some(r => r.companyId === 'c9'), false);
    assert.ok(v2.companies.filter(c => c.id !== 'c9').every(c => c.status === 'activa'));
    assert.ok(v2.users.filter(u => u.companyId !== 'c9').every(u => u.active === true));
});

function loadWithFailingMigration(v1) {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const tmp = path.join(os.tmpdir(), 'utoh-throwing-migrate-2.js');
    fs.writeFileSync(tmp, 'window.__real = window.migrateV1toV2; const b = window.buildDemoStateV2; window.buildDemoStateV2 = function() { window.migrateV1toV2 = window.__real; const r = b(); window.migrateV1toV2 = function() { throw new Error("boom"); }; return r; };');
    const files = DEFAULT_FILES.slice();
    files.splice(files.indexOf('js/core/migrate.js') + 1, 0, tmp);
    const warn = console.warn;
    console.warn = () => {};
    try { return loadApp(files, { now: NOW, localStorage: { utoh_state_v1: v1 } }); } finally { console.warn = warn; fs.unlinkSync(tmp); }
}

test('failed migration blocks saving over the demo', () => {
    const v1 = JSON.stringify(demoV1(load()));
    const ctx = loadWithFailingMigration(v1);
    assert.equal(ctx._migrationFailed, true);
    assert.equal(ctx.savePersistedState(), false);
    assert.equal(ctx.localStorage.getItem('utoh_state_v2'), null);
    assert.equal(ctx.localStorage.getItem('utoh_state_v1'), v1);
});

test('retry legacy migration from tools', async () => {
    const v1 = JSON.stringify(demoV1(load()));
    const ctx = loadWithFailingMigration(v1);
    ctx.migrateV1toV2 = ctx.__real;
    ctx.renderAll = () => {};
    ctx.setSession('u_ing_sistemas');
    assert.match(ctx.renderTools(), /Reintentar migración desde la versión anterior/);
    ctx.appState.companies[0].name = 'Demo en memoria';
    await ctx.retryLegacyMigration();
    const confirm = ctx.__swalCalls.find(c => c.method === 'fire' && c.args[0].showCancelButton);
    assert.equal(confirm.args[0].confirmButtonColor, '#dc2626');
    assert.equal(ctx._migrationFailed, false);
    const saved = JSON.parse(ctx.localStorage.getItem('utoh_state_v2'));
    assert.equal(saved.companies.length, 3);
    assert.equal(saved.companies[0].name, 'FrioMax S.A.');
    const before = JSON.parse(ctx.localStorage.getItem('utoh_state_v2_before_restore'));
    assert.equal(before.companies[0].name, 'Demo en memoria');
    assert.equal(ctx.localStorage.getItem('utoh_state_v1'), v1);
    // Sin v1 la opción no aparece
    const clean = load();
    clean.setSession('u_ing_sistemas');
    assert.doesNotMatch(clean.renderTools(), /Reintentar migración/);
});

test('validateCompanyData rejects names of companies in baja or sin_registro', () => {
    const ctx = load();
    ctx.appState.companies = [
        { id: 'a', name: 'Activa', rtn: '0801-1990-100001', status: 'activa' },
        { id: 'b', name: 'Sin Registro', rtn: '0501-1995-200002', status: 'sin_registro' },
        { id: 'c', name: 'Dada De Baja', rtn: '0601-1995-300003', status: 'baja' }
    ];
    assert.match(ctx.validateCompanyData({ name: 'dada de baja', rtn: '0101-1990-000001' }), /Ya existe una empresa llamada/);
    assert.match(ctx.validateCompanyData({ name: 'Sin Registro', rtn: '0101-1990-000001' }), /Ya existe una empresa llamada/);
    assert.equal(ctx.validateCompanyData({ name: 'Sin Registro', rtn: '0101-1990-000001', excludeId: 'b' }), null);
    // El RTN sigue la regla actual: el de una sin_registro no cuenta como duplicado; el de una en baja sí
    assert.equal(ctx.validateCompanyData({ name: 'Otra', rtn: '0501-1995-200002' }), null);
    assert.match(ctx.validateCompanyData({ name: 'Otra', rtn: '0601-1995-300003' }), /RTN/);
});
