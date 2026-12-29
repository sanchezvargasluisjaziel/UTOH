'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');

const FILES = DEFAULT_FILES;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

const data = (over = {}) => ({
    name: 'Frio Nuevo S.A.', rtn: '08011999123456', legalRep: 'Ana Perez', email: 'Ana@FrioNuevo.com',
    phone: '9999-0000', address: 'Tegucigalpa', password: 'Clave1234567', modules: ['1'], ...over
});
const asJefe = ctx => ctx.setSession('u_jefe');

test('register with one module creates 1 request with 5 day expiry; folios are consecutive', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const r = await ctx.submitRegistration(data());
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.requests.length, 1);
    const n0 = Number(r.requests[0].folio.split('-')[3]);
    assert.ok(/^SOL-REG-2026-\d{6}$/.test(r.requests[0].folio));
    const otra = await ctx.submitRegistration(data({ name: 'Otra Empresa', rtn: '08012000000002', email: 'otra@x.com', modules: ['2'] }));
    assert.strictEqual(otra.requests[0].folio, `SOL-REG-2026-${String(n0 + 1).padStart(6, '0')}`);
    assert.strictEqual(r.requests[0].expiresAt, new Date(NOW + 5 * DAY).toISOString());
    assert.strictEqual(r.company.status, 'pendiente');
    assert.strictEqual(r.company.rtn, '0801-1999-123456');
    assert.strictEqual(r.company.email, 'ana@frionuevo.com');
    const u = ctx.appState.users.find(x => x.companyId === r.company.id);
    assert.strictEqual(u.active, false);
    assert.strictEqual(u.role, 'empresa');
    assert.strictEqual(u.username, 'frio.nuevo.sa');
    assert.notStrictEqual(u.passwordHash, 'Clave1234567');
    assert.strictEqual(u.passwordHash, await ctx.hashPassword('Clave1234567', u.salt));
});

test('register validations: duplicate RTN, short password, missing fields, baja', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const active = ctx.appState.companies.find(c => c.status === 'activa' && c.rtn);
    const dup = await ctx.submitRegistration(data({ rtn: active.rtn }));
    assert.strictEqual(dup.ok, false);
    assert.strictEqual(((await ctx.submitRegistration(data({ password: 'corta' })))).ok, false);
    assert.strictEqual(((await ctx.submitRegistration(data({ password: 'Clave-12345' })))).error, 'La contraseña debe tener entre 12 y 128 caracteres.');
    assert.strictEqual(((await ctx.submitRegistration(data({ password: 'x'.repeat(129) })))).ok, false);
    assert.strictEqual(((await ctx.submitRegistration(data({ email: 'sin-formato' })))).ok, false);
    assert.strictEqual(((await ctx.submitRegistration(data({ phone: '' })))).ok, false);
    assert.strictEqual(((await ctx.submitRegistration(data({ modules: [] })))).ok, false);
    ctx.appState.companies.push({ id: 'c_baja', name: 'Baja SA', rtn: '0801-2000-000001', email: 'baja@x.com', status: 'baja' });
    const b = await ctx.submitRegistration(data({ name: 'Otra', rtn: '08012000000001', email: 'otra@x.com' }));
    assert.strictEqual(b.ok, false);
});

test('register accepts exactly one module: more than one is rejected without writing anything', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const empresas = ctx.appState.companies.length;
    const solicitudes = ctx.appState.registrationRequests.length;
    for (const modules of [['1', '2'], ['1', '2', '3'], ['3', '9']]) {
        const r = await ctx.submitRegistration(data({ modules }));
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.error, 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.');
    }
    const vacio = await ctx.submitRegistration(data({ modules: [] }));
    assert.strictEqual(vacio.error, 'Elige un apartado.');
    assert.strictEqual(ctx.appState.companies.length, empresas);
    assert.strictEqual(ctx.appState.registrationRequests.length, solicitudes);
    // El mismo apartado repetido cuenta como uno.
    assert.strictEqual((await ctx.submitRegistration(data({ modules: ['2', '2'] }))).ok, true);
});

test('company in baja gets the baja message', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const first = await ctx.submitRegistration(data());
    first.company.status = 'baja';
    const r = await ctx.submitRegistration(data());
    assert.strictEqual(r.ok, false);
    assert.ok(/baja/.test(r.error));
});

test('sin_registro company is reused keeping its id', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const first = await ctx.submitRegistration(data());
    asJefe(ctx);
    for (const rq of first.requests) {
        assert.strictEqual(((await ctx.resolveRegistration(rq.id, 'rechazada', 'No cumple'))).ok, true);
    }
    assert.strictEqual(first.company.status, 'sin_registro');
    const again = await ctx.submitRegistration(data({ name: 'Frio Nuevo SA', password: 'OtraClave9999', modules: ['3'] }));
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.company.id, first.company.id);
    assert.strictEqual(again.company.status, 'pendiente');
    assert.strictEqual(ctx.appState.companies.filter(c => c.rtn === '0801-1999-123456').length, 1);
    const users = ctx.appState.users.filter(x => x.companyId === first.company.id);
    assert.strictEqual(users.length, 1);
    assert.strictEqual(users[0].passwordHash, await ctx.hashPassword('OtraClave9999', users[0].salt));
});

test('resolve requires reason, role and pending status', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const r = await ctx.submitRegistration(data({ modules: ['1'] }));
    const id = r.requests[0].id;
    asJefe(ctx);
    assert.strictEqual(((await ctx.resolveRegistration(id, 'aprobada', '   '))).ok, false);
    ctx.setSession('u_admin_cuota');
    assert.strictEqual(((await ctx.resolveRegistration(id, 'aprobada', 'ok'))).ok, false);
    await ctx.logout();
    assert.strictEqual(((await ctx.resolveRegistration(id, 'aprobada', 'ok'))).ok, false);
});

