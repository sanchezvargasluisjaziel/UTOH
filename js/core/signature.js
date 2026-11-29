/* Firma digital encadenada (SHA-256) de resoluciones. Una sola cadena global; demo sin seguridad real. */

window.signQueue = Promise.resolve();

async function sigSha256Hex(text) {
    if (!window.crypto || !window.crypto.subtle) throw new Error('sin_crypto');
    const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function sigPayload(r, prev) {
    return `${r.folio}|${r.requestId}|${r.decision}|${r.reason}|${r.username}|${r.timestamp}|${prev}`;
}

// 'a1f39c0e77b204dd...' -> 'FD-A1F3-9C0E-77B2-04DD'
window.shortSignature = function(hex) {
    const h = String(hex || '').slice(0, 16).toUpperCase();
    return 'FD-' + (h.match(/.{1,4}/g) || []).join('-');
};

// Firma una resolución. Se serializa en signQueue: `prev` se lee cuando el trabajo corre, no al encolar.
// precheck (opcional) corre dentro del trabajo, antes de calcular la firma: si devuelve un texto,
// se rechaza con Error(texto) (err.precheck = true) y la cadena no avanza.
window.signRecord = function({ folio, requestId, decision, reason, username, timestamp }, precheck) {
    const job = async () => {
        if (typeof precheck === 'function') {
            const problem = precheck();
            if (problem) {
                const err = new Error(String(problem));
                err.precheck = true;
                throw err;
            }
        }
        const chain = window.appState.signatureChain || { last: null, count: 0 };
        const prev = chain.last || 'GENESIS';
        const signature = await sigSha256Hex(sigPayload({ folio, requestId, decision, reason, username, timestamp }, prev));
        window.appState.signatureChain = { last: signature, count: (Number(chain.count) || 0) + 1 };
        window.savePersistedState();
        return { signature, short: window.shortSignature(signature), prev };
    };
    const result = window.signQueue.then(job);
    // La cola sigue viva aunque este trabajo falle
    window.signQueue = result.catch(() => {});
    return result;
};

// Recolecta los objetos firmados del estado (resoluciones, anulaciones y bajas).
window.collectSignedRecords = function(state) {
    const out = [];
    const add = o => { if (o && typeof o === 'object') out.push(o); };
    (state.registrationRequests || []).forEach(r => add(r.resolution));
    (state.imports || []).forEach(i => { add(i.resolution); add(i.anulacion); });
    (state.companies || []).forEach(c => (c.bajaHistory || []).forEach(add));
    return out;
};

// Verifica la cadena: orden por enlaces prev desde GENESIS; recalcula cada hash.
window.verifyChain = async function(records) {
    const list = (records || []).filter(r => r && !r.migrated && r.signature);
    const byPrev = new Map();
    list.forEach(r => { if (!byPrev.has(r.prev)) byPrev.set(r.prev, r); });
    const ordered = [];
    const seen = new Set();
    let cur = byPrev.get('GENESIS');
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        ordered.push(cur);
        cur = byPrev.get(cur.signature);
    }
    // Registros que no encadenan quedan al final para que se reporten como rotos
    list.forEach(r => { if (!seen.has(r)) ordered.push(r); });
    let prevSig = 'GENESIS';
    for (const r of ordered) {
        if (r.prev !== prevSig) return { ok: false, brokenAt: r.folio };
        const calc = await sigSha256Hex(sigPayload({ folio: r.folio, requestId: r.requestId, decision: r.decision, reason: r.reason, username: r.by, timestamp: r.at }, r.prev));
        if (calc !== r.signature) return { ok: false, brokenAt: r.folio };
        prevSig = r.signature;
    }
    return { ok: true };
};
