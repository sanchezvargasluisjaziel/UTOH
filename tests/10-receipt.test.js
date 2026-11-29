'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');

const b64u = obj => Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const base = { f: 'UTOH-2026-M1-123456', e: 'FrioMax S.A.', m: '1', s: 'R-134a', a: '2903.39', q: 5, c: 7150, o: '2026-06-15', y: 2026 };
const imp = (over = {}) => ({ id: 'imp1', module: '1', company: 'FrioMax S.A.', type: 'R-134a', tariff: '2903.39', qty: 5, orderDate: '2026-06-15', fiscalYear: 2026, trackingNumber: 'UTOH-2026-M1-123456', ...over });

test('old payload without st/fd still decodes', () => {
    const ctx = loadApp(DEFAULT_FILES);
    const rec = ctx.decodeReceiptPayload(b64u(base));
    assert.ok(rec);
    assert.strictEqual(rec.folio, base.f);
    assert.strictEqual(rec.status, '');
    assert.strictEqual(rec.fd, '');
});

test('payload with st and fd decodes both', () => {
    const ctx = loadApp(DEFAULT_FILES);
    const rec = ctx.decodeReceiptPayload(b64u({ ...base, st: 'aprobada', fd: 'FD-A1F3-9C0E-77B2-04DD' }));
    assert.strictEqual(rec.status, 'aprobada');
    assert.strictEqual(rec.fd, 'FD-A1F3-9C0E-77B2-04DD');
});

test('malformed fd or unknown st returns null', () => {
    const ctx = loadApp(DEFAULT_FILES);
    assert.strictEqual(ctx.decodeReceiptPayload(b64u({ ...base, fd: 'FD-A1F3-9C0E-77B2' })), null);
    assert.strictEqual(ctx.decodeReceiptPayload(b64u({ ...base, fd: 'FD-a1f3-9c0e-77b2-04dd' })), null);
    assert.strictEqual(ctx.decodeReceiptPayload(b64u({ ...base, st: 'hackeada' })), null);
    assert.strictEqual(ctx.decodeReceiptPayload(b64u({ ...base, st: 5 })), null);
});

test('encode adds st always and fd only when a signature exists', () => {
    const ctx = loadApp(DEFAULT_FILES);
    const dec = i => JSON.parse(Buffer.from(ctx.encodeReceiptPayload(i).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
    const a = dec(imp());
    assert.strictEqual(a.st, 'aprobada');
    assert.strictEqual('fd' in a, false);
    const b = dec(imp({ status: 'anulada', resolution: { short: 'FD-A1F3-9C0E-77B2-04DD' } }));
    assert.strictEqual(b.st, 'anulada');
    assert.strictEqual(b.fd, 'FD-A1F3-9C0E-77B2-04DD');
    assert.ok(ctx.decodeReceiptPayload(ctx.encodeReceiptPayload(imp({ resolution: { short: 'FD-A1F3-9C0E-77B2-04DD' } }))));
});

test('statusBadge labels and escapes', () => {
    const ctx = loadApp(DEFAULT_FILES);
    assert.match(ctx.statusBadge('pendiente'), />Pendiente</);
    assert.match(ctx.statusBadge('aprobada'), /emerald/);
    assert.match(ctx.statusBadge('rechazada'), /red/);
    assert.match(ctx.statusBadge('cancelada'), />Cancelada</);
    assert.match(ctx.statusBadge('anulada'), />Anulada</);
    const evil = ctx.statusBadge('<b>');
    assert.ok(!evil.includes('<b>'));
    assert.match(evil, /&lt;b&gt;/);
});

test('statusBadge escapes reason in title and id in onclick', () => {
    const ctx = loadApp(DEFAULT_FILES);
    const html = ctx.statusBadge('rechazada', { id: 'x"><img>', status: 'rechazada', resolution: { reason: '"><img src=x onerror=1>' } });
    assert.ok(!html.includes('<img'));
    assert.match(html, /title="&quot;&gt;&lt;img/);
});

test('status filter defaults to todos and filters', () => {
    const ctx = loadApp(DEFAULT_FILES);
    ctx.renderAll = () => {};
    const list = [{ status: 'pendiente' }, { status: 'aprobada' }, {}];
    assert.strictEqual(ctx.getStatusFilter('1'), 'todos');
    assert.strictEqual(ctx.applyStatusFilter(list, '1').length, 3);
    ctx.setStatusFilter('1', 'aprobada');
    assert.strictEqual(ctx.applyStatusFilter(list, '1').length, 2);
    ctx.setStatusFilter('1', 'inventado');
    assert.strictEqual(ctx.getStatusFilter('1'), 'todos');
    assert.strictEqual(ctx.countPending(list), 1);
});
