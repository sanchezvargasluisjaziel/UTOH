'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');
const { crearFetchFalso } = require('./fetch-falso');

const A = '/api/v1';
const ID = '11111111-1111-4111-8111-111111111111';
const CONFIRMAR_TEXTO = 'Confirma la firma con tu código del segundo factor.';
const lista = { estado: 200, cuerpo: [] };
const solicitudApi = { id: ID, folio: 'REG-1', empresaId: 'e1', empresaNombre: 'Empresa Uno', apartado: '1', estado: 'pendiente', creadaEn: '2026-01-01T00:00:00Z', venceEn: '2026-01-06T00:00:00Z', resueltaEn: null, motivo: null, reutiliza: false, anterior: null, propuesta: null, resolucion: null };

function cargar(rutas = {}, rol = 'jefe') {
    const fetch = crearFetchFalso(Object.assign({
        [`GET ${A}/empresas`]: lista,
        [`GET ${A}/registro/solicitudes`]: { estado: 200, cuerpo: [solicitudApi] },
        [`GET ${A}/bitacora`]: { estado: 200, cuerpo: { movimientos: [] } }
    }, rutas));
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion({ id: 'u1', usuario: 'jefe', rol, empresaId: rol === 'empresa' ? 'e1' : null });
    return { ctx, fetch };
}
const rutas = f => f.llamadas.map(l => `${l.metodo} ${l.url}`);

test('registro: registrar envía el cuerpo exacto y sin apartados repetidos', async () => {
    const { ctx, fetch } = cargar({
        [`POST ${A}/registro`]: { estado: 201, cuerpo: { folios: ['REG-9'], usuario: 'empresa.uno', mensaje: 'Listo.' } }
    });
    const r = await ctx.datosApi.submitRegistration({
        name: ' Empresa  Uno ', rtn: '0801-1999-000011', email: 'a@b.hn', legalRep: 'Ana', phone: '9999-0000',
        address: 'Calle 1', password: 'Clave-Segura-1', modules: ['1', '2', '1']
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, folios: ['REG-9'], usuario: 'empresa.uno', mensaje: 'Listo.' });
    const llamada = fetch.llamadas.find(l => l.metodo === 'POST' && l.url === `${A}/registro`);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(llamada.cuerpo)), {
        nombre: 'Empresa Uno', rtn: '0801-1999-000011', correo: 'a@b.hn', representante: 'Ana', telefono: '9999-0000',
        direccion: 'Calle 1', contrasena: 'Clave-Segura-1', apartados: ['1', '2']
    });
});

test('registro: un 401 del envío público no termina la sesión y devuelve el error', async () => {
    const { ctx } = cargar({ [`POST ${A}/registro`]: { estado: 401, cuerpo: { error: 'No autorizado.' } } });
    let terminadas = 0;
    ctx.alTerminarSesion = () => { terminadas++; };
    const r = await ctx.datosApi.submitRegistration({ name: 'X', rtn: '1', email: 'a@b.hn', legalRep: 'a', phone: '1', address: 'd', password: 'x', modules: ['1'] });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'No autorizado.' });
    assert.strictEqual(terminadas, 0);
});

test('registro: resolver envía decision y motivo y recarga solicitudes, empresas y bitácora', async () => {
    const { ctx, fetch } = cargar({
        [`POST ${A}/registro/solicitudes/${ID}/resolver`]: { estado: 200, cuerpo: { ...solicitudApi, estado: 'aprobada', codigoCorto: 'AB12-CD34' } }
    });
    const r = await ctx.datosApi.resolveRegistration(ID, 'aprobada', 'Cumple');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.codigoCorto, 'AB12-CD34');
    const llamada = fetch.llamadas.find(l => l.url.endsWith('/resolver'));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(llamada.cuerpo)), { decision: 'aprobada', motivo: 'Cumple' });
    const l = rutas(fetch);
    for (const c of ['empresas', 'registro/solicitudes', 'bitacora']) assert.ok(l.includes(`GET ${A}/${c}`), c);
});

test('registro: resolver dos veces a la vez hace una sola petición', async () => {
    const { ctx, fetch } = cargar({
        [`POST ${A}/registro/solicitudes/${ID}/resolver`]: { estado: 200, cuerpo: { ...solicitudApi, codigoCorto: 'AB12-CD34' } }
    });
    const [a, b] = await Promise.all([ctx.datosApi.resolveRegistration(ID, 'aprobada', 'm'), ctx.datosApi.resolveRegistration(ID, 'aprobada', 'm')]);
    assert.strictEqual(fetch.llamadas.filter(l => l.url.endsWith('/resolver')).length, 1);
    const resultados = [a, b];
    assert.ok(resultados.some(x => x.ok === true));
    assert.ok(resultados.some(x => x.ok === false && x.error === ctx.clienteApi.MENSAJE_EN_CURSO));
});

test('registro: resolver con 409 devuelve el error y recarga las solicitudes', async () => {
    const { ctx, fetch } = cargar({
        [`POST ${A}/registro/solicitudes/${ID}/resolver`]: { estado: 409, cuerpo: { error: 'La solicitud ya no está pendiente.' } }
    });
    const r = await ctx.datosApi.resolveRegistration(ID, 'rechazada', 'No');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'La solicitud ya no está pendiente.');
    assert.ok(rutas(fetch).includes(`GET ${A}/registro/solicitudes`));
});

test('registro: la confirmación TOTP se pide y se reintenta', async () => {
    const { ctx, fetch } = cargar({
        [`POST ${A}/registro/solicitudes/${ID}/resolver`]: [
            { estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } },
            { estado: 200, cuerpo: { ...solicitudApi, codigoCorto: 'AB12-CD34' } }
        ]
    });
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return { confirmado: true }; };
    const r = await ctx.datosApi.resolveRegistration(ID, 'aprobada', 'Cumple');
    assert.strictEqual(dialogos, 1);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(fetch.llamadas.filter(l => l.url.endsWith('/resolver')).length, 2);
});

test('registro: apartado adicional y cancelar usan sus rutas y recargan', async () => {
    const { ctx, fetch } = cargar({
        [`POST ${A}/registro/apartados`]: { estado: 201, cuerpo: solicitudApi },
        [`POST ${A}/registro/solicitudes/${ID}/cancelar`]: { estado: 200, cuerpo: { ...solicitudApi, estado: 'cancelada' } }
    }, 'empresa');
    const a = await ctx.datosApi.requestAdditionalModule('e1', '2');
    const c = await ctx.datosApi.cancelRegistrationRequest(ID);
    assert.strictEqual(a.ok, true);
    assert.strictEqual(c.ok, true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fetch.llamadas.find(l => l.url.endsWith('/registro/apartados')).cuerpo)), { apartado: '2' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fetch.llamadas.find(l => l.url.endsWith('/cancelar')).cuerpo)), {});
});

test('registro: expireRegistrationRequests solo recarga solicitudes', async () => {
    const { ctx, fetch } = cargar();
    const n = await ctx.datosApi.expireRegistrationRequests();
    assert.strictEqual(n, 0);
    assert.deepStrictEqual(rutas(fetch), [`GET ${A}/registro/solicitudes`]);
});
