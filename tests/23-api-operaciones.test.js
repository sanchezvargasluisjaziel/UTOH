'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');
const { crearFetchFalso } = require('./fetch-falso');
const { formularioDe, llenarModal } = require('./formulario-valido');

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
        address: 'Calle 1', password: 'Clave-Segura-1', modules: ['2', '2']
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, folios: ['REG-9'], usuario: 'empresa.uno', mensaje: 'Listo.' });
    const llamada = fetch.llamadas.find(l => l.metodo === 'POST' && l.url === `${A}/registro`);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(llamada.cuerpo)), {
        nombre: 'Empresa Uno', rtn: '0801-1999-000011', correo: 'a@b.hn', representante: 'Ana', telefono: '9999-0000',
        direccion: 'Calle 1', contrasena: 'Clave-Segura-1', apartados: ['2']
    });
});

test('registro: más de un apartado se rechaza sin llamar a la API', async () => {
    const { ctx, fetch } = cargar({});
    const r = await ctx.datosApi.submitRegistration({
        name: 'Empresa Uno', rtn: '0801-1999-000011', email: 'a@b.hn', legalRep: 'Ana', phone: '9999-0000',
        address: 'Calle 1', password: 'Clave-Segura-1', modules: ['1', '2']
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), {
        ok: false, error: 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.'
    });
    assert.strictEqual(fetch.llamadas.filter(l => l.url === `${A}/registro`).length, 0);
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
    ctx.renderAll = () => {};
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

const OPERACIONES_REGISTRO = [
    ['requestAdditionalModule', `POST ${A}/registro/apartados`, ctx => ctx.datosApi.requestAdditionalModule('e1', '2'), 'empresa'],
    ['cancelRegistrationRequest', `POST ${A}/registro/solicitudes/${ID}/cancelar`, ctx => ctx.datosApi.cancelRegistrationRequest(ID), 'empresa'],
    ['resolveRegistration', `POST ${A}/registro/solicitudes/${ID}/resolver`, ctx => ctx.datosApi.resolveRegistration(ID, 'aprobada', 'Cumple'), 'jefe']
];

for (const [nombre, ruta, llamar, rol] of OPERACIONES_REGISTRO) {
    for (const respuesta of [{ estado: 400, cuerpo: { error: 'Datos inválidos.' } }, { estado: 500, cuerpo: { error: 'Falla.', idPeticion: 'p1' } }, { red: true }]) {
        test(`registro: ${nombre} con ${respuesta.red ? 'error de red' : respuesta.estado} no recarga ni dibuja`, async () => {
            const { ctx, fetch } = cargar({ [ruta]: respuesta }, rol);
            let dibujos = 0;
            ctx.renderAll = () => { dibujos++; };
            const r = await llamar(ctx);
            assert.strictEqual(r.ok, false);
            assert.deepStrictEqual(rutas(fetch).filter(l => l.startsWith('GET ')), []);
            assert.strictEqual(dibujos, 0);
        });
    }

    test(`registro: ${nombre} con 409 recarga y vuelve a dibujar`, async () => {
        const { ctx, fetch } = cargar({ [ruta]: { estado: 409, cuerpo: { error: 'La solicitud ya no está pendiente.' } } }, rol);
        let dibujos = 0;
        ctx.renderAll = () => { dibujos++; };
        const r = await llamar(ctx);
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.error, 'La solicitud ya no está pendiente.');
        assert.ok(rutas(fetch).includes(`GET ${A}/registro/solicitudes`));
        assert.strictEqual(dibujos, 1);
    });
}

test('recargar: lo que llega después de vaciar() (salir o 401) no vuelve a llenar el estado', async () => {
    let soltar;
    const espera = new Promise(r => { soltar = r; });
    const { ctx } = cargar();
    // La respuesta de solicitudes se detiene hasta después de vaciar().
    const base = ctx.fetch;
    ctx.fetch = async (url, init) => {
        if (String(url).startsWith(`${A}/registro/solicitudes`)) { await espera; }
        return base(url, init);
    };
    const enVuelo = ctx.datosApi.recargar(['solicitudes']);
    await new Promise(r => setTimeout(r, 0));
    ctx.datosApi.vaciar();
    soltar();
    const r = await enVuelo;
    assert.strictEqual(r.descartada, true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.appState.registrationRequests)), []);
});

test('registro: expireRegistrationRequests solo recarga solicitudes', async () => {
    const { ctx, fetch } = cargar();
    const n = await ctx.datosApi.expireRegistrationRequests();
    assert.strictEqual(n, 0);
    assert.deepStrictEqual(rutas(fetch), [`GET ${A}/registro/solicitudes`]);
});

// ---- importaciones ----
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const SUS1 = '22222222-2222-4222-8222-222222222222';
const SUS3 = '33333333-3333-4333-8333-333333333333';
const GAS = '44444444-4444-4444-8444-444444444444';
const IMP = '55555555-5555-4555-8555-555555555555';
const firmaApi = { codigoCorto: 'FD-AB12-CD34', decision: 'aprobada', motivo: 'Cumple', por: 'jefe', creadaEn: '2026-03-01T10:00:00Z', importada: false };
const impApi = (extra = {}) => ({
    id: IMP, folioSolicitud: 'SOL-IMP-2026-M1-000001', folioUtoh: null, codigoAutorizacion: null, empresaId: 'e1', empresaNombre: 'Empresa Uno',
    apartado: '1', sustanciaId: SUS1, sustanciaNombre: 'HFC-134a', fraccion: '2903.39', cantidad: 2, fechaOrden: '2026-03-01', fechaLlegada: '2026-03-16',
    anioFiscal: 2026, descripcion: null, estadoEquipo: null, tipoArticulo: null, marca: null, origen: null, gasSustanciaId: null, gasTexto: null,
    cargaGasKg: null, pcgAplicado: 1430, tco2: 2860, vigencia: null, estado: 'pendiente', creadaEn: '2026-03-01T10:00:00Z', resueltaEn: null,
    resueltaPor: null, anuladaEn: null, anuladaPor: null, motivoAnulacion: null, resolucion: null, anulacion: null, ...extra
});
const sustancias = [
    { id: SUS1, nombre: 'HFC-134a', fraccion: '2903.39', apartado: '1', pcg: 1430, pcgConfirmado: true, pcgNota: null, refrigerante: true, tipo: null, activo: true },
    { id: SUS3, nombre: 'Aire acondicionado', fraccion: '8415.10', apartado: '3', pcg: null, pcgConfirmado: false, pcgNota: null, refrigerante: false, tipo: 'equipo', activo: true },
    { id: GAS, nombre: 'R-410A', fraccion: '2903.39', apartado: '1', pcg: 2088, pcgConfirmado: true, pcgNota: null, refrigerante: true, tipo: null, activo: true }
];
function cargarImp(rutas = {}, rol = 'empresa') {
    const r = cargar(Object.assign({
        [`GET ${A}/importaciones`]: { estado: 200, cuerpo: [impApi()] },
        [`GET ${A}/cuotas`]: lista,
        [`GET ${A}/anios`]: lista,
        [`GET ${A}/sustancias`]: { estado: 200, cuerpo: sustancias }
    }, rutas), rol);
    r.ctx.appState.substances = sustancias.map(r.ctx.traduccion.sustancia);
    return r;
}
const json = v => JSON.parse(JSON.stringify(v));

