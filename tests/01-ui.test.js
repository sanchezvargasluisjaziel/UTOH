'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

test('swal uses text', async () => {
    const ctx = loadApp();
    const payload = '<img src=x onerror=alert(1)>';
    await ctx.customAlert('T', payload);
    const call = ctx.__swalCalls.find(c => c.method === 'fire');
    assert.equal(call.args[0].text, payload);
    assert.equal('html' in call.args[0], false);
});

test('confirm resolves boolean', async () => {
    const ctx = loadApp(undefined, { swalResult: { isConfirmed: false } });
    let called = false;
    const r = await ctx.customConfirm('T', 'M', () => { called = true; });
    assert.equal(r, false);
    assert.equal(called, false);
});

test('confirm calls callback and resolves true', async () => {
    const ctx = loadApp();
    let called = false;
    const r = await ctx.customConfirm('T', 'M', () => { called = true; }, { confirmText: 'Sí', danger: true });
    assert.equal(r, true);
    assert.equal(called, true);
    const o = ctx.__swalCalls.find(c => c.method === 'fire').args[0];
    assert.equal(o.confirmButtonText, 'Sí');
    assert.equal(o.confirmButtonColor, '#dc2626');
});

test('askReason requires text', async () => {
    const ctx = loadApp(undefined, { swalResult: { isConfirmed: true, value: '  Cumple  ' } });
    const r = await ctx.askReason('Motivo');
    assert.equal(r, 'Cumple');
    const o = ctx.__swalCalls.find(c => c.method === 'fire').args[0];
    assert.equal(o.input, 'textarea');
    assert.ok(o.inputValidator('   '));
    assert.ok(!o.inputValidator('ok'));

    const ctx2 = loadApp(undefined, { swalResult: { isConfirmed: false } });
    assert.equal(await ctx2.askReason('Motivo'), null);
});

test('askReason with options uses select and Otro textarea', async () => {
    const ctx = loadApp(undefined, { swalResult: { isConfirmed: true, value: 'Otro' } });
    await ctx.askReason('Motivo', { options: ['A', 'B'] });
    const fires = ctx.__swalCalls.filter(c => c.method === 'fire');
    assert.equal(fires[0].args[0].input, 'select');
    assert.deepEqual(Object.values(fires[0].args[0].inputOptions), ['A', 'B', 'Otro']);
    assert.equal(fires[1].args[0].input, 'textarea');

    const ctx2 = loadApp(undefined, { swalResult: { isConfirmed: true, value: 'A' } });
    assert.equal(await ctx2.askReason('Motivo', { options: ['A', 'B'] }), 'A');
});

test('toast uses mixin', () => {
    const ctx = loadApp();
    ctx.showToast('x');
    ctx.showToast('y');
    const mixins = ctx.__swalCalls.filter(c => c.method === 'mixin');
    assert.equal(mixins.length, 1);
    const m = mixins[0].args[0];
    assert.equal(m.toast, true);
    assert.equal(m.position, 'top-end');
    assert.equal(m.timer, 3000);
    assert.equal(ctx.__swalCalls.filter(c => c.method === 'fire').length, 2);
});

test('falls back to native dialogs without Swal', async () => {
    const ctx = loadApp(undefined, { noSwal: true });
    const msgs = [];
    ctx.alert = m => msgs.push(m);
    ctx.confirm = () => true;
    await ctx.customAlert('T', 'M');
    assert.equal(await ctx.customConfirm('T', 'M'), true);
    assert.equal(msgs.length, 1);
});

test('swal never uses title or html (titleText)', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const ctx = loadApp(undefined, { swalResult: { isConfirmed: true, value: 'Otro' } });
    await ctx.customAlert(evil, 'M');
    await ctx.customConfirm(evil, 'M');
    await ctx.askReason(evil, { options: ['A'] });
    await ctx.askReason(evil);
    ctx.showToast(evil);
    const fires = ctx.__swalCalls.filter(c => c.method === 'fire');
    assert.ok(fires.length >= 5);
    for (const f of fires) {
        const o = f.args[0];
        assert.equal('title' in o, false);
        assert.equal('html' in o, false);
        assert.equal(o.titleText, evil);
    }
});
