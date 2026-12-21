'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');
const { formularioDe } = require('./formulario-valido');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const req = (over = {}) => ({
    module: '1', substance: 'R-134a', tariff: '2903.39', qty: 100,
    orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe(over.module || '1', over.qty || 100), ...over
});
function setup() {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    ctx.setSession('u_c1'); // friomax.sa
    return ctx;
}
const bal = ctx => ctx.getQuotaBalance('FrioMax S.A.', 'R-134a', 2026);

test('pending does not reduce usedTM but reduces availTM', async () => {
    const ctx = setup();
    assert.strictEqual((await ctx.submitImportRequest(req({ qty: 100 }))).ok, true);
    const b = bal(ctx);
    assert.strictEqual(b.usedTM, 0);
    assert.strictEqual(b.pendingTM, 100);
    assert.strictEqual(b.remTM, 450);
    assert.strictEqual(b.availTM, 350);
});

test('rejected, canceled and annulled count nowhere; excludeImportId excludes', async () => {
    const ctx = setup();
    const imp = (await ctx.submitImportRequest(req({ qty: 100 }))).imp;
    assert.strictEqual(ctx.getQuotaBalance('FrioMax S.A.', 'R-134a', 2026, imp.id).pendingTM, 0);
    imp.status = 'rechazada';
    let b = bal(ctx);
    assert.deepStrictEqual([b.usedTM, b.pendingTM], [0, 0]);
    imp.status = 'aprobada';
    assert.strictEqual(bal(ctx).usedTM, 100);
    imp.status = 'anulada';
    b = bal(ctx);
    assert.deepStrictEqual([b.usedTM, b.pendingTM], [0, 0]);
    imp.status = 'cancelada';
    b = bal(ctx);
    assert.deepStrictEqual([b.usedTM, b.pendingTM], [0, 0]);
});

test('pending counts against quota', async () => {
    const ctx = setup();
    ctx.appState.quotas.find(q => q.substance === 'R-134a').limit = 500;
    assert.strictEqual((await ctx.submitImportRequest(req({ qty: 400 }))).ok, true);
    const bad = await ctx.submitImportRequest(req({ qty: 200 }));
    assert.strictEqual(bad.ok, false);
    assert.ok(/supera la cuota/.test(bad.error));
    assert.strictEqual((await ctx.submitImportRequest(req({ qty: 100 }))).ok, true);
    // la cuota no baja de lo comprometido
    assert.ok(ctx.validateQuotaData({ company: 'FrioMax S.A.', substance: 'R-134a', year: 2026, limit: 450 }));
    assert.strictEqual(ctx.validateQuotaData({ company: 'FrioMax S.A.', substance: 'R-134a', year: 2026, limit: 500 }), null);
});

test('approve revalidates against approved only; reject creates no tracking', async () => {
    const ctx = setup();
    ctx.appState.quotas.find(q => q.substance === 'R-134a').limit = 500;
    const a = (await ctx.submitImportRequest(req({ qty: 300 }))).imp;
    const b = (await ctx.submitImportRequest(req({ qty: 200 }))).imp;
    ctx.setSession('u_jefe');
    assert.strictEqual(((await ctx.resolveImportRequest(a.id, 'aprobada', 'Cumple'))).ok, true);
    assert.ok(/^UTOH-2026-M1-\d{6}$/.test(a.trackingNumber));
    assert.ok(a.authCode);
    assert.strictEqual(a.validUntil, '2026-07-30');
    assert.strictEqual(a.deliveredToCompany, true);
    assert.strictEqual(a.resolution.folio, a.requestFolio);
    assert.strictEqual(a.resolution.by, 'jefe');
    assert.ok(/^FD-/.test(a.resolution.short));
    // la cuota baja entre tanto: aprobar b ya no cabe
    ctx.appState.quotas.find(q => q.substance === 'R-134a').limit = 350;
    const r = await ctx.resolveImportRequest(b.id, 'aprobada', 'Ok');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(b.status, 'pendiente');
    const rej = await ctx.resolveImportRequest(b.id, 'rechazada', 'No hay cuota');
    assert.strictEqual(rej.ok, true);
    assert.strictEqual(b.status, 'rechazada');
    assert.strictEqual(b.trackingNumber, undefined);
    assert.strictEqual(b.authCode, undefined);
    assert.strictEqual(b.resolution.decision, 'rechazada');
});

