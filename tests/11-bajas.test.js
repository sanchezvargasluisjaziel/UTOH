'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
function setup(asUser = 'u_jefe') {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    ctx.setSession(asUser);
    return ctx;
}
const lens = ctx => ['companies', 'substances', 'quotas', 'imports', 'registrationRequests', 'users'].map(k => ctx.appState[k].length);

test('isActive', () => {
    const ctx = setup();
    assert.strictEqual(ctx.isActive({}), true);
    assert.strictEqual(ctx.isActive({ active: false }), false);
    assert.strictEqual(ctx.isActive({ status: 'baja' }), false);
    assert.strictEqual(ctx.isActive({ status: 'activa' }), true);
});

test('substance baja needs reason, keeps the row, reactivation archives the baja', async () => {
    const ctx = setup();
    const sub = ctx.appState.substances.find(s => String(s.module) === '2');
    const before = lens(ctx);
    assert.strictEqual(((await ctx.deactivateEntity('substance', sub.id, '  '))).ok, false);
    assert.notStrictEqual(sub.active, false);
    const r = await ctx.deactivateEntity('substance', sub.id, 'Ya no se regula');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(sub.active, false);
    assert.strictEqual(sub.baja.reason, 'Ya no se regula');
    assert.strictEqual(sub.baja.by, 'jefe');
    assert.deepStrictEqual(lens(ctx), before);
    assert.strictEqual(((await ctx.deactivateEntity('substance', sub.id, 'otra vez'))).ok, false);
    assert.strictEqual(((await ctx.reactivateEntity('substance', sub.id, ''))).ok, false);
    assert.strictEqual(((await ctx.reactivateEntity('substance', sub.id, 'Vuelve a regularse'))).ok, true);
    assert.strictEqual(sub.active, true);
    assert.strictEqual(sub.baja, undefined);
    assert.strictEqual(sub.bajaHistory.length, 1);
    assert.strictEqual(sub.bajaHistory[0].reason, 'Ya no se regula');
    assert.ok(ctx.appState.auditLogs.some(l => l.kind === 'baja') && ctx.appState.auditLogs.some(l => l.kind === 'reactivacion'));
});

test('substance with pending imports is not dado de baja', async () => {
    const ctx = setup();
    const imp = ctx.appState.imports.find(i => String(i.module) === '2');
    imp.status = 'pendiente';
    const sub = ctx.appState.substances.find(s => s.name === imp.type && String(s.module) === '2');
    const r = await ctx.deactivateEntity('substance', sub.id, 'x');
    assert.strictEqual(r.ok, false);
    assert.notStrictEqual(sub.active, false);
});

test('quota with approved or pending imports is not dado de baja', async () => {
    const ctx = setup();
    const q = ctx.appState.quotas.find(x => x.substance === 'R-22');
    assert.strictEqual(((await ctx.deactivateEntity('quota', q.id, 'x'))).ok, false);
    const q3 = ctx.appState.quotas.find(x => x.substance === 'R-134a');
    ctx.appState.imports.push({ id: 'ip', module: '1', company: q3.company, type: 'R-134a', qty: 5, fiscalYear: q3.year, status: 'pendiente' });
    assert.strictEqual(((await ctx.deactivateEntity('quota', q3.id, 'x'))).ok, false);
    ctx.appState.imports = ctx.appState.imports.filter(i => i.id !== 'ip');
    const n = ctx.appState.quotas.length;
    assert.strictEqual(((await ctx.deactivateEntity('quota', q3.id, 'Error de captura'))).ok, true);
    assert.strictEqual(q3.active, false);
    assert.strictEqual(ctx.appState.quotas.length, n);
});

test('assignment baja is logical', async () => {
    const ctx = setup();
    const c = ctx.appState.companies.find(x => (x.assignments || []).length);
    const a = c.assignments[0];
    const id = ctx.assignmentKey(c, a);
    const r = await ctx.deactivateEntity('assignment', id, 'Cambio de giro');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(a.active, false);
    assert.strictEqual(a.baja.reason, 'Cambio de giro');
    assert.ok(c.assignments.includes(a));
    assert.strictEqual(((await ctx.reactivateEntity('assignment', id, 'Retoma'))).ok, true);
    assert.strictEqual(a.active, true);
});