test('importaciones: solicitar apartado 1 envía el cuerpo exacto y devuelve la fila traducida', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones`]: { estado: 201, cuerpo: impApi() } });
    const r = await ctx.datosApi.submitImportRequest({ module: '1', substance: 'HFC-134a', tariff: '2903.39', qty: 2, orderDate: '2026-03-01', arrivalDate: '2026-03-16', form: formularioDe('1', 2) });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.imp.requestFolio, 'SOL-IMP-2026-M1-000001');
    assert.strictEqual(r.imp.fiscalYear, 2026);
    const llamada = fetch.llamadas.find(l => l.metodo === 'POST' && l.url === `${A}/importaciones`);
    assert.deepStrictEqual(json(llamada.cuerpo), {
        apartado: '1', sustanciaId: SUS1, fraccion: '2903.39', cantidad: 2, fechaOrden: '2026-03-01', fechaLlegada: '2026-03-16',
        descripcion: null, estadoEquipo: null, tipoArticulo: null, marca: null, origen: null, gasSustanciaId: null, gasTexto: null, cargaGasKg: null, formulario: formularioDe('1', 2)
    });
    // La bitácora solo se pide a quien tiene permiso de auditoría (la empresa no).
    const l = rutas(fetch);
    for (const c of ['importaciones', 'cuotas']) assert.ok(l.includes(`GET ${A}/${c}`), c);
});

test('importaciones: solicitar apartado 3 envía los campos del equipo', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones`]: { estado: 201, cuerpo: impApi({ apartado: '3' }) } });
    const r = await ctx.datosApi.submitImportRequest({
        module: '3', substance: 'Aire acondicionado', tariff: '8415.10', qty: 4, orderDate: '2026-03-01', arrivalDate: '',
        productDescription: 'Mini split', condition: 'nuevo', itemKind: 'equipo', brand: 'Marca', origin: 'China',
        gasSubstanceId: GAS, gasLabel: 'R-410A', gasChargeKg: '1.5', form: formularioDe('3')
    });
    assert.strictEqual(r.ok, true);
    const llamada = fetch.llamadas.find(l => l.metodo === 'POST' && l.url === `${A}/importaciones`);
    assert.deepStrictEqual(json(llamada.cuerpo), {
        apartado: '3', sustanciaId: SUS3, fraccion: '8415.10', cantidad: 4, fechaOrden: '2026-03-01', fechaLlegada: null,
        descripcion: 'Mini split', estadoEquipo: 'nuevo', tipoArticulo: 'equipo', marca: 'Marca', origen: 'China',
        gasSustanciaId: GAS, gasTexto: null, cargaGasKg: '1.5', formulario: formularioDe('3')
    });
});

test('importaciones: gas "otro" manda gasTexto y gasSustanciaId null', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones`]: { estado: 201, cuerpo: impApi({ apartado: '3' }) } });
    await ctx.datosApi.submitImportRequest({ module: '3', substance: 'Aire acondicionado', qty: 1, orderDate: '2026-03-01', productDescription: 'x', gasSubstanceId: 'otro', gasLabel: 'Mezcla X' });
    const c = json(fetch.llamadas.find(l => l.metodo === 'POST' && l.url === `${A}/importaciones`).cuerpo);
    assert.strictEqual(c.gasSustanciaId, null);
    assert.strictEqual(c.gasTexto, 'Mezcla X');
});

test('importaciones: sustancia que no está en el catálogo no llama a la API', async () => {
    const { ctx, fetch } = cargarImp();
    const r = await ctx.datosApi.submitImportRequest({ module: '1', substance: 'No existe', qty: 1, orderDate: '2026-03-01' });
    assert.deepStrictEqual(json(r), { ok: false, error: 'Selecciona una sustancia del catálogo.' });
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('importaciones: error de red al solicitar no cambia nada', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones`]: { red: true } });
    const antes = JSON.stringify(ctx.appState);
    const r = await ctx.datosApi.submitImportRequest({ module: '1', substance: 'HFC-134a', qty: 2, orderDate: '2026-03-01' });
    assert.deepStrictEqual(json(r), { ok: false, error: ctx.clienteApi.MENSAJE_RED });
    assert.strictEqual(JSON.stringify(ctx.appState), antes);
    assert.ok(!rutas(fetch).includes(`GET ${A}/importaciones`));
});

test('importaciones: 500 al solicitar muestra el error con su referencia y no cambia appState', async () => {
    const { ctx } = cargarImp({ [`POST ${A}/importaciones`]: { estado: 500, cuerpo: { error: 'Error interno.', idPeticion: 'req-77' } } });
    const antes = JSON.stringify(ctx.appState);
    const r = await ctx.datosApi.submitImportRequest({ module: '1', substance: 'HFC-134a', qty: 2, orderDate: '2026-03-01' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('req-77'));
    assert.strictEqual(JSON.stringify(ctx.appState), antes);
});

test('importaciones: cancelar envía cuerpo vacío y recarga', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones/${IMP}/cancelar`]: { estado: 200, cuerpo: impApi({ estado: 'cancelada' }) } });
    const r = await ctx.datosApi.cancelImportRequest(IMP);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(json(fetch.llamadas.find(l => l.url.endsWith('/cancelar')).cuerpo), {});
    assert.ok(rutas(fetch).includes(`GET ${A}/importaciones`));
});

test('importaciones: aprobar recarga importaciones, cuotas y bitácora y el comprobante trae el código corto', async () => {
    const aprobada = impApi({ estado: 'aprobada', folioUtoh: 'UTOH-2026-M1-000001', codigoAutorizacion: 'AUT-1', resolucion: firmaApi });
    const { ctx, fetch } = cargarImp({
        [`POST ${A}/importaciones/${IMP}/resolver`]: { estado: 200, cuerpo: { ...aprobada, codigoCorto: 'FD-AB12-CD34' } },
        [`GET ${A}/importaciones`]: { estado: 200, cuerpo: [aprobada] }
    }, 'jefe');
    const r = await ctx.datosApi.resolveImportRequest(IMP, 'aprobada', 'Cumple');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.codigoCorto, 'FD-AB12-CD34');
    assert.deepStrictEqual(json(fetch.llamadas.find(l => l.url.endsWith('/resolver')).cuerpo), { decision: 'aprobada', motivo: 'Cumple' });
    const l = rutas(fetch);
    for (const c of ['importaciones', 'cuotas', 'bitacora']) assert.ok(l.includes(`GET ${A}/${c}`), c);
    const imp = ctx.appState.imports.find(i => i.id === IMP);
    assert.strictEqual(imp.resolution.short, 'FD-AB12-CD34');
    assert.strictEqual(imp.status, 'aprobada');
});

test('importaciones: doble clic al aprobar hace una sola petición', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones/${IMP}/resolver`]: { estado: 200, cuerpo: { ...impApi({ estado: 'aprobada' }), codigoCorto: 'FD-1' } } }, 'jefe');
    const [a, b] = await Promise.all([ctx.datosApi.resolveImportRequest(IMP, 'aprobada', 'm'), ctx.datosApi.resolveImportRequest(IMP, 'aprobada', 'm')]);
    assert.strictEqual(fetch.llamadas.filter(l => l.url.endsWith('/resolver')).length, 1);
    assert.ok([a, b].some(x => x.ok === true));
    assert.ok([a, b].some(x => x.ok === false && x.error === ctx.clienteApi.MENSAJE_EN_CURSO));
});