test('resolve twice is rejected and needs reason and permission', async () => {
    const ctx = setup();
    const imp = (await ctx.submitImportRequest(req({ qty: 10 }))).imp;
    assert.strictEqual(((await ctx.resolveImportRequest(imp.id, 'aprobada', 'x'))).ok, false); // empresa
    ctx.setSession('u_jefe');
    assert.strictEqual(((await ctx.resolveImportRequest(imp.id, 'aprobada', '  '))).ok, false);
    const [r1, r2] = await Promise.all([
        ctx.resolveImportRequest(imp.id, 'aprobada', 'Ok'),
        ctx.resolveImportRequest(imp.id, 'aprobada', 'Ok')
    ]);
    assert.deepStrictEqual([r1.ok, r2.ok].sort(), [false, true]);
    assert.strictEqual(ctx.appState.signatureChain.count, 1);
    assert.strictEqual(Object.keys(imp).includes('_resolving'), false);
});

test('authorizationValidity', () => {
    const ctx = setup();
    assert.strictEqual(ctx.authorizationValidity({ module: '1', fiscalYear: 2026, orderDate: '2026-12-01', arrivalDate: '2026-12-20' }), '2026-12-31');
    assert.strictEqual(ctx.authorizationValidity({ module: '2', fiscalYear: 2026, orderDate: '2026-12-01', arrivalDate: '2026-12-20' }), '2027-01-19');
    assert.strictEqual(ctx.authorizationValidity({ module: '2', fiscalYear: 2026, orderDate: '2026-12-01' }), '2026-12-31');
});

test('company without module 2 approved cannot request there', async () => {
    const ctx = setup();
    const r = await ctx.submitImportRequest(req({ module: '2', substance: 'R-600a (Isobutano)' }));
    assert.strictEqual(r.ok, false);
    ctx.setSession('u_jefe');
    assert.strictEqual((await ctx.submitImportRequest(req())).ok, false);
});

test('submit shape and folio', async () => {
    const ctx = setup();
    const i = (await ctx.submitImportRequest(req())).imp;
    assert.strictEqual(i.status, 'pendiente');
    assert.strictEqual(i.companyId, 'c1');
    assert.strictEqual(i.company, 'FrioMax S.A.');
    assert.strictEqual(i.type, 'R-134a');
    assert.ok(/^SOL-IMP-2026-M1-\d{6}$/.test(i.requestFolio));
    assert.strictEqual(i.trackingNumber, undefined);
    assert.strictEqual(i.authCode, undefined);
    assert.strictEqual(ctx.appState.imports[0], i);
});

test('cancel only pending; annul only approved with reason', async () => {
    const ctx = setup();
    const i = (await ctx.submitImportRequest(req({ qty: 10 }))).imp;
    const j = (await ctx.submitImportRequest(req({ qty: 10 }))).imp;
    assert.strictEqual((await ctx.cancelImportRequest(i.id)).ok, true);
    assert.strictEqual(i.status, 'cancelada');
    assert.strictEqual((await ctx.cancelImportRequest(i.id)).ok, false);
    ctx.setSession('u_jefe');
    await ctx.resolveImportRequest(j.id, 'aprobada', 'Ok');
    ctx.setSession('u_c1');
    assert.strictEqual((await ctx.cancelImportRequest(j.id)).ok, false);
    ctx.setSession('u_jefe');
    assert.strictEqual(((await ctx.annulImport(j.id, '  '))).ok, false);
    assert.strictEqual(((await ctx.annulImport(i.id, 'x'))).ok, false);
    const a = await ctx.annulImport(j.id, 'Error de captura');
    assert.strictEqual(a.ok, true);
    assert.strictEqual(j.status, 'anulada');
    assert.strictEqual(j.anulacion.decision, 'anulada');
    assert.strictEqual(j.anulacion.folio, j.requestFolio);
    assert.strictEqual(ctx.collectSignedRecords(ctx.appState).filter(r => r.signature).length >= 2, true);
});

