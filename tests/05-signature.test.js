'use strict';
const test = require('node:test');
const assert = require('node:assert');
const nodeCrypto = require('node:crypto');
const { loadApp } = require('./harness');

const sha = s => nodeCrypto.createHash('sha256').update(s).digest('hex');
const base = n => ({ folio: 'SOL-REG-2026-00000' + n, requestId: 'rr' + n, decision: 'aprobada', reason: 'Cumple', username: 'jefe', timestamp: '2026-11-29T10:00:0' + n + 'Z' });
const toRec = (inp, res) => ({ folio: inp.folio, requestId: inp.requestId, decision: inp.decision, reason: inp.reason, by: inp.username, at: inp.timestamp, signature: res.signature, prev: res.prev });

test('shortSignature formats FD-XXXX groups', () => {
    const ctx = loadApp();
    assert.strictEqual(ctx.shortSignature('a1f39c0e77b204dd1122334455667788'), 'FD-A1F3-9C0E-77B2-04DD');
});

test('signRecord chains: second uses first as prev (recomputed by hand)', async () => {
    const ctx = loadApp();
    const a = base(1), b = base(2);
    const r1 = await ctx.signRecord(a);
    const r2 = await ctx.signRecord(b);
    assert.strictEqual(r1.prev, 'GENESIS');
    assert.strictEqual(r1.signature, sha(`${a.folio}|${a.requestId}|${a.decision}|${a.reason}|${a.username}|${a.timestamp}|GENESIS`));
    assert.strictEqual(r2.prev, r1.signature);
    assert.strictEqual(r2.signature, sha(`${b.folio}|${b.requestId}|${b.decision}|${b.reason}|${b.username}|${b.timestamp}|${r1.signature}`));
    assert.strictEqual(ctx.appState.signatureChain.count, 2);
    assert.strictEqual(ctx.appState.signatureChain.last, r2.signature);
    assert.match(r1.short, /^FD-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
});

test('signQueue serializes concurrent calls', async () => {
    const ctx = loadApp();
    const p1 = ctx.signRecord(base(1));
    const p2 = ctx.signRecord(base(2));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(ctx.appState.signatureChain.count, 2);
    assert.strictEqual(r2.prev, r1.signature);
});

test('signRecord rejects without crypto.subtle and queue survives', async () => {
    const ctx = loadApp();
    const real = ctx.crypto;
    ctx.crypto = {};
    await assert.rejects(ctx.signRecord(base(1)), /sin_crypto/);
    ctx.crypto = real;
    const r = await ctx.signRecord(base(2));
    assert.strictEqual(r.prev, 'GENESIS');
    assert.strictEqual(ctx.appState.signatureChain.count, 1);
});

test('nextFolio resets per key', () => {
    const ctx = loadApp();
    const st = { counters: {} };
    assert.strictEqual(ctx.nextFolio(st, 'SOL-IMP-2026-M1'), 'SOL-IMP-2026-M1-000001');
    assert.strictEqual(ctx.nextFolio(st, 'SOL-IMP-2026-M1'), 'SOL-IMP-2026-M1-000002');
    assert.strictEqual(ctx.nextFolio(st, 'SOL-IMP-2027-M1'), 'SOL-IMP-2027-M1-000001');
    assert.strictEqual(st.counters['SOL-IMP-2026-M1'], 2);
});

test('verifyChain ok, detects altered reason and broken link, skips migrated', async () => {
    const ctx = loadApp();
    const ins = [base(1), base(2), base(3)];
    const recs = [];
    for (const i of ins) recs.push(toRec(i, await ctx.signRecord(i)));
    const mig = { folio: 'X', by: 'sistema', at: 'x', reason: 'm', signature: null, migrated: true };
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await ctx.verifyChain([recs[2], mig, recs[0], recs[1]]))), { ok: true });

    const tampered = recs.map(r => ({ ...r }));
    tampered[1].reason = 'Alterado';
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await ctx.verifyChain(tampered))), { ok: false, brokenAt: recs[1].folio });

    assert.deepStrictEqual(JSON.parse(JSON.stringify(await ctx.verifyChain([recs[0], recs[2]]))), { ok: false, brokenAt: recs[2].folio });
});

test('collectSignedRecords gathers from all places', () => {
    const ctx = loadApp();
    const st = {
        registrationRequests: [{ resolution: { folio: 'a' } }, {}],
        imports: [{ resolution: { folio: 'b' }, anulacion: { folio: 'c' } }],
        companies: [{ bajaHistory: [{ folio: 'd' }, { folio: 'e' }] }, {}]
    };
    assert.deepStrictEqual([...ctx.collectSignedRecords(st)].map(r => r.folio), ['a', 'b', 'c', 'd', 'e']);
});