test('company baja: signed, user inactive, pending cancelled, login blocked; reactivation restores', async () => {
    const ctx = setup();
    const company = ctx.appState.companies.find(c => c.id === 'c1');
    const emp = ctx.appState.users.find(u => u.companyId === 'c1');
    ctx.appState.registrationRequests.push({ id: 'rp', companyId: 'c2', module: '3', status: 'pendiente', folio: 'SOL-REG-2026-000099', expiresAt: '2030-01-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z' });
    ctx.appState.imports.push({ id: 'ipp', module: '1', company: company.name, companyId: 'c1', type: 'R-22', qty: 1, fiscalYear: 2026, status: 'pendiente' });
    const before = lens(ctx);
    const quotas = JSON.stringify(ctx.appState.quotas);
    const approvedBefore = ctx.appState.imports.filter(i => i.status === undefined || i.status === 'aprobada').length;

    assert.strictEqual(((await ctx.deactivateEntity('company', 'c1', ''))).ok, false);
    ctx.setSession('u_admin_cuota');
    assert.strictEqual(((await ctx.deactivateEntity('company', 'c1', 'x'))).ok, false);
    ctx.setSession('u_jefe');
    const r = await ctx.deactivateEntity('company', 'c1', 'Suspensión 6 meses (Art. 79 d)');
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(company.status, 'baja');
    assert.strictEqual(company.baja.reason, 'Suspensión 6 meses (Art. 79 d)');
    assert.strictEqual(company.bajaHistory.length, 1);
    const rec = company.bajaHistory[0];
    assert.strictEqual(rec.decision, 'baja');
    assert.strictEqual(rec.folio, company.rtn);
    assert.strictEqual(rec.requestId, 'c1');
    assert.strictEqual(rec.by, 'jefe');
    assert.ok(/^FD-/.test(rec.short) && rec.prev);
    assert.strictEqual(emp.active, false);
    assert.strictEqual(ctx.appState.imports.find(i => i.id === 'ipp').status, 'cancelada');
    assert.strictEqual(ctx.appState.imports.find(i => i.id === 'ipp').cancelacion.reason, 'Empresa dada de baja');
    assert.strictEqual(ctx.appState.registrationRequests.find(x => x.id === 'rp').status, 'pendiente'); // otra empresa
    assert.strictEqual(JSON.stringify(ctx.appState.quotas), quotas);
    assert.strictEqual(ctx.appState.imports.filter(i => i.status === undefined || i.status === 'aprobada').length, approvedBefore);
    assert.deepStrictEqual(lens(ctx), before);
    assert.strictEqual((await ctx.login(emp.username, 'Demo2026!')).reason, 'empresa_baja');
    assert.strictEqual(((await ctx.verifyChain(ctx.collectSignedRecords(ctx.appState)))).ok, true);

    // reactivar
    ctx.setSession('u_jefe');
    assert.strictEqual(((await ctx.reactivateEntity('company', 'c1', ' '))).ok, false);
    const re = await ctx.reactivateEntity('company', 'c1', 'Cumplió la suspensión');
    assert.strictEqual(re.ok, true, re.error);
    assert.strictEqual(company.status, 'activa');
    assert.strictEqual(company.baja, undefined);
    assert.strictEqual(company.bajaHistory.length, 2);
    assert.strictEqual(company.bajaHistory[1].decision, 'reactivacion');
    assert.strictEqual(emp.active, true);
    assert.strictEqual(((await ctx.login(emp.username, 'Demo2026!'))).ok, true);
    ctx.setSession('u_jefe');
    assert.strictEqual(((await ctx.verifyChain(ctx.collectSignedRecords(ctx.appState)))).ok, true);
});

test('company baja cancels its own pending registration request', async () => {
    const ctx = setup();
    await ctx.submitRegistration({ name: 'Nueva SA', rtn: '08011999123456', legalRep: 'Ana', email: 'n@x.com', phone: '1', address: 'TGU', password: 'Clave1234567', modules: ['1'] });
    ctx.setSession('u_jefe');
    const c = ctx.appState.companies.find(x => x.name === 'Nueva SA');
    const r = await ctx.deactivateEntity('company', c.id, 'A solicitud de la empresa');
    assert.strictEqual(r.ok, true, r.error);
    const reqs = ctx.appState.registrationRequests.filter(x => x.companyId === c.id);
    assert.ok(reqs.length && reqs.every(x => x.status === 'cancelada' && x.cancelacion.reason === 'Empresa dada de baja'));
    // reactivar: sin solicitudes aprobadas queda sin_registro
    assert.strictEqual(((await ctx.reactivateEntity('company', c.id, 'Reabre'))).ok, true);
    assert.strictEqual(c.status, 'sin_registro');
});

test('double click on company baja signs once', async () => {
    const ctx = setup();
    const [a, b] = await Promise.all([ctx.deactivateEntity('company', 'c3', 'x1'), ctx.deactivateEntity('company', 'c3', 'x2')]);
    assert.strictEqual([a, b].filter(r => r.ok).length, 1);
    assert.strictEqual(ctx.appState.companies.find(c => c.id === 'c3').bajaHistory.length, 1);
});

