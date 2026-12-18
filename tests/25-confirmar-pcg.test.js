'use strict';
// Botón "Confirmar PCG" (decisión 2.9): el jefe, y solo el jefe, confirma el PCG que ya tiene una
// sustancia sin cambiar su valor; queda en la bitácora. Igual en demo y en modo API.
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, DEFAULT_FILES } = require('./harness');
const { crearFetchFalso } = require('./fetch-falso');

const A = '/api/v1';
const FILES = [...DEFAULT_FILES, 'js/views/substances.js'];
const SUS = '22222222-2222-4222-8222-222222222222';
const SIN_VALOR = '33333333-3333-4333-8333-333333333333';
const OK = '44444444-4444-4444-8444-444444444444';
const json = v => JSON.parse(JSON.stringify(v));

// ---- demo ----

const r507f = ctx => ctx.appState.substances.find(s => s.name === 'R-507F');

test('demo: el jefe confirma el PCG por confirmar sin cambiar el valor y queda en la bitácora', async () => {
    const ctx = loadApp(FILES);
    const s = r507f(ctx);
    assert.strictEqual(s.gwpPending, true);
    const valor = s.gwp;
    ctx.setSession('u_jefe');
    const r = await ctx.confirmSubstancePcg(s.id);
    assert.deepStrictEqual(json(r), { ok: true });
    assert.strictEqual(s.gwp, valor);
    assert.strictEqual(s.gwpConfirmed, true);
    assert.strictEqual(s.gwpPending, false);
    assert.strictEqual(s.gwpNote, '');
    assert.ok(ctx.appState.auditLogs.some(l => l.action === `Confirmó el PCG ${valor} de "R-507F"` && l.kind === 'edicion'));
    const otra = await ctx.confirmSubstancePcg(s.id);
    assert.deepStrictEqual(json(otra), { ok: false, error: 'El PCG de esta sustancia ya está confirmado.' });
});

test('demo: solo el jefe confirma; sin PCG no hay nada que confirmar', async () => {
    const ctx = loadApp(FILES);
    const s = r507f(ctx);
    const antes = ctx.appState.auditLogs.length;
    for (const u of ['u_admin_cuota', 'u_ing_sistemas']) {
        ctx.setSession(u);
        assert.deepStrictEqual(json(await ctx.confirmSubstancePcg(s.id)), { ok: false, error: 'No tienes permiso para esta acción.' });
    }
    assert.strictEqual(s.gwpPending, true);
    ctx.setSession('u_jefe');
    const vacia = ctx.appState.substances.find(x => x.name === 'R-141a');
    assert.ok(vacia.gwp === null || vacia.gwp === undefined);
    assert.deepStrictEqual(json(await ctx.confirmSubstancePcg(vacia.id)), { ok: false, error: 'La sustancia no tiene PCG que confirmar. Captura el valor con "Editar".' });
    assert.strictEqual(vacia.gwpPending, true);
    assert.strictEqual(ctx.appState.auditLogs.length, antes);
});

test('demo: el botón aparece al jefe solo junto a la sustancia con PCG por confirmar', () => {
    const ctx = loadApp(FILES);
    const s = r507f(ctx);
    ctx.setSession('u_jefe');
    const html = ctx.renderSubstances();
    const botones = [...html.matchAll(/data-accion="confirmarPcg" data-id="([^"]+)"/g)].map(m => m[1]);
    assert.ok(botones.includes(s.id));
    // Todas las que tienen botón tienen PCG y están por confirmar.
    for (const id of botones) {
        const x = ctx.appState.substances.find(y => y.id === id);
        assert.ok(x.gwp !== null && x.gwpPending === true, x.name);
    }
    assert.ok(!botones.includes(ctx.appState.substances.find(x => x.name === 'R-141a').id));
    ctx.setSession('u_admin_cuota');
    assert.ok(!ctx.renderSubstances().includes('data-accion="confirmarPcg"'));
});

// ---- modo API ----

const sustanciasApi = [
    { id: SUS, nombre: 'R-507F', fraccion: '3824.78.00.00', apartado: '1', pcg: 3985, pcgConfirmado: false, pcgNota: 'Valor por confirmar con Honduras', refrigerante: null, tipo: null, activo: true },
    { id: SIN_VALOR, nombre: 'R-141a', fraccion: '2903.79.00.00', apartado: '1', pcg: null, pcgConfirmado: false, pcgNota: 'Pendiente de confirmar con Honduras', refrigerante: null, tipo: null, activo: true },
    { id: OK, nombre: 'R-22', fraccion: '2903.71.00.00', apartado: '1', pcg: 1810, pcgConfirmado: true, pcgNota: null, refrigerante: null, tipo: null, activo: true }
];