// Decisión 2.8 A, también en la demostración: al aprobar se guarda el tCO2 (y el PCG aplicado) de la
// importación; corregir después el PCG de la sustancia no mueve el saldo de lo aprobado.
test('approval stores tco2 and pcgAplicado; changing the PCG afterwards keeps the approved balance', async () => {
    const ctx = setup();
    const imp = (await ctx.submitImportRequest(req({ qty: 100 }))).imp;
    assert.strictEqual(imp.tco2, undefined);
    ctx.setSession('u_jefe');
    assert.strictEqual((await ctx.resolveImportRequest(imp.id, 'aprobada', 'Cumple')).ok, true);
    const gwp = ctx.getGwp('R-134a');
    assert.strictEqual(imp.pcgAplicado, gwp);
    assert.strictEqual(imp.tco2, ctx.round2(100 * gwp));
    const antes = bal(ctx);
    assert.strictEqual(antes.usedCO2, imp.tco2);
    ctx.appState.substances.find(s => s.name === 'R-134a' && String(s.module) === '1').gwp = gwp + 1000;
    const despues = bal(ctx);
    assert.strictEqual(despues.usedCO2, antes.usedCO2);
    assert.strictEqual(despues.usedTM, antes.usedTM);
    // El comprobante y los reportes leen el mismo valor guardado.
    assert.strictEqual(ctx.calcImpCO2(imp), imp.tco2);
    // Lo pendiente sigue al PCG vigente.
    ctx.setSession('u_c1');
    assert.strictEqual((await ctx.submitImportRequest(req({ qty: 10 }))).ok, true);
    assert.strictEqual(bal(ctx).pendingCO2, ctx.round2(10 * (gwp + 1000)));
});

test('a rejected request stores no tco2', async () => {
    const ctx = setup();
    const imp = (await ctx.submitImportRequest(req({ qty: 5 }))).imp;
    ctx.setSession('u_jefe');
    assert.strictEqual((await ctx.resolveImportRequest(imp.id, 'rechazada', 'No cumple')).ok, true);
    assert.strictEqual(imp.tco2, undefined);
    assert.strictEqual(imp.pcgAplicado, undefined);
});

// 0.1135 TM (diez cilindros de 11.35 kg) × 1430 = 162.305: redondear cada una dejaba fuera a la última por 0.01.
test('tres solicitudes que suman justo la cuota se envían y se aprueban todas', async () => {
    const ctx = setup();
    ctx.appState.quotas.find(q => q.company === 'FrioMax S.A.' && q.substance === 'R-134a' && Number(q.year) === 2026).limit = 1;
    const enKilos = qty => {
        const form = formularioDe('1', 1);
        return req({ qty, form: { ...form, envases: [{ tipo: 'cilindro', descripcion: null, cantidad: 1, pesoKg: Math.round(qty * 100000) / 100 }] } });
    };
    const ids = [];
    for (const qty of [0.1135, 0.773, 0.1135]) {
        const r = await ctx.submitImportRequest(enKilos(qty));
        assert.strictEqual(r.ok, true, r.error);
        ids.push(r.imp.id);
    }
    assert.match((await ctx.submitImportRequest(enKilos(0.00001))).error, /supera la cuota restante/);
    ctx.setSession('u_jefe');
    for (const id of [ids[0], ids[2], ids[1]]) {
        const r = await ctx.resolveImportRequest(id, 'aprobada', 'Cumple');
        assert.strictEqual(r.ok, true, r.error);
    }
    const b = bal(ctx);
    assert.deepStrictEqual([b.usedTM, b.remTM, b.usedCO2, b.remCO2], [1, 0, 1430, 0]);
});
