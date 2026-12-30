'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');
const { formularioDe } = require('./formulario-valido');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const HOUR = 3600000, DAY = 24 * HOUR;
const imp1 = (over = {}) => ({ module: '1', substance: 'R-134a', tariff: '2903.39', qty: 100, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe('1', 100), ...over });

async function setup() {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    await ctx.submitRegistration({ name: 'Frio Nuevo S.A.', rtn: '08011999123456', legalRep: 'Ana', email: 'a@x.com', phone: '1', address: 'TGU', password: 'Clave1234567', modules: ['1'] });
    await ctx.submitRegistration({ name: 'Equipos Sur S.A.', rtn: '08011999654321', legalRep: 'Luis', email: 'l@x.com', phone: '2', address: 'SPS', password: 'Clave1234567', modules: ['3'] });
    ctx.setSession('u_c1');
    assert.strictEqual((await ctx.submitImportRequest(imp1())).ok, true);
    return ctx;
}
const user = (ctx, name) => ctx.appState.users.find(u => u.username === name);

test('listInboxItems scopes by role and filters', async () => {
    const ctx = await setup();
    const jefe = user(ctx, 'jefe');
    const all = ctx.listInboxItems(jefe, { status: 'pendiente' });
    assert.strictEqual(all.filter(i => i.kind === 'registro').length, 2);
    assert.ok(all.some(i => i.kind === 'importacion' && i.companyName === 'FrioMax S.A.'));
    assert.ok(all.every(i => i.status === 'pendiente'));
    assert.ok(ctx.listInboxItems(jefe, { kind: 'registro', module: '3' }).some(i => i.companyName === 'Equipos Sur S.A.'));
    const a1 = ctx.listInboxItems(user(ctx, 'admin.cuota'), { status: 'pendiente' });
    assert.ok(a1.length >= 2 && a1.every(i => i.module === '1'));
    assert.strictEqual(ctx.listInboxItems(user(ctx, 'ing.sistemas'), {}).length, 0);
    assert.strictEqual(ctx.listInboxItems(user(ctx, 'friomax.sa'), {}).length, 0);
    assert.ok(ctx.listInboxItems(jefe, { status: 'aprobada', kind: 'registro' }).every(i => i.status === 'aprobada' && i.remainingMs === undefined));
    const reg = all.find(i => i.kind === 'registro');
    assert.ok(reg.remainingMs > 0 && reg.remainingMs <= 5 * DAY);
});

test('formatRemaining', () => {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    assert.strictEqual(ctx.formatRemaining(3 * DAY + 4 * HOUR + 5000), '3 d 4 h');
    assert.strictEqual(ctx.formatRemaining(30 * 60000), 'menos de 1 h');
    assert.strictEqual(ctx.formatRemaining(0), 'vencida');
    assert.strictEqual(ctx.formatRemaining(-5), 'vencida');
});

test('importRuleChecks reflects approval; quotaImpact only for mod 1', async () => {
    const ctx = await setup();
    const imp = ctx.appState.imports.find(i => i.status === 'pendiente');
    let checks = ctx.importRuleChecks(imp);
    assert.ok(checks.every(c => c.ok), JSON.stringify(checks));
    assert.ok(checks.some(c => /Cuota/.test(c.label)));
    imp.qty = 100000;
    checks = ctx.importRuleChecks(imp);
    assert.strictEqual(checks.find(c => /Cuota/.test(c.label)).ok, false);
    const q = ctx.quotaImpact(Object.assign({}, imp, { qty: 100 }));
    assert.strictEqual(q.before.usedTM, 0);
    assert.strictEqual(q.after.usedTM, 100);
    assert.strictEqual(q.before.remTM - q.after.remTM, 100);
    assert.strictEqual(ctx.quotaImpact({ module: '2' }), null);
    // equipo usado con gas sujeto a cuota falla la regla
    const eq = { module: '3', companyId: imp.companyId, company: imp.company, condition: 'usado', gasSubstanceId: 's4' };
    const r22 = ctx.appState.substances.find(s => s.name === 'R-22').id;
    eq.gasSubstanceId = r22;
    assert.strictEqual(ctx.importRuleChecks(eq).find(c => /Art\. 70|usados/.test(c.label)).ok, false);
});

test('loginNotices: jefe pending count and empresa resolutions since last login', async () => {
    const ctx = await setup();
    ctx.setSession('u_jefe');
    const n = ctx.loginNotices(user(ctx, 'jefe'), null);
    const { porRevisar } = ctx.pendingBySteps(user(ctx, 'jefe'));
    assert.ok(porRevisar >= 3);
    assert.deepStrictEqual(Array.from(n, x => x.msg), [`Hay ${porRevisar} solicitudes en revisión de los encargados`]);
    const imp = ctx.appState.imports.find(i => i.status === 'pendiente');
    const res = await ctx.resolveImportRequest(imp.id, 'rechazada', 'Datos incompletos');
    assert.strictEqual(res.ok, true);
    const emp = user(ctx, 'friomax.sa');
    const since = new Date(ctx.Date.now() - 1000).toISOString();
    const notices = ctx.loginNotices(emp, since);
    const mine = notices.find(x => x.msg.includes(imp.requestFolio));
    assert.ok(mine && mine.icon === 'error' && /rechazada/.test(mine.msg));
    assert.ok(notices.length <= 4);
    assert.strictEqual(ctx.loginNotices(emp, '2999-01-01T00:00:00.000Z').length, 0);
});