function cargarApi(rutas = {}, rol = 'jefe') {
    const fetch = crearFetchFalso(Object.assign({
        [`GET ${A}/sustancias`]: { estado: 200, cuerpo: sustanciasApi },
        [`GET ${A}/bitacora`]: { estado: 200, cuerpo: { movimientos: [] } }
    }, rutas));
    const ctx = loadApp(FILES, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion({ id: 'u1', usuario: 'jefe', rol, empresaId: null });
    ctx.appState.substances = sustanciasApi.map(ctx.traduccion.sustancia);
    ctx.renderAll = () => {};
    return { ctx, fetch };
}

test('API: una sustancia del apartado 1 sin confirmar queda "por confirmar" aunque tenga valor', () => {
    const { ctx } = cargarApi();
    const [pend, vacia, ok] = ctx.appState.substances;
    assert.strictEqual(pend.gwpPending, true);
    assert.strictEqual(vacia.gwpPending, true);
    assert.strictEqual(ok.gwpPending, false);
});

test('API: confirmSubstancePcg hace POST a confirmar-pcg y recarga el catálogo y la bitácora', async () => {
    const { ctx, fetch } = cargarApi({
        [`POST ${A}/sustancias/${SUS}/confirmar-pcg`]: { estado: 200, cuerpo: { ...sustanciasApi[0], pcgConfirmado: true, pcgNota: null } }
    });
    const r = await ctx.datosApi.confirmSubstancePcg(SUS);
    assert.deepStrictEqual(json(r), { ok: true });
    const l = fetch.llamadas.find(x => x.metodo === 'POST');
    assert.strictEqual(l.url, `${A}/sustancias/${SUS}/confirmar-pcg`);
    assert.deepStrictEqual(json(l.cuerpo), {});
    const rutas = fetch.llamadas.map(x => `${x.metodo} ${x.url}`);
    assert.ok(rutas.includes(`GET ${A}/sustancias`));
    assert.ok(rutas.includes(`GET ${A}/bitacora`));
});

test('API: pide el código con el diálogo compartido y repite una vez', async () => {
    let intentos = 0;
    const { ctx, fetch } = cargarApi({
        [`POST ${A}/sustancias/${SUS}/confirmar-pcg`]: () => (++intentos === 1
            ? { estado: 403, cuerpo: { error: 'Confirma la firma con tu código del segundo factor.', codigo: 'confirmar_firma' } }
            : { estado: 200, cuerpo: { ...sustanciasApi[0], pcgConfirmado: true, pcgNota: null } })
    });
    let pedidos = 0;
    ctx.pedirCodigoConfirmacion = async () => { pedidos++; return { confirmado: true }; };
    const r = await ctx.datosApi.confirmSubstancePcg(SUS);
    assert.deepStrictEqual(json(r), { ok: true });
    assert.strictEqual(pedidos, 1);
    assert.strictEqual(fetch.llamadas.filter(x => x.metodo === 'POST').length, 2);
});

test('API: un 409 recarga y devuelve el error; un 403 de permiso no recarga; doble clic sale una vez', async () => {
    const conflicto = cargarApi({ [`POST ${A}/sustancias/${SUS}/confirmar-pcg`]: { estado: 409, cuerpo: { error: 'El PCG de esta sustancia ya está confirmado.' } } });
    assert.deepStrictEqual(json(await conflicto.ctx.datosApi.confirmSubstancePcg(SUS)), { ok: false, error: 'El PCG de esta sustancia ya está confirmado.' });
    assert.ok(conflicto.fetch.llamadas.some(x => x.metodo === 'GET' && x.url === `${A}/sustancias`));

    const prohibido = cargarApi({ [`POST ${A}/sustancias/${SUS}/confirmar-pcg`]: { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.' } } });
    assert.deepStrictEqual(json(await prohibido.ctx.datosApi.confirmSubstancePcg(SUS)), { ok: false, error: 'No tienes permiso para esta acción.' });
    assert.strictEqual(prohibido.fetch.llamadas.filter(x => x.metodo === 'GET').length, 0);

    const doble = cargarApi({ [`POST ${A}/sustancias/${SUS}/confirmar-pcg`]: { estado: 200, cuerpo: { ...sustanciasApi[0], pcgConfirmado: true } } });
    const [a, b] = await Promise.all([doble.ctx.datosApi.confirmSubstancePcg(SUS), doble.ctx.datosApi.confirmSubstancePcg(SUS)]);
    assert.deepStrictEqual([a.ok, b.ok].sort(), [false, true]);
    assert.strictEqual(doble.fetch.llamadas.filter(x => x.metodo === 'POST').length, 1);
});

test('API: el jefe ve el botón junto a la sustancia con valor sin confirmar; el admin no', () => {
    const { ctx } = cargarApi();
    const html = ctx.renderSubstances();
    const botones = [...html.matchAll(/data-accion="confirmarPcg" data-id="([^"]+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(botones, [SUS]);
    const admin = cargarApi({}, 'admin1');
    assert.ok(!admin.ctx.renderSubstances().includes('data-accion="confirmarPcg"'));
});