test('approve activates company and user and stores signed resolution', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const r = await ctx.submitRegistration(data({ modules: ['2'] }));
    asJefe(ctx);
    const res = await ctx.resolveRegistration(r.requests[0].id, 'aprobada', ' Cumple requisitos ');
    assert.strictEqual(res.ok, true);
    const rq = ctx.appState.registrationRequests.find(x => x.id === r.requests[0].id);
    assert.strictEqual(rq.status, 'aprobada');
    assert.strictEqual(rq.resolution.reason, 'Cumple requisitos');
    assert.strictEqual(rq.resolution.by, 'jefe');
    assert.strictEqual(rq.resolution.prev, 'GENESIS');
    assert.ok(/^[0-9a-f]{64}$/.test(rq.resolution.signature));
    assert.strictEqual(rq.resolution.folio, rq.folio);
    assert.strictEqual(((await ctx.verifyChain(ctx.collectSignedRecords(ctx.appState)))).ok, true);
    assert.strictEqual(r.company.status, 'activa');
    assert.strictEqual(ctx.appState.users.find(u => u.companyId === r.company.id).active, true);
    assert.deepStrictEqual(Array.from(ctx.approvedModules(r.company.id)), ['2']);
    assert.strictEqual(rq._resolving, undefined);
    assert.strictEqual(((await ctx.resolveRegistration(rq.id, 'rechazada', 'x'))).ok, false);
});

test('resolve twice is rejected', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const r = await ctx.submitRegistration(data({ modules: ['1'] }));
    asJefe(ctx);
    const id = r.requests[0].id;
    const [a, b] = await Promise.all([
        ctx.resolveRegistration(id, 'aprobada', 'uno'),
        ctx.resolveRegistration(id, 'aprobada', 'dos')
    ]);
    assert.deepStrictEqual([a.ok, b.ok].sort(), [false, true]);
    assert.strictEqual(ctx.appState.signatureChain.count, 1);
});

test('expire marks vencida, sin_registro and is idempotent', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const r = await ctx.submitRegistration(data());
    const created = Date.parse(r.requests[0].createdAt);
    // Aunque haya una sesión abierta, el vencimiento lo registra el Sistema
    ctx.setSession(ctx.appState.users.find(u => u.role === 'jefe').id);
    assert.strictEqual(await ctx.expireRegistrationRequests(created + 5 * DAY - 1), 0);
    assert.strictEqual(await ctx.expireRegistrationRequests(created + 5 * DAY + 1), 1);
    assert.strictEqual(await ctx.expireRegistrationRequests(created + 6 * DAY), 0);
    assert.strictEqual(ctx.appState.registrationRequests.filter(x => x.status === 'vencida').length, 1);
    assert.strictEqual(r.company.status, 'sin_registro');
    assert.strictEqual(ctx.appState.users.find(u => u.companyId === r.company.id).active, false);
    assert.ok(ctx.appState.auditLogs.some(a => a.kind === 'vencimiento' && a.companyId === r.company.id));
    assert.ok(ctx.appState.auditLogs.filter(a => a.kind === 'vencimiento').every(a => a.user === 'Sistema'));
});

test('cancel, additional module and pending count', async () => {
    const ctx = loadApp(FILES, { now: NOW });
    const r = await ctx.submitRegistration(data({ modules: ['1'] }));
    const jefe = ctx.appState.users.find(u => u.role === 'jefe');
    const a1 = ctx.appState.users.find(u => u.role === 'admin1');
    const a2 = ctx.appState.users.find(u => u.role === 'admin2');
    // Primero le toca al encargado; al jefe le cuenta cuando ya tiene su revisión.
    assert.strictEqual(ctx.pendingRequestsCount(jefe), 0);
    assert.strictEqual(ctx.pendingRequestsCount(a1), 1);
    assert.strictEqual(ctx.pendingRequestsCount(a2), 0);
    assert.strictEqual(ctx.pendingRequestsCount(ctx.appState.users.find(u => u.role === 'ing')), 0);
    asJefe(ctx);
    await ctx.resolveRegistration(r.requests[0].id, 'aprobada', 'ok');
    const emp = ctx.appState.users.find(u => u.companyId === r.company.id);
    ctx.setSession(emp.id);
    // Ya registrada, solicitar otro apartado sigue igual.
    assert.strictEqual((await ctx.requestAdditionalModule(r.company.id, '2')).ok, true);
    assert.strictEqual(ctx.pendingRequestsCount(jefe), 0);
    assert.strictEqual(ctx.pendingRequestsCount(a2), 1);
    ctx.setSession(a2.id);
    const pendiente = ctx.appState.registrationRequests.find(x => x.companyId === r.company.id && x.module === '2');
    assert.strictEqual((await ctx.reviewRequest('registro', pendiente.id, 'recomendada')).ok, true);
    assert.strictEqual(ctx.pendingRequestsCount(jefe), 1);
    assert.strictEqual(ctx.pendingRequestsCount(a2), 0);
    ctx.setSession(emp.id);
    assert.strictEqual((await ctx.requestAdditionalModule(r.company.id, '1')).ok, false); // ya aprobado
    assert.strictEqual((await ctx.requestAdditionalModule(r.company.id, '2')).ok, false); // pendiente
    const add = await ctx.requestAdditionalModule(r.company.id, '3');
    assert.strictEqual(add.ok, true);
    const rq3 = ctx.appState.registrationRequests.find(x => x.companyId === r.company.id && x.module === '3');
    assert.strictEqual((await ctx.cancelRegistrationRequest(rq3.id)).ok, true);
    assert.strictEqual(rq3.status, 'cancelada');
    assert.strictEqual(r.company.status, 'activa');
});