test('updateCompany: jefe only, renames cascade, rtnInvalid cleared', async () => {
    const ctx = setup();
    const c = ctx.appState.companies.find(x => x.id === 'c1');
    c.rtnInvalid = true;
    ctx.setSession('u_admin_cuota');
    assert.strictEqual((await ctx.updateCompany('c1', { name: 'X S.A.' })).ok, false);
    ctx.setSession('u_jefe');
    assert.strictEqual((await ctx.updateCompany('c1', { name: 'FrioMax Nueva', rtn: '123' })).ok, false);
    const r = await ctx.updateCompany('c1', { name: 'FrioMax Nueva', rtn: '08011990100001', legalRep: 'Rep', email: 'nuevo@friomax.demo', phone: '9', address: 'Dir' });
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(c.rtn, '0801-1990-100001');
    assert.strictEqual(c.rtnInvalid, undefined);
    assert.ok(ctx.appState.quotas.some(q => q.company === 'FrioMax Nueva'));
    assert.ok(!ctx.appState.quotas.some(q => q.company === 'FrioMax S.A.'));
    assert.ok(!ctx.appState.imports.some(i => i.company === 'FrioMax S.A.'));
    assert.strictEqual(ctx.appState.users.find(u => u.companyId === 'c1').email, 'nuevo@friomax.demo');
    assert.strictEqual(ctx.appState.auditLogs[0].kind, 'edicion');
    assert.strictEqual(ctx.appState.auditLogs[0].companyId, 'c1');
});

test('direct company creation and wipe helpers are gone', () => {
    const ctx = setup();
    ['saveCompanyToDB', 'clearModuleData', 'clearAllDemoDataToBlank', 'deleteImport', 'openQuickCompanyModal'].forEach(n => assert.strictEqual(ctx[n], undefined, n));
});

test('listing helpers skip dadas de baja but historical imports stay', async () => {
    const ctx = setup();
    const c = ctx.appState.companies.find(x => x.id === 'c2');
    const a = c.assignments[0];
    await ctx.deactivateEntity('assignment', ctx.assignmentKey(c, a), 'x');
    const subs = ctx.substancesOfCompanyInModule(c.name, '2', []);
    assert.ok(!subs.includes(a.substance));
    assert.ok(subs.includes(c.assignments[1].substance));
    const imps = ctx.appState.imports.filter(i => i.module === '2');
    assert.ok(ctx.companiesInModule('2', imps).includes('EcoGas Honduras'));
    await ctx.deactivateEntity('company', 'c3', 'x');
    assert.ok(!ctx.companiesInModule('3', []).includes('ClimaCorp Equipos S.A.'));
    assert.ok(ctx.companiesInModule('3', ctx.appState.imports.filter(i => i.module === '3')).includes('ClimaCorp Equipos S.A.'));
});

test('new assignment against baja company or substance is rejected', async () => {
    const ctx = setup();
    const sub = ctx.appState.substances.find(s => String(s.module) === '2');
    await ctx.deactivateEntity('substance', sub.id, 'x');
    assert.ok(ctx.validateAssignmentData({ company: 'FrioMax S.A.', module: '2', substance: sub.name }));
    const eq = ctx.appState.substances.find(s => String(s.module) === '3').name;
    await ctx.deactivateEntity('company', 'c1', 'x');
    assert.ok(ctx.validateAssignmentData({ company: 'FrioMax S.A.', module: '3', substance: eq }));
});

test('imports cannot be edited; substance reclassification needs rights on the new apartado', () => {
    const ctx = loadApp(DEFAULT_FILES.concat(['js/modals/edit-delete.js']), { now: NOW });
    const imp = ctx.appState.imports.find(i => i.status === undefined || i.status === 'aprobada');
    assert.strictEqual(ctx.openEditImportModal, undefined);
    ctx.setSession('u_jefe');
    assert.strictEqual(ctx.canSaveEdit('import', imp.id), false);
    assert.strictEqual(ctx.renderImportActions({ ...imp, status: 'aprobada' }).includes('Editar'), false);
    assert.ok(ctx.renderImportActions({ ...imp, status: 'aprobada' }).includes('Anular'));
    const sub = ctx.appState.substances.find(s => String(s.module) === '2');
    assert.strictEqual(ctx.canSaveEdit('substance', sub.id, '2'), true);
    ctx.setSession('u_admin_sincuota');
    assert.strictEqual(ctx.canSaveEdit('substance', sub.id, '2'), true);
    assert.strictEqual(ctx.canSaveEdit('substance', sub.id, '1'), false);
    assert.strictEqual(ctx.canSaveEdit('substance', sub.id, '3'), false);
    ctx.setSession('u_admin_cuota');
    assert.strictEqual(ctx.canSaveEdit('substance', sub.id, '2'), false);
});
