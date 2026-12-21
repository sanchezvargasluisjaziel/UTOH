'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');
const { formularioDe } = require('./formulario-valido');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const req = (over = {}) => ({
    module: '3', substance: 'Equipos de aire acondicionado tipo Split System', tariff: '8415.10.00.00', qty: 2,
    orderDate: '2026-06-15', arrivalDate: '2026-06-30', productDescription: 'Minisplit 12,000 BTU',
    condition: 'nuevo', itemKind: 'equipo', brand: 'LG', origin: 'Corea del Sur',
    gasSubstanceId: 's4', gasLabel: 'R-22', gasChargeKg: 1.2, form: formularioDe('3'), ...over
});
function setup() {
    const ctx = loadApp(DEFAULT_FILES, { now: NOW });
    ctx.setSession('u_c3'); // climacorp.equipos.sa
    return ctx;
}

test('checkUsedEquipmentRule blocks used with quota gas only', () => {
    const ctx = setup();
    const r22 = ctx.appState.substances.find(s => s.name === 'R-22').id;
    const r410 = ctx.appState.substances.find(s => s.name === 'R-410A').id;
    const r600 = ctx.appState.substances.find(s => s.name.startsWith('R-600a')).id;
    assert.ok(/Art\. 70 del Acuerdo 006-2012/.test(ctx.checkUsedEquipmentRule({ condition: 'usado', gasSubstanceId: r22 })));
    assert.strictEqual(ctx.checkUsedEquipmentRule({ condition: 'usado', gasSubstanceId: r600 }), null);
    assert.strictEqual(ctx.checkUsedEquipmentRule({ condition: 'usado', gasSubstanceId: 'otro' }), null);
    assert.strictEqual(ctx.checkUsedEquipmentRule({ condition: 'nuevo', gasSubstanceId: r22 }), null);
    assert.ok(ctx.checkUsedEquipmentRule({ condition: 'usado', itemKind: 'parte', gasSubstanceId: r410 }));
});

test('gasOptions and regulatedLabel', () => {
    const ctx = setup();
    const opts = ctx.gasOptions();
    assert.ok(opts.find(o => o.label === 'R-22 · sujeta a cuota' && o.module === '1'));
    assert.ok(opts.find(o => o.module === '2'));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(opts[opts.length - 1])), { value: 'otro', label: 'Otro gas no regulado / sin gas', module: null });
    ctx.appState.substances.find(s => s.name === 'R-22').active = false;
    assert.ok(!ctx.gasOptions().some(o => o.label.startsWith('R-22 ·')));
    assert.strictEqual(ctx.regulatedLabel({ gasSubstanceId: 's13' }), 'Regulado · sujeto a cuota');
    assert.strictEqual(ctx.regulatedLabel({ gasSubstanceId: 's33' }), 'Regulado · sin cuota');
    assert.strictEqual(ctx.regulatedLabel({ gasSubstanceId: 'otro' }), 'No regulado');
    assert.strictEqual(ctx.regulatedLabel({ regStatus: 'Regulado (Protocolo Montreal)' }), 'Regulado (Protocolo Montreal)');
    assert.strictEqual(ctx.regulatedLabel({ contained: 'R-410A' }), 'R-410A');
});

test('submitImportRequest blocks used + quota gas and creates nothing', async () => {
    const ctx = setup();
    const before = ctx.appState.imports.length;
    const r = await ctx.submitImportRequest(req({ condition: 'usado' }));
    assert.strictEqual(r.ok, false);
    assert.ok(/Art\. 70/.test(r.error));
    assert.strictEqual(ctx.appState.imports.length, before);
});

test('submitImportRequest stores whitelisted fields; used with non-quota gas ok', async () => {
    const ctx = setup();
    const r = await ctx.submitImportRequest(req({ condition: 'usado', gasSubstanceId: 's33', gasLabel: 'R-600a (Isobutano)', evil: 'x', status: 'aprobada' }));
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.imp.status, 'pendiente');
    assert.strictEqual(r.imp.evil, undefined);
    assert.strictEqual(r.imp.condition, 'usado');
    assert.strictEqual(r.imp.brand, 'LG');
    assert.strictEqual(r.imp.contained, 'R-600a (Isobutano)');
    assert.strictEqual(r.imp.regStatus, 'Regulado · sin cuota');
    const o = await ctx.submitImportRequest(req({ condition: 'usado', gasSubstanceId: 'otro', gasLabel: 'Sin gas', gasChargeKg: null }));
    assert.strictEqual(o.ok, true, o.error);
    assert.strictEqual(o.imp.gasChargeKg, null);
    assert.strictEqual(o.imp.regStatus, 'No regulado');
});

test('submitImportRequest validates module 3 fields', async () => {
    const ctx = setup();
    const bad = over => ctx.submitImportRequest(req(over));
    assert.strictEqual((await bad({ condition: 'roto' })).ok, false);
    assert.strictEqual((await bad({ itemKind: 'x' })).ok, false);
    assert.strictEqual((await bad({ brand: '  ' })).ok, false);
    assert.strictEqual((await bad({ origin: '' })).ok, false);
    assert.strictEqual((await bad({ brand: 'a'.repeat(101) })).ok, false);
    assert.strictEqual((await bad({ gasSubstanceId: '' })).ok, false);
    assert.strictEqual((await bad({ gasSubstanceId: 's999' })).ok, false);
    assert.strictEqual((await bad({ gasSubstanceId: 'otro', gasLabel: '' })).ok, false);
    assert.strictEqual((await bad({ gasChargeKg: 0 })).ok, false);
    assert.strictEqual((await bad({ gasChargeKg: 10001 })).ok, false);
    assert.strictEqual(ctx.appState.imports.filter(i => i.status === 'pendiente').length, 0);
});

test('migrated imp4 counts as nuevo', () => {
    const ctx = setup();
    const imp4 = ctx.appState.imports.find(i => i.id === 'imp4');
    assert.ok(imp4);
    assert.ok(!imp4.condition || imp4.condition === 'nuevo');
    assert.strictEqual(ctx.equipmentCondition(imp4), 'nuevo');
});