test('importaciones: 409 al aprobar devuelve su mensaje y recarga', async () => {
    const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones/${IMP}/resolver`]: { estado: 409, cuerpo: { error: 'Hay otra operación en curso. Intenta de nuevo.' } } }, 'jefe');
    const r = await ctx.datosApi.resolveImportRequest(IMP, 'aprobada', 'm');
    assert.deepStrictEqual(json(r), { ok: false, error: 'Hay otra operación en curso. Intenta de nuevo.' });
    assert.ok(rutas(fetch).includes(`GET ${A}/importaciones`));
});

test('importaciones: anular pide confirmación cuando la API la exige y reintenta', async () => {
    const { ctx, fetch } = cargarImp({
        [`POST ${A}/importaciones/${IMP}/anular`]: [
            { estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } },
            { estado: 200, cuerpo: { ...impApi({ estado: 'anulada' }), codigoCorto: 'FD-AN' } }
        ]
    }, 'jefe');
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return { confirmado: true }; };
    const r = await ctx.datosApi.annulImport(IMP, 'Error de captura');
    assert.strictEqual(dialogos, 1);
    assert.strictEqual(r.ok, true);
    const envios = fetch.llamadas.filter(l => l.url.endsWith('/anular'));
    assert.strictEqual(envios.length, 2);
    assert.deepStrictEqual(json(envios[0].cuerpo), { motivo: 'Error de captura' });
});

test('importaciones: la traducción conserva tco2 y pcgAplicado y usa "otro" para el gas libre', () => {
    const { ctx } = cargarImp();
    const t = ctx.traduccion.importacion(impApi({ apartado: '3', gasSustanciaId: null, gasTexto: 'Mezcla X', tco2: 99.5, pcgAplicado: 1000 }));
    assert.strictEqual(t.tco2, 99.5);
    assert.strictEqual(t.pcgAplicado, 1000);
    assert.strictEqual(t.gasSubstanceId, 'otro');
    assert.strictEqual(t.gasLabel, 'Mezcla X');
    const sin = ctx.traduccion.importacion(impApi());
    assert.strictEqual(sin.gasSubstanceId, undefined);
});

test('importaciones: el CO2 de una importación histórica usa el tco2 del servidor, no el pcg actual', () => {
    const { ctx } = cargarImp();
    const imp = ctx.traduccion.importacion(impApi({ tco2: 1000, pcgAplicado: 500, cantidad: 2 }));
    assert.strictEqual(ctx.calcImpCO2(imp), 1000);
    assert.strictEqual(ctx.calcImpCO2({ qty: 2, type: 'HFC-134a' }), 2860);
});

// ---- importaciones en pantalla (jsdom) ----
// Con el index.html real: así la prueba también falla si cambia un id del formulario.
const HTML_IMP = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
function cargarPantalla(rutas) {
    const fetch = crearFetchFalso(rutas);
    const { window, document } = cargarConDom(HTML_IMP, [...DEFAULT_FILES, 'js/modals/import-modal.js', 'js/modals/receipt.js']);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.appState.substances = sustancias.map(window.traduccion.sustancia);
    window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u1', usuario: 'emp', rol: 'empresa', empresaId: 'e1' });
    return { window, document, fetch };
}

test('importaciones: con error de red el modal sigue abierto y los campos conservan lo escrito', async () => {
    const { window, document } = cargarPantalla({ [`POST ${A}/importaciones`]: { red: true } });
    window.appState.companies = [{ id: 'e1', name: 'Empresa Uno', status: 'activa' }];
    window.approvedModules = () => ['2'];
    window.appState.substances.push({ id: 's2', name: 'HFO-1234yf', tariff: '2903.51', module: '2', active: true });
    window.openModuleImportModal('2');
    llenarModal(document, '2');
    await window.handleImportSubmit({ preventDefault() {} });
    assert.strictEqual(document.getElementById('import-modal').classList.contains('hidden'), false);
    assert.strictEqual(document.getElementById('modal_qty').value, '0.3405');
    assert.strictEqual(document.getElementById('modal_proveedor').value, 'Proveedor X');
    assert.ok(window.__swalCalls.length > 0);
});

test('importaciones: el comprobante en modo API muestra la firma sin aviso de migrado ni copiar firma', () => {
    const { window, document } = cargarPantalla({});
    const imp = window.traduccion.importacion(impApi({ estado: 'aprobada', resolucion: firmaApi }));
    window.renderResolutionBlock(imp, 'aprobada');
    const texto = document.getElementById('rec_resolution').textContent;
    assert.ok(texto.includes('Firma digital:'));
    assert.ok(texto.includes('FD-AB12-CD34'));
    assert.ok(!texto.includes('migrado'));
    assert.ok(!texto.includes('Copiar firma completa'));
    const migrada = window.traduccion.importacion(impApi({ estado: 'aprobada', resolucion: { ...firmaApi, importada: true } }));
    window.renderResolutionBlock(migrada, 'aprobada');
    assert.ok(document.getElementById('rec_resolution').textContent.includes('migrado'));
});

// ---- saldo de cuota con el CO2 guardado ----
test('saldo: usado y pendiente suman el tco2 guardado de cada importación aunque cambie el pcg', () => {
    const { ctx } = cargarImp();
    const s = ctx.appState;
    s.quotas = [{ id: 'q1', company: 'Empresa Uno', substance: 'HFC-134a', year: 2026, limit: 10, limitCO2: 20000, active: true }];
    s.substances.find(x => x.name === 'HFC-134a').gwp = 9999;
    const mk = (id, estado, qty, tco2) => ctx.traduccion.importacion(impApi({ id, estado, cantidad: qty, tco2 }));
    s.imports = [mk('a', 'aprobada', 2, 100), mk('b', 'aprobada', 1, 50.5), mk('c', 'pendiente', 1, 70)];
    const b = ctx.getQuotaBalance('Empresa Uno', 'HFC-134a', 2026);
    assert.strictEqual(b.usedCO2, 150.5);
    assert.strictEqual(b.pendingCO2, 70);
    assert.strictEqual(b.remCO2, 19849.5);
    assert.strictEqual(b.availCO2, 19779.5);
});

test('saldo: el cálculo local coincide con el del servidor (0015) cuando el pcg cambia después de aprobar', () => {
    const { ctx } = cargarImp();
    const s = ctx.appState;
    s.quotas = [{ id: 'q1', company: 'Empresa Uno', substance: 'HFC-134a', year: 2026, limit: 500, limitCO2: null, active: true }];
    // Se aprobó con PCG 1810 (tco2 guardado); hoy el PCG es 2000. La pendiente no guarda tco2 (así la manda la API).
    s.substances.find(x => x.name === 'HFC-134a').gwp = 2000;
    const mk = (id, estado, qty, tco2) => ctx.traduccion.importacion(impApi({ id, estado, cantidad: qty, tco2 }));
    s.imports = [mk('a', 'aprobada', 120, 217200), mk('b', 'aprobada', 10, null), mk('c', 'pendiente', 50, null), mk('x', 'pendiente', 1, null)];
    // excludeImportId obliga al cálculo local (como al editar), sin el saldo del servidor.
    const b = ctx.getQuotaBalance('Empresa Uno', 'HFC-134a', 2026, 'x');
    assert.strictEqual(b.usedCO2, 237200); // 217200 guardado + 10 × 2000 de la que no guardó tco2
    assert.strictEqual(b.pendingCO2, 100000);
    assert.strictEqual(b.limitCO2, 1000000);
    assert.strictEqual(b.remCO2, 762800);
    assert.strictEqual(b.availCO2, 662800);
});

test('saldo: sin tco2 guardado (demo) sigue usando el factor actual', () => {
    const { ctx } = cargarImp();
    const s = ctx.appState;
    s.quotas = [{ id: 'q1', company: 'Empresa Uno', substance: 'HFC-134a', year: 2026, limit: 10, limitCO2: null, active: true }];
    s.imports = [{ id: 'a', module: '1', company: 'Empresa Uno', type: 'HFC-134a', fiscalYear: 2026, qty: 2, status: 'aprobada' }];
    const b = ctx.getQuotaBalance('Empresa Uno', 'HFC-134a', 2026);
    assert.strictEqual(b.usedCO2, 2860);
    assert.strictEqual(b.remCO2, 11440);
});

test('saldo: en modo API la cuota con saldo del servidor manda', () => {
    const { ctx } = cargarImp();
    const s = ctx.appState;
    s.quotas = [ctx.traduccion.cuota({ id: 'q1', empresaId: 'e1', empresaNombre: 'Empresa Uno', sustanciaId: SUS1, sustanciaNombre: 'HFC-134a', anio: 2026, limiteTm: 10, limiteTco2: 20000, activo: true,
        saldo: { usadoTm: 3, pendienteTm: 1, disponibleTm: 6, usadoTco2: 4000, pendienteTco2: 1000, disponibleTco2: 15000 } })];
    s.imports = [ctx.traduccion.importacion(impApi({ estado: 'aprobada', tco2: 1 }))];
    const b = ctx.getQuotaBalance('Empresa Uno', 'HFC-134a', 2026);
    assert.strictEqual(b.usedCO2, 4000);
    assert.strictEqual(b.pendingCO2, 1000);
    assert.strictEqual(b.remCO2, 16000);
    assert.strictEqual(b.availCO2, 15000);
});

test('importaciones: 400 y 403 al resolver o anular no cambian appState', async () => {
    for (const [estado, accion] of [[400, 'resolver'], [403, 'resolver'], [400, 'anular'], [403, 'anular']]) {
        const { ctx, fetch } = cargarImp({ [`POST ${A}/importaciones/${IMP}/${accion}`]: { estado, cuerpo: { error: 'No permitido.' } } }, 'jefe');
        const antes = JSON.stringify(ctx.appState);
        const r = accion === 'resolver' ? await ctx.datosApi.resolveImportRequest(IMP, 'aprobada', 'm') : await ctx.datosApi.annulImport(IMP, 'm');
        assert.deepStrictEqual(json(r), { ok: false, error: 'No permitido.' }, `${estado} ${accion}`);
        assert.strictEqual(JSON.stringify(ctx.appState), antes, `${estado} ${accion}`);
        assert.ok(!rutas(fetch).includes(`GET ${A}/importaciones`));
    }
});

// ---- catálogo y cuotas ----
const EMP = '66666666-6666-4666-8666-666666666666';
const CUO = '77777777-7777-4777-8777-777777777777';
const saldoApi = { usadoTm: 0, pendienteTm: 0, disponibleTm: 10, usadoTco2: null, pendienteTco2: null, disponibleTco2: null };
const cuotaApi = (extra = {}) => ({ id: CUO, empresaId: EMP, empresaNombre: 'Empresa Uno', sustanciaId: SUS1, sustanciaNombre: 'HFC-134a', anio: 2026, limiteTm: 10, limiteTco2: null, activo: true, saldo: saldoApi, ...extra });
const asignacionApi = { id: ID, empresaId: EMP, empresaNombre: 'Empresa Uno', apartado: '3', sustanciaId: SUS3, sustanciaNombre: 'Aire acondicionado', activo: true };

function cargarCat(rutas = {}, rol = 'admin1') {
    const { ctx, fetch } = cargarImp(Object.assign({
        [`GET ${A}/anios`]: { estado: 200, cuerpo: [{ anio: 2026 }] },
        [`GET ${A}/asignaciones`]: lista
    }, rutas), rol);
    ctx.appState.companies = [ctx.traduccion.empresa({ id: EMP, nombre: 'Empresa Uno', rtn: '1', activo: true, estado: 'activa' })];
    ctx.appState.quotas = [];
    ctx.renderAll = () => {};
    return { ctx, fetch };
}
const avisos = ctx => ctx.__swalCalls.filter(c => c.method === 'fire' && c.args[0] && c.args[0].titleText).map(c => c.args[0]);

test('cuotas: sin cuota previa saveQuotaToDB hace POST con el cuerpo exacto y recarga cuotas y bitácora', async () => {
    const { ctx, fetch } = cargarCat({ [`POST ${A}/cuotas`]: { estado: 201, cuerpo: cuotaApi() } });
    const ok = await ctx.datosApi.saveQuotaToDB('Empresa Uno', 'HFC-134a', 10, 2026, 5000);
    assert.strictEqual(ok, true);
    const l = fetch.llamadas.find(x => x.metodo === 'POST' && x.url === `${A}/cuotas`);
    assert.deepStrictEqual(json(l.cuerpo), { empresaId: EMP, sustanciaId: SUS1, anio: 2026, limiteTm: 10, limiteTco2: 5000 });
    assert.ok(rutas(fetch).includes(`GET ${A}/cuotas`));
    assert.ok(rutas(fetch).includes(`GET ${A}/bitacora`));
});

test('cuotas: con cuota activa existente saveQuotaToDB hace PATCH', async () => {
    const { ctx, fetch } = cargarCat({ [`PATCH ${A}/cuotas/${CUO}`]: { estado: 200, cuerpo: cuotaApi({ limiteTm: 12 }) } });
    ctx.appState.quotas = [ctx.traduccion.cuota(cuotaApi())];
    const ok = await ctx.datosApi.saveQuotaToDB('Empresa Uno', 'HFC-134a', 12, 2026, null);
    assert.strictEqual(ok, true);
    assert.ok(!rutas(fetch).includes(`POST ${A}/cuotas`));
    const l = fetch.llamadas.find(x => x.metodo === 'PATCH');
    assert.deepStrictEqual(json(l.cuerpo), { limiteTm: 12, limiteTco2: null });
});

test('cuotas: un 400 de la API llega tal cual al aviso y devuelve false sin recargar', async () => {
    const { ctx, fetch } = cargarCat({ [`POST ${A}/cuotas`]: { estado: 400, cuerpo: { error: 'Capture un año válido.' } } });
    const ok = await ctx.datosApi.saveQuotaToDB('Empresa Uno', 'HFC-134a', 10, 2026, null);
    assert.strictEqual(ok, false);
    assert.ok(avisos(ctx).some(a => a.text === 'Capture un año válido.'));
    assert.ok(!rutas(fetch).includes(`GET ${A}/cuotas`));
});

test('cuotas: editQuota hace PATCH con limiteTm y limiteTco2 y devuelve { ok: true }', async () => {
    const { ctx, fetch } = cargarCat({ [`PATCH ${A}/cuotas/${CUO}`]: { estado: 200, cuerpo: cuotaApi({ limiteTm: 8 }) } });
    ctx.appState.quotas = [ctx.traduccion.cuota(cuotaApi())];
    const r = await ctx.datosApi.editQuota(CUO, 8, 4000);
    assert.deepStrictEqual(json(r), { ok: true });
    const l = fetch.llamadas.find(x => x.metodo === 'PATCH');
    assert.deepStrictEqual(json(l.cuerpo), { limiteTm: 8, limiteTco2: 4000 });
    assert.ok(rutas(fetch).includes(`GET ${A}/cuotas`));
});

test('cuotas: editQuota con un 409 devuelve el error y recarga; con red no toca nada', async () => {
    const a = cargarCat({ [`PATCH ${A}/cuotas/${CUO}`]: { estado: 409, cuerpo: { error: 'Hay otra operación en curso. Intenta de nuevo.' } } });
    a.ctx.appState.quotas = [a.ctx.traduccion.cuota(cuotaApi())];
    const r = await a.ctx.datosApi.editQuota(CUO, 8, null);
    assert.deepStrictEqual(json(r), { ok: false, error: 'Hay otra operación en curso. Intenta de nuevo.' });
    assert.ok(rutas(a.fetch).includes(`GET ${A}/cuotas`));
    const b = cargarCat({ [`PATCH ${A}/cuotas/${CUO}`]: { red: true } });
    b.ctx.appState.quotas = [b.ctx.traduccion.cuota(cuotaApi())];
    const antes = JSON.stringify(b.ctx.appState);
    const r2 = await b.ctx.datosApi.editQuota(CUO, 8, null);
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(JSON.stringify(b.ctx.appState), antes);
});

test('asignaciones: saveAssignmentToDB hace POST con el cuerpo exacto y recarga asignaciones', async () => {
    const { ctx, fetch } = cargarCat({ [`POST ${A}/asignaciones`]: { estado: 201, cuerpo: asignacionApi } }, 'admin3');
    const ok = await ctx.datosApi.saveAssignmentToDB('Empresa Uno', '3', 'Aire acondicionado');
    assert.strictEqual(ok, true);
    const l = fetch.llamadas.find(x => x.metodo === 'POST' && x.url === `${A}/asignaciones`);
    assert.deepStrictEqual(json(l.cuerpo), { empresaId: EMP, apartado: '3', sustanciaId: SUS3 });
    assert.ok(rutas(fetch).includes(`GET ${A}/asignaciones`));
});

test('asignaciones: un 409 llega al aviso y devuelve false', async () => {
    const { ctx } = cargarCat({ [`POST ${A}/asignaciones`]: { estado: 409, cuerpo: { error: 'Ya está asignada.' } } }, 'admin3');
    const ok = await ctx.datosApi.saveAssignmentToDB('Empresa Uno', '3', 'Aire acondicionado');
    assert.strictEqual(ok, false);
    assert.ok(avisos(ctx).some(a => a.text === 'Ya está asignada.'));
});

test('sustancias: addSubstance hace POST con el cuerpo exacto y recarga el catálogo y las cuotas', async () => {
    const { ctx, fetch } = cargarCat({ [`POST ${A}/sustancias`]: { estado: 201, cuerpo: sustancias[0] } });
    const r = await ctx.datosApi.addSubstance({ name: 'R-32', tariff: '2903.39', module: '1', refrigerant: 'R-32', gwp: 675 });
    assert.deepStrictEqual(json(r), { ok: true });
    const l = fetch.llamadas.find(x => x.metodo === 'POST' && x.url === `${A}/sustancias`);
    assert.deepStrictEqual(json(l.cuerpo), { nombre: 'R-32', fraccion: '2903.39', apartado: '1', pcg: 675, refrigerante: 'R-32' });
    assert.ok(rutas(fetch).includes(`GET ${A}/sustancias`));
    assert.ok(rutas(fetch).includes(`GET ${A}/cuotas`));
});

test('sustancias: addSubstance devuelve el error de la API', async () => {
    const { ctx } = cargarCat({ [`POST ${A}/sustancias`]: { estado: 400, cuerpo: { error: 'Capture el nombre.' } } });
    const r = await ctx.datosApi.addSubstance({ name: '', tariff: '1', module: '1', refrigerant: '', gwp: null });
    assert.deepStrictEqual(json(r), { ok: false, error: 'Capture el nombre.' });
});

test('sustancias: editSubstance manda solo los campos cambiados', async () => {
    const { ctx, fetch } = cargarCat({ [`PATCH ${A}/sustancias/${SUS1}`]: { estado: 200, cuerpo: { ...sustancias[0], pcg: 1500 } } });
    ctx.appState.substances[0].refrigerant = null;
    const r = await ctx.datosApi.editSubstance(SUS1, { name: 'HFC-134a', module: '1', tariff: '2903.39', refrigerant: '', gwp: 1500, confirmed: false });
    assert.deepStrictEqual(json(r), { ok: true });
    const l = fetch.llamadas.find(x => x.metodo === 'PATCH');
    assert.deepStrictEqual(json(l.cuerpo), { pcg: 1500 });
    for (const c of ['sustancias', 'cuotas', 'asignaciones', 'importaciones']) assert.ok(rutas(fetch).includes(`GET ${A}/${c}`), c);
});

test('sustancias: editSubstance sin cambios no llama a la API', async () => {
    const { ctx, fetch } = cargarCat();
    const r = await ctx.datosApi.editSubstance(SUS1, { name: 'HFC-134a', module: '1', tariff: '2903.39', refrigerant: ctx.appState.substances[0].refrigerant, gwp: 1430, confirmed: false });
    assert.deepStrictEqual(json(r), { ok: true, sinCambio: true });
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('anios: addFiscalYear hace POST { anio } y recarga años y bitácora', async () => {
    const { ctx, fetch } = cargarCat({ [`POST ${A}/anios`]: { estado: 201, cuerpo: { anio: 2031 } } });
    const r = await ctx.datosApi.addFiscalYear(2031);
    assert.deepStrictEqual(json(r), { ok: true });
    assert.deepStrictEqual(json(fetch.llamadas.find(x => x.metodo === 'POST').cuerpo), { anio: 2031 });
    assert.ok(rutas(fetch).includes(`GET ${A}/anios`));
});

test('anios: un 400 llega tal cual y NaN no se manda como número', async () => {
    const { ctx, fetch } = cargarCat({ [`POST ${A}/anios`]: { estado: 400, cuerpo: { error: 'Capture un año válido.' } } });
    const r = await ctx.datosApi.addFiscalYear(NaN);
    assert.deepStrictEqual(json(r), { ok: false, error: 'Capture un año válido.' });
    assert.strictEqual(typeof fetch.llamadas.find(x => x.metodo === 'POST').cuerpo.anio, 'string');
});

test('anios: editFiscalYear no llama a fetch', async () => {
    const { ctx, fetch } = cargarCat();
    const r = await ctx.datosApi.editFiscalYear('fy_2026', 2027);
    assert.deepStrictEqual(json(r), { ok: false, error: 'Los años fiscales no se editan. Agrega el año correcto.' });
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('anios: en modo API la vista no muestra "Editar" en los años', () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/views/years.js'], { modo: 'api', fetch: crearFetchFalso({}) });
    ctx.appState.fiscalYears = [ctx.traduccion.anio({ anio: 2026 })];
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion({ id: 'u1', usuario: 'jefe', rol: 'jefe', empresaId: null });
    const html = ctx.renderYears();
    assert.ok(html.includes('AF 2026'));
    assert.ok(html.includes('handleAddYear'));
    assert.ok(!html.includes('openEditYearModal'));
});

test('catálogo: la casilla de PCG confirmado se oculta (lo confirma el jefe con su botón) y confirmed solo no manda nada', async () => {
    const html = `<div id="edit-modal"><input id="edit-modal-id"><input id="edit-modal-type"><div id="edit-modal-title"></div>
<div id="edit-modal-name-container"></div><div id="edit-modal-name-label"></div><input id="edit-modal-input">
<div id="edit-modal-module-container"></div><select id="edit-modal-module"><option value="1">1</option></select><input id="edit-modal-tariff">
<div id="edit-modal-refrigerant-container"></div><input id="edit-modal-refrigerant"><div id="edit-modal-gwp-container"></div><input id="edit-modal-gwp">
<div id="edit-modal-gwp-pending" class="hidden"><div id="edit-modal-gwp-note"></div><label id="lbl"><input type="checkbox" id="edit-modal-gwp-confirmed"> PCG</label></div>
<div id="edit-modal-limit-container"></div><div id="edit-modal-date-container"></div><div id="edit-modal-limitco2-container"></div>
<div id="edit-modal-rtn-container"></div><div id="edit-modal-company-container"></div></div>`;
    const fetch = crearFetchFalso({});
    const { window, document } = cargarConDom(html, [...DEFAULT_FILES, 'js/modals/edit-delete.js']);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.appState.substances = [window.traduccion.sustancia({ ...sustancias[0], pcg: null, pcgConfirmado: false })];
    window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u1', usuario: 'jefa', rol: 'jefe', empresaId: null });
    window.openEditSubstanceModal(SUS1);
    assert.ok(document.getElementById('lbl').classList.contains('hidden'));
    const nota = document.getElementById('edit-modal-gwp-note').innerText;
    assert.ok(nota.includes('Confirmar PCG'), nota);
    assert.ok(nota.includes('un factor distinto también lo confirma'), nota);
    const s = window.appState.substances[0];
    const r = await window.datosApi.editSubstance(SUS1, { name: s.name, module: s.module, tariff: s.tariff, refrigerant: s.refrigerant, gwp: null, confirmed: true });
    assert.strictEqual(r.sinCambio, true);
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('cuotas: sin año fiscal activo no se manda nada y un 409 redibuja', async () => {
    const a = cargarCat();
    const ok = await a.ctx.datosApi.saveQuotaToDB('Empresa Uno', 'HFC-134a', 10, null, null);
    assert.strictEqual(ok, false);
    assert.strictEqual(a.fetch.llamadas.length, 0);
    assert.ok(avisos(a.ctx).some(x => x.text === 'Selecciona un año fiscal activo.'));
    const b = cargarCat({ [`POST ${A}/cuotas`]: { estado: 409, cuerpo: { error: 'Ya existe.' } } });
    let dibujos = 0;
    b.ctx.renderAll = () => { dibujos++; };
    assert.strictEqual(await b.ctx.datosApi.saveQuotaToDB('Empresa Uno', 'HFC-134a', 10, 2026, null), false);
    assert.strictEqual(dibujos, 1);
});

// ---- empresas y bajas ----
const empresaApi = (extra = {}) => ({ id: EMP, nombre: 'Empresa Uno', rtn: '0801-1999-000011', correo: 'a@b.hn', estado: 'activa', activo: true, bajaMotivo: null, bajaEn: null, creadaEn: '2026-01-01T00:00:00Z', representante: 'Ana', telefono: '9999-0000', direccion: 'Calle 1', ...extra });
const bajaApi = (tipo, id, accion = 'baja') => ({ tipo, id, accion, motivo: 'm', codigoCorto: tipo === 'empresa' ? 'AB12-CD34' : null });

test('empresas: updateCompany manda solo los campos cambiados, traducidos, y recarga empresas y bitácora', async () => {
    const { ctx, fetch } = cargarCat({ [`PATCH ${A}/empresas/${EMP}`]: { estado: 200, cuerpo: empresaApi() } });
    ctx.appState.companies = [ctx.traduccion.empresa(empresaApi())];
    const r = await ctx.datosApi.updateCompany(EMP, { name: 'Empresa  Dos', rtn: '0801-1999-000011', legalRep: 'Ana', email: 'z@b.hn', phone: '9999-0000', address: 'Calle 2' });
    assert.deepStrictEqual(json(r), { ok: true });
    const l = fetch.llamadas.find(x => x.metodo === 'PATCH');
    assert.deepStrictEqual(json(l.cuerpo), { nombre: 'Empresa Dos', correo: 'z@b.hn', direccion: 'Calle 2' });
    assert.ok(rutas(fetch).includes(`GET ${A}/empresas`));
    assert.ok(rutas(fetch).includes(`GET ${A}/bitacora`));
    for (const c of ['cuotas', 'importaciones', 'registro/solicitudes']) assert.ok(rutas(fetch).includes(`GET ${A}/${c}`), c);
});

test('empresas: una edición sin cambio de nombre recarga solo empresas y bitácora', async () => {
    const { ctx, fetch } = cargarCat({ [`PATCH ${A}/empresas/${EMP}`]: { estado: 200, cuerpo: empresaApi() } });
    ctx.appState.companies = [ctx.traduccion.empresa(empresaApi())];
    await ctx.datosApi.updateCompany(EMP, { name: 'Empresa Uno', address: 'Calle 2' });
    const gets = rutas(fetch).filter(x => x.startsWith('GET'));
    assert.deepStrictEqual([...new Set(gets)].sort(), [`GET ${A}/bitacora`, `GET ${A}/empresas`]);
});

test('empresas: updateCompany sin cambios no llama a la API; con campos degradados (null) no los toma por cambiados', async () => {
    const { ctx, fetch } = cargarCat();
    ctx.appState.companies = [ctx.traduccion.empresa(empresaApi({ representante: null, telefono: null, direccion: null }))];
    const r = await ctx.datosApi.updateCompany(EMP, { name: 'Empresa Uno', rtn: '0801-1999-000011', legalRep: '', email: 'a@b.hn', phone: '', address: '' });
    assert.deepStrictEqual(json(r), { ok: true, sinCambio: true });
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('empresas: updateCompany con 400 devuelve el error sin recargar; con 409 recarga', async () => {
    const a = cargarCat({ [`PATCH ${A}/empresas/${EMP}`]: { estado: 400, cuerpo: { error: 'RTN inválido.' } } });
    a.ctx.appState.companies = [a.ctx.traduccion.empresa(empresaApi())];
    assert.deepStrictEqual(json(await a.ctx.datosApi.updateCompany(EMP, { rtn: '1' })), { ok: false, error: 'RTN inválido.' });
    assert.ok(!rutas(a.fetch).includes(`GET ${A}/empresas`));
    const b = cargarCat({ [`PATCH ${A}/empresas/${EMP}`]: { estado: 409, cuerpo: { error: 'Hay otra operación en curso. Intenta de nuevo.' } } });
    b.ctx.appState.companies = [b.ctx.traduccion.empresa(empresaApi())];
    let dibujos = 0;
    b.ctx.renderAll = () => { dibujos++; };
    assert.strictEqual((await b.ctx.datosApi.updateCompany(EMP, { name: 'X' })).ok, false);
    assert.ok(rutas(b.fetch).includes(`GET ${A}/empresas`));
    assert.strictEqual(dibujos, 1);
});

test('bajas: cuerpo exacto para cada tipo y recarga según la operación', async () => {
    const casos = [
        ['company', EMP, 'empresa', EMP, ['empresas', 'sustancias', 'cuotas', 'asignaciones', 'importaciones']],
        ['substance', SUS1, 'sustancia', SUS1, ['sustancias', 'cuotas', 'asignaciones']],
        ['quota', CUO, 'cuota', CUO, ['cuotas']],
        ['assignment', `${EMP}|3|Aire acondicionado`, 'asignacion', ID, ['asignaciones']]
    ];
    for (const [kind, id, tipo, apiId, recarga] of casos) {
        for (const [metodo, ruta, accion] of [['deactivateEntity', 'bajas', 'baja'], ['reactivateEntity', 'reactivaciones', 'reactivacion']]) {
            const { ctx, fetch } = cargarCat({ [`POST ${A}/${ruta}`]: { estado: 200, cuerpo: bajaApi(tipo, apiId, accion) } });
            ctx.appState.companies = [ctx.traduccion.empresa(empresaApi())];
            ctx.appState.companies = ctx.traduccion.asignar(ctx.appState.companies, [asignacionApi]);
            const r = await ctx.datosApi[metodo](kind, id, 'Motivo');
            assert.strictEqual(r.ok, true, `${kind} ${metodo}`);
            const l = fetch.llamadas.find(x => x.metodo === 'POST' && x.url === `${A}/${ruta}`);
            assert.deepStrictEqual(json(l.cuerpo), { tipo, id: apiId, motivo: 'Motivo' }, `${kind} ${metodo}`);
            for (const c of recarga) assert.ok(rutas(fetch).includes(`GET ${A}/${c}`), `${kind} ${c}`);
        }
    }
});

test('bajas: tipo o asignación desconocidos no llaman a la API', async () => {
    const { ctx, fetch } = cargarCat();
    assert.strictEqual((await ctx.datosApi.deactivateEntity('otro', EMP, 'm')).ok, false);
    assert.strictEqual((await ctx.datosApi.deactivateEntity('assignment', `${EMP}|3|Nada`, 'm')).ok, false);
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('bajas: la baja de empresa pide el código TOTP, reintenta una vez y no se envía dos veces en paralelo', async () => {
    const { ctx, fetch } = cargarCat({
        [`POST ${A}/bajas`]: [{ estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } }, { estado: 200, cuerpo: bajaApi('empresa', EMP) }]
    });
    let pedidos = 0;
    ctx.pedirCodigoConfirmacion = async () => { pedidos++; return { confirmado: true }; };
    const [a, b] = await Promise.all([ctx.datosApi.deactivateEntity('company', EMP, 'm'), ctx.datosApi.deactivateEntity('company', EMP, 'm')]);
    assert.ok([a, b].some(x => x.ok === true));
    assert.ok([a, b].some(x => x.ok === false && x.error === ctx.clienteApi.MENSAJE_EN_CURSO));
    assert.strictEqual(fetch.llamadas.filter(l => l.url === `${A}/bajas`).length, 2);
});

test('bajas: un error 500 no toca el estado; un 409 recarga', async () => {
    const a = cargarCat({ [`POST ${A}/bajas`]: { estado: 500, cuerpo: { error: 'Falla (referencia 1).' } } });
    const antes = JSON.stringify(a.ctx.appState);
    assert.strictEqual((await a.ctx.datosApi.deactivateEntity('quota', CUO, 'm')).ok, false);
    assert.strictEqual(JSON.stringify(a.ctx.appState), antes);
    const b = cargarCat({ [`POST ${A}/bajas`]: { estado: 409, cuerpo: { error: 'Hay otra operación en curso. Intenta de nuevo.' } } });
    const r = await b.ctx.datosApi.deactivateEntity('quota', CUO, 'm');
    assert.deepStrictEqual(json(r), { ok: false, error: 'Hay otra operación en curso. Intenta de nuevo.' });
    assert.ok(rutas(b.fetch).includes(`GET ${A}/cuotas`));
});

test('bajas: deactivationBlocker avisa con los datos traducidos antes de pedir el motivo', () => {
    const { ctx } = cargarCat();
    ctx.appState.quotas = [ctx.traduccion.cuota(cuotaApi())];
    ctx.appState.imports = [{ id: 'i1', module: '1', company: 'Empresa Uno', type: 'HFC-134a', fiscalYear: 2026, status: 'aprobada', qty: 3 }];
    const b = ctx.deactivationBlocker('quota', CUO);
    assert.ok(typeof b === 'string' && b.includes('Anule primero'), String(b));
});

// ---- consultas: historial, bitácora, exportar y herramientas ----
const mov = (n, extra = {}) => ({ n, creadaEn: '2026-03-01T10:00:00Z', usuario: 'jefe', empresaId: EMP, empresaNombre: 'Empresa Uno', apartado: '1', tipo: 'cuota', accion: `Movimiento ${n}`, ...extra });

// fetch que además guarda la URL completa (con cadena de consulta).
function conUrls(rutasFalsas) {
    const base = crearFetchFalso(rutasFalsas);
    const urls = [];
    const f = (entrada, init) => { urls.push(String(entrada)); return base(entrada, init); };
    f.llamadas = base.llamadas;
    f.urls = urls;
    return f;
}
const JEFE_API = { id: 'u1', usuario: 'jefe', rol: 'jefe', empresaId: null };
const ING_API = { id: 'u2', usuario: 'ing', rol: 'ing', empresaId: null };

test('consultas: cargarHistorial pide la URL exacta con filtros y guarda lo traducido', async () => {
    const fetch = conUrls({
        [`GET ${A}/historial/empresas/${EMP}`]: {
            estado: 200,
            cuerpo: {
                movimientos: [mov(5)], siguiente: null,
                firmas: [{ folio: 'REG-1', tipo: 'Registro', decision: 'aprobada', creadaEn: '2026-03-01T10:00:00Z', codigoCorto: 'AB12-CD34', motivo: 'Cumple' }]
            }
        }
    });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    const r = await ctx.datosApi.cargarHistorial(EMP, { kind: 'cuota', from: '2026-01-01', to: '2026-03-31' });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(fetch.urls, [`${A}/historial/empresas/${EMP}?tipo=cuota&desde=2026-01-01&hasta=2026-03-31&limite=200`]);
    const h = ctx.appState.historial[EMP];
    assert.strictEqual(h.movimientos[0].action, 'Movimiento 5');
    assert.strictEqual(h.firmas[0].short, 'AB12-CD34');
    assert.strictEqual(h.firmas[0].label, 'Registro');
    // 'todos' y fechas vacías no se mandan
    await ctx.datosApi.cargarHistorial(EMP, { kind: 'todos', from: '', to: '' });
    assert.strictEqual(fetch.urls[1], `${A}/historial/empresas/${EMP}?limite=200`);
});

test('consultas: cargarBitacora con antesDe agrega la página siguiente y guarda el cursor', async () => {
    const fetch = conUrls({
        [`GET ${A}/bitacora`]: { estado: 200, cuerpo: { movimientos: [mov(99), mov(98)], siguiente: 98 } }
    });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    ctx.appState.auditLogs = [ctx.traduccion.movimiento(mov(100))];
    const r = await ctx.datosApi.cargarBitacora({ antesDe: 100 });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(fetch.urls, [`${A}/bitacora?antesDe=100&limite=200`]);
    assert.deepStrictEqual(ctx.appState.auditLogs.map(a => a.id), ['n100', 'n99', 'n98']);
    assert.strictEqual(ctx.appState.bitacoraSiguiente, 98);
});

test('consultas: un error al pedir más bitácora no toca lo cargado', async () => {
    const fetch = conUrls({ [`GET ${A}/bitacora`]: { estado: 500, cuerpo: { error: 'Falla.', idPeticion: 'p1' } } });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.auditLogs = [ctx.traduccion.movimiento(mov(100))];
    const r = await ctx.datosApi.cargarBitacora({ antesDe: 100 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ctx.appState.auditLogs.length, 1);
});

test('consultas: la vista de auditoría ofrece "Ver más" solo si hay cursor', () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/core/reports.js', 'js/views/audit.js'], { modo: 'api', fetch: crearFetchFalso({}) });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    ctx.appState.auditLogs = [ctx.traduccion.movimiento(mov(3))];
    assert.ok(!ctx.renderAudit().includes('cargarMasBitacora'));
    ctx.appState.bitacoraSiguiente = 3;
    assert.ok(ctx.renderAudit().includes('cargarMasBitacora'));
});

const HTML_DESCARGA = '<!doctype html><html><body></body></html>';

test('consultas: exportToExcel descarga el respaldo del servidor con el nombre de content-disposition y sin tocar XLSX', async () => {
    const fetch = conUrls({
        [`GET ${A}/exportar/respaldo`]: {
            estado: 200, cuerpo: 'contenido',
            encabezados: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="respaldo-2026-03-01.xlsx"' }
        }
    });
    const { window, document } = cargarConDom(HTML_DESCARGA, [...DEFAULT_FILES]);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.appState.usuarioSesion = window.traduccion.usuarioSesion(ING_API);
    let tocoXlsx = false;
    window.XLSX = new Proxy({}, { get() { tocoXlsx = true; return undefined; } });
    const creados = [];
    window.URL.createObjectURL = blob => { creados.push(blob); return 'blob:prueba'; };
    window.URL.revokeObjectURL = () => {};
    const clics = [];
    window.HTMLAnchorElement.prototype.click = function() { clics.push({ href: this.href, download: this.download }); };
    await window.exportToExcel();
    assert.deepStrictEqual(fetch.urls, [`${A}/exportar/respaldo`]);
    assert.strictEqual(creados.length, 1);
    assert.deepStrictEqual(clics, [{ href: 'blob:prueba', download: 'respaldo-2026-03-01.xlsx' }]);
    assert.strictEqual(tocoXlsx, false);
    assert.strictEqual(document.querySelectorAll('a[download]').length, 0, 'el enlace temporal se retira');
});

test('consultas: exportToExcel muestra el error de la API y no descarga', async () => {
    const fetch = conUrls({ [`GET ${A}/exportar/respaldo`]: { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.' } } });
    const { window } = cargarConDom(HTML_DESCARGA, [...DEFAULT_FILES]);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.appState.usuarioSesion = window.traduccion.usuarioSesion(ING_API);
    let creados = 0;
    window.URL.createObjectURL = () => { creados++; return 'blob:x'; };
    await window.exportToExcel();
    assert.strictEqual(creados, 0);
    assert.ok(JSON.stringify(window.__swalCalls).includes('No tienes permiso para esta acción.'));
});

test('consultas: verifySignatureChain en modo API devuelve los problemas aplanados y registros vacíos', async () => {
    const fetch = conUrls({
        [`POST ${A}/herramientas/cadenas/verificar`]: [
            { estado: 200, cuerpo: { tablas: [{ tabla: 'bitacora', problemas: [] }, { tabla: 'resoluciones', problemas: [] }, { tabla: 'bajas', problemas: [] }] } },
            { estado: 200, cuerpo: { tablas: [{ tabla: 'bitacora', problemas: [{ n: 7, id: 'x', problema: 'contenido' }] }, { tabla: 'resoluciones', problemas: [] }, { tabla: 'bajas', problemas: [] }] } }
        ]
    });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(ING_API);
    const limpio = JSON.parse(JSON.stringify(await ctx.datosApi.verifySignatureChain()));
    assert.strictEqual(limpio.ok, true);
    assert.deepStrictEqual(limpio.problemas, []);
    assert.deepStrictEqual(limpio.registros, []);
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, {});
    const roto = JSON.parse(JSON.stringify(await ctx.datosApi.verifySignatureChain()));
    assert.strictEqual(roto.ok, false);
    assert.deepStrictEqual(roto.problemas, [{ tabla: 'bitacora', n: 7, problema: 'contenido' }]);
});

test('consultas: renderTools en modo API oculta lo exclusivo de la demostración', () => {
    const ctx = loadApp(undefined, { modo: 'api', fetch: crearFetchFalso({ [`GET ${A}/herramientas/usuarios`]: { estado: 200, cuerpo: [] } }), localStorage: { utoh_state_v1: '{}' } });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(ING_API);
    const html = ctx.renderTools();
    assert.ok(!html.includes('Restaurar demostración'));
    assert.ok(!html.includes('Cargar respaldo'));
    assert.ok(!html.includes('Reintentar migración'));
    assert.ok(html.includes('Exportar a Excel'));
    assert.ok(html.includes('Verificar cadena de firmas'));
    assert.ok(html.includes('Restablecer acceso'));
});

test('consultas: el jefe en modo API solo ve "Restablecer acceso" en Herramientas y carga su lista', async () => {
    const fetch = conUrls({ [`GET ${A}/herramientas/usuarios`]: { estado: 200, cuerpo: [{ id: ID, usuario: 'admin.cuota', rol: 'admin1', empresaNombre: null, activo: true }] } });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    ctx.renderAll = () => {};
    const antes = ctx.renderTools();
    assert.ok(antes.includes('Restablecer acceso'));
    ['Exportar a Excel', 'Verificar cadena de firmas', 'Cargar respaldo', 'Restaurar demostración'].forEach(t => assert.ok(!antes.includes(t), t));
    await new Promise(r => setTimeout(r, 20));
    assert.ok(fetch.urls.some(u => u.includes('/herramientas/usuarios')));
    const html = ctx.renderTools();
    assert.ok(html.includes('admin.cuota'));
    assert.ok(html.includes('restablecerContrasenaUI') && html.includes('restablecerTotpUI'));
});

test('consultas: restablecer desde la pantalla lo puede pedir el jefe o el ing; un admin no llega a la API', async () => {
    for (const [usuario, llama] of [[JEFE_API, true], [ING_API, true], [{ id: 'u3', usuario: 'admin', rol: 'admin1', empresaId: null }, false]]) {
        const ctx = loadApp(undefined, { modo: 'api', fetch: crearFetchFalso({}) });
        ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(usuario);
        ctx.appState.usuariosHerramientas = [{ id: ID, usuario: 'admin.cuota', rol: 'admin1', empresaNombre: null, activo: true }];
        const llamadas = [];
        ctx.datos.restablecerContrasena = async id => { llamadas.push(['contrasena', id]); return { ok: true }; };
        ctx.datos.restablecerTotp = async id => { llamadas.push(['totp', id]); return { ok: true }; };
        await ctx.restablecerContrasenaUI(ID);
        await ctx.restablecerTotpUI(ID);
        assert.deepStrictEqual(llamadas.map(l => l[0]), llama ? ['contrasena', 'totp'] : [], usuario.rol);
    }
});

test('consultas: cargarUsuarios guarda la lista y la vista la muestra sin datos sensibles', async () => {
    const fetch = conUrls({ [`GET ${A}/herramientas/usuarios`]: { estado: 200, cuerpo: [{ id: ID, usuario: 'ecogas.honduras', rol: 'empresa', empresaNombre: 'Ecogas <b>', activo: true }] } });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(ING_API);
    const r = await ctx.datosApi.cargarUsuarios();
    assert.strictEqual(r.ok, true);
    const html = ctx.renderTools();
    assert.ok(html.includes('ecogas.honduras'));
    assert.ok(html.includes('Ecogas &lt;b&gt;'));
    assert.ok(html.includes('restablecerContrasenaUI') && html.includes('restablecerTotpUI'));
});

test('consultas: restablecerContrasena muestra la temporal una vez y nunca la guarda en appState', async () => {
    const fetch = conUrls({ [`POST ${A}/herramientas/usuarios/${ID}/restablecer-contrasena`]: { estado: 200, cuerpo: { temporal: 'Tmp-ABCDEFGH1234' } } });
    const { window } = cargarConDom(HTML_DESCARGA, [...DEFAULT_FILES]);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.appState.usuarioSesion = window.traduccion.usuarioSesion(ING_API);
    const r = await window.datosApi.restablecerContrasena(ID);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, {});
    const aviso = window.__swalCalls.map(c => c.args[0]).find(a => a && a.html);
    assert.ok(aviso, 'se muestra un aviso con la temporal');
    assert.ok(aviso.html.textContent.includes('Tmp-ABCDEFGH1234'));
    assert.ok(!JSON.stringify(window.appState).includes('Tmp-ABCDEFGH1234'));
    assert.ok(!JSON.stringify(r).includes('Tmp-ABCDEFGH1234'));
});

test('consultas: restablecerTotp envía el cuerpo vacío y devuelve el error de la API', async () => {
    const fetch = conUrls({
        [`POST ${A}/herramientas/usuarios/${ID}/restablecer-totp`]: [{ estado: 200, cuerpo: { ok: true } }, { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.' } }]
    });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(ING_API);
    assert.strictEqual((await ctx.datosApi.restablecerTotp(ID)).ok, true);
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, {});
    const mal = await ctx.datosApi.restablecerTotp(ID);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(mal)), { ok: false, error: 'No tienes permiso para esta acción.' });
});

test('consultas: renderHistory en modo API pide el historial al abrir y lo muestra', async () => {
    const fetch = conUrls({ [`GET ${A}/historial/empresas/${EMP}`]: { estado: 200, cuerpo: { movimientos: [mov(5, { accion: 'Cuota <i>' })], siguiente: null, firmas: [] } } });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    ctx.appState.companies = [ctx.traduccion.empresa(empresaApi())];
    let redibujos = 0;
    ctx.renderAll = () => { redibujos++; };
    ctx.appState.historyCompanyId = EMP;
    const antes = ctx.renderHistory();
    assert.ok(antes.includes('Cargando'));
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(fetch.urls.length, 1);
    assert.ok(redibujos >= 1);
    const html = ctx.renderHistory();
    assert.ok(html.includes('Cuota &lt;i&gt;'));
    // Sin cambio de filtros no se vuelve a pedir
    assert.strictEqual(fetch.urls.length, 1);
});

// ---- consultas: páginas, avisos y descartes ----
test('consultas: cargarHistorial guarda el cursor y "Ver más" agrega sin repetir con los mismos filtros', async () => {
    const fetch = conUrls({
        [`GET ${A}/historial/empresas/${EMP}`]: [
            { estado: 200, cuerpo: { movimientos: [mov(10), mov(9)], siguiente: 9, firmas: [] } },
            { estado: 200, cuerpo: { movimientos: [mov(9), mov(8)], siguiente: null, firmas: [] } }
        ]
    });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    await ctx.datosApi.cargarHistorial(EMP, { kind: 'todos' });
    assert.strictEqual(ctx.appState.historial[EMP].siguiente, 9);
    await ctx.datosApi.cargarHistorial(EMP, { kind: 'todos', antesDe: 9 });
    assert.strictEqual(fetch.urls[1], `${A}/historial/empresas/${EMP}?antesDe=9&limite=200`);
    assert.deepStrictEqual(ctx.appState.historial[EMP].movimientos.map(a => a.id), ['n10', 'n9', 'n8']);
    assert.strictEqual(ctx.appState.historial[EMP].siguiente, null);
});

test('consultas: la vista del historial avisa y ofrece "Ver más" mientras hay más, también al imprimir', async () => {
    const fetch = conUrls({ [`GET ${A}/historial/empresas/${EMP}`]: { estado: 200, cuerpo: { movimientos: [mov(10)], siguiente: 10, firmas: [] } } });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    ctx.appState.companies = [ctx.traduccion.empresa(empresaApi())];
    ctx.renderAll = () => {};
    ctx.appState.historyCompanyId = EMP;
    ctx.renderHistory();
    await new Promise(r => setTimeout(r, 20));
    const html = ctx.renderHistory();
    assert.ok(html.includes('Se muestran los movimientos más recientes; hay más.'));
    assert.ok(html.includes('cargarMasHistorial'));
    ctx.appState.historial[EMP].siguiente = null;
    const sin = ctx.renderHistory();
    assert.ok(!sin.includes('hay más.') && !sin.includes('cargarMasHistorial'));
});

test('consultas: una recarga de la bitácora durante "Ver más" descarta la página vieja', async () => {
    let liberar;
    const espera = new Promise(r => { liberar = r; });
    const f2 = crearFetchFalso({
        [`GET ${A}/bitacora`]: peticion => ({ estado: 200, cuerpo: peticion.cuerpo === 'vieja' ? { movimientos: [mov(50)], siguiente: 50 } : { movimientos: [mov(200)], siguiente: 200 } })
    });
    const envuelto = (entrada, init) => (String(entrada).includes('antesDe') ? espera.then(() => f2(entrada, Object.assign({}, init, { body: '"vieja"' }))) : f2(entrada, init));
    const ctx = loadApp(undefined, { modo: 'api', fetch: envuelto });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    const pagina = ctx.datosApi.cargarBitacora({ antesDe: 100 });
    await ctx.datosApi.recargar(['bitacora']);
    assert.strictEqual(ctx.appState.bitacoraSiguiente, 200);
    liberar();
    await pagina;
    assert.deepStrictEqual(ctx.appState.auditLogs.map(a => a.id), ['n200']);
    assert.strictEqual(ctx.appState.bitacoraSiguiente, 200);
});

test('consultas: el reporte de auditoría impreso avisa que es parcial si hay cursor', () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/core/reports.js'], { modo: 'api', fetch: crearFetchFalso({}) });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion(JEFE_API);
    ctx.appState.auditLogs = [ctx.traduccion.movimiento(mov(3))];
    let html = '';
    ctx.document.getElementById = () => ({ set innerHTML(v) { html = v; }, get innerHTML() { return html; } });
    ctx.document.body = { classList: { add() {}, remove() {} } };
    ctx.print = () => {};
    ctx.printReport('audit');
    assert.ok(!html.includes('Reporte parcial'));
    ctx.appState.bitacoraSiguiente = 3;
    ctx.printReport('audit');
    assert.ok(html.includes('Reporte parcial'));
});

test('consultas: exportToExcel con 401 no muestra el aviso de error', async () => {
    const fetch = conUrls({ [`GET ${A}/exportar/respaldo`]: { estado: 401, cuerpo: { error: 'No hay sesión.' } } });
    const { window } = cargarConDom(HTML_DESCARGA, [...DEFAULT_FILES]);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.alTerminarSesion = () => {};
    window.appState.usuarioSesion = window.traduccion.usuarioSesion(ING_API);
    await window.exportToExcel();
    assert.ok(!JSON.stringify(window.__swalCalls).includes('No se pudo exportar'));
});