const resolved = (id, n) => ({ id, folio: 'F' + n, companyId: 'c', status: 'aprobada', resolution: { decision: 'aprobada', at: new Date(Date.UTC(2026, 10, n)).toISOString() } });

test('loginNotices caps at 3 (most recent first) plus a summary and skips migrated resolutions', async () => {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    const emp = { id: 'ux', role: 'empresa', companyId: 'cx' };
    ctx.appState.registrationRequests = [1, 2, 3, 4, 5].map(n => ({ ...resolved('r' + n, n), companyId: 'cx' }));
    ctx.appState.imports = [];
    const n = ctx.loginNotices(emp, null);
    assert.strictEqual(n.length, 4);
    assert.deepStrictEqual(Array.from(n.slice(0, 3), x => x.msg), ['Solicitud de registro aprobada · F5', 'Solicitud de registro aprobada · F4', 'Solicitud de registro aprobada · F3']);
    assert.strictEqual(n[3].msg, 'y 2 más');
    // migradas: ni aviso
    ctx.appState.registrationRequests = [{ ...resolved('m1', 1), companyId: 'cx', migrated: true, resolution: { by: 'sistema', at: '2026-11-01T00:00:00.000Z', signature: null } }];
    ctx.appState.imports = [{ id: 'mi', requestFolio: 'I1', companyId: 'cx', status: 'aprobada', migrated: true, resolution: { by: 'sistema', at: '2026-11-01T00:00:00.000Z', signature: null } }];
    assert.strictEqual(ctx.loginNotices(emp, null).length, 0);
});

test('loginNotices en el sistema conectado: sin acceso anterior solo los últimos 7 días, y al volver a entrar solo lo nuevo', () => {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    ctx.elegirDatos('api');
    const emp = { id: 'ux', role: 'empresa', companyId: 'cx' };
    const at = iso => ({ decision: 'aprobada', at: iso, short: 'FD-X', migrated: false });
    ctx.appState.registrationRequests = [];
    ctx.appState.imports = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-28', '2026-11-29', '2026-11-30']
        .map((d, n) => ({ id: 'i' + n, requestFolio: 'SOL-' + d, companyId: 'cx', status: 'aprobada', resolution: at(d + 'T10:00:00.000Z') }));
    ctx.previousLoginAt = undefined;
    const primera = ctx.notifyOnLogin(emp);
    assert.deepStrictEqual(Array.from(primera, x => x.msg), ['Solicitud de importación aprobada · SOL-2026-11-30', 'Solicitud de importación aprobada · SOL-2026-11-29', 'Solicitud de importación aprobada · SOL-2026-11-28']);
    // al entrar otra vez en la misma pestaña no se repiten
    assert.strictEqual(ctx.notifyOnLogin(emp).length, 0);
    ctx.appState.imports.push({ id: 'nueva', requestFolio: 'SOL-NUEVA', companyId: 'cx', status: 'rechazada', resolution: { ...at('2026-12-01T11:00:00.000Z'), decision: 'rechazada' } });
    const tercera = ctx.notifyOnLogin(emp);
    assert.deepStrictEqual(Array.from(tercera, x => x.msg), ['Solicitud de importación rechazada · SOL-NUEVA']);
    // la demostración conserva todo el historial cuando no hay acceso anterior
    ctx.elegirDatos('demo');
    assert.strictEqual(ctx.loginNotices(emp, null).length, 4);
});

test('inbox filter is reset on login and demo switch', async () => {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    ctx.appState.inboxFilter = { module: '3', status: 'todas' };
    await ctx.login('admin.cuota', 'Demo2026!');
    assert.strictEqual(ctx.appState.inboxFilter, undefined);
    ctx.appState.inboxFilter = { module: '3', status: 'todas' };
    assert.strictEqual(await ctx.switchDemoUser(user(ctx, 'jefe').id), true);
    assert.strictEqual(ctx.appState.inboxFilter, undefined);
    assert.strictEqual(ctx.listInboxItems(ctx.appState.users.find(u => u.username === 'admin.cuota'), { module: '3' }).length, 0);
});

test('resolutionBlock muestra la firma corta aunque la resolución no traiga la firma completa (modo API)', () => {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    const api = ctx.resolutionBlock({ decision: 'aprobada', reason: 'Cumple', by: 'jefe', at: '2026-12-01T12:00:00.000Z', short: 'FD-AB12-CD34-EF56-7890', migrated: false });
    assert.match(api, /Firma FD-AB12-CD34-EF56-7890/);
    assert.doesNotMatch(api, /sin firma/);
    const demo = ctx.resolutionBlock({ decision: 'rechazada', reason: 'x', by: 'jefe', at: '2026-12-01T12:00:00.000Z', signature: 'abc', short: 'FD-0000-1111-2222-3333' });
    assert.match(demo, /Firma FD-0000-1111-2222-3333/);
    const migrada = ctx.resolutionBlock({ decision: 'aprobada', reason: 'x', by: 'sistema', at: '2026-01-01T00:00:00.000Z', short: 'FD-X', migrated: true });
    assert.match(migrada, /Registro migrado de la versión anterior \(sin firma\)/);
    const sinFirma = ctx.resolutionBlock({ decision: 'aprobada', reason: 'x', by: 'sistema', at: '2026-01-01T00:00:00.000Z' });
    assert.match(sinFirma, /sin firma/);
    assert.doesNotMatch(sinFirma, /Firma undefined/);
});
