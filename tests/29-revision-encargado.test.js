'use strict';
// Paso del encargado: el administrador del apartado revisa antes de que el jefe decida.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const { crearFetchFalso } = require('./fetch-falso');
const { formularioDe } = require('./formulario-valido');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const DAY = 24 * 3600000;
const A = '/api/v1';
const usuario = (ctx, nombre) => ctx.appState.users.find(u => u.username === nombre);
const como = (ctx, nombre) => ctx.setSession(usuario(ctx, nombre).id);
const plano = x => JSON.parse(JSON.stringify(x));

// Demostración con una solicitud de cada tipo en el apartado 1.
async function preparar(now = NOW) {
    const ctx = loadApp(DEFAULT_FILES, { now });
    ctx.appState.registrationRequests = ctx.appState.registrationRequests.filter(r => r.status !== 'pendiente');
    ctx.appState.imports = ctx.appState.imports.filter(i => i.status !== 'pendiente');
    const r = await ctx.submitRegistration({ name: 'Frio Nuevo S.A.', rtn: '08011999123456', legalRep: 'Ana', email: 'a@x.com', phone: '1', address: 'TGU', password: 'una frase de prueba', modules: ['1'] });
    ctx.setSession('u_c1');
    const i = await ctx.submitImportRequest({ module: '1', substance: 'R-134a', tariff: '2903.39', qty: 100, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe('1', 100) });
    assert.ok(r.ok && i.ok);
    return { ctx, solicitudes: { registro: r.requests[0], importacion: i.imp } };
}
const resolver = (ctx, tipo, id, decision = 'aprobada') => (tipo === 'registro' ? ctx.resolveRegistration(id, decision, 'Decide el jefe') : ctx.resolveImportRequest(id, decision, 'Decide el jefe'));

for (const tipo of ['registro', 'importacion']) {
    test(`${tipo}: el encargado aprueba, sigue pendiente y el jefe decide`, async () => {
        const { ctx, solicitudes } = await preparar();
        const s = solicitudes[tipo];
        como(ctx, 'admin.cuota');
        assert.deepStrictEqual(plano(await ctx.reviewRequest(tipo, s.id, 'recomendada')), { ok: true });
        assert.strictEqual(s.status, 'pendiente');
        assert.deepStrictEqual(plano(s.review), { opinion: 'recomendada', reason: '', by: 'admin.cuota', at: '2026-12-01T12:00:00.000Z' });
        assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'recomendada')).error, 'La solicitud ya tiene la revisión del encargado.');
        // Aprobar de verdad sigue siendo solo del jefe.
        assert.strictEqual((await resolver(ctx, tipo, s.id)).ok, false);
        como(ctx, 'jefe');
        assert.strictEqual((await resolver(ctx, tipo, s.id)).ok, true);
        assert.strictEqual(s.status, 'aprobada');
        const revisiones = ctx.appState.auditLogs.filter(a => a.kind === 'revision');
        assert.strictEqual(revisiones.length, 1);
        assert.match(revisiones[0].action, /^Dio su aprobación como encargado a la solicitud de (registro|importación) \[SOL-/);
    });

    test(`${tipo}: "no recomendada" pide motivo y no impide que el jefe apruebe`, async () => {
        const { ctx, solicitudes } = await preparar();
        const s = solicitudes[tipo];
        como(ctx, 'admin.cuota');
        for (const motivo of [undefined, null, '  ']) assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'no_recomendada', motivo)).error, 'El motivo es obligatorio.');
        assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'no_recomendada', 'x'.repeat(501))).error, 'El motivo no puede exceder 500 caracteres.');
        assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'aprobada', 'x')).error, 'Dictamen no válido.');
        assert.strictEqual(s.review, undefined);
        assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'no_recomendada', ' Falta la ficha ')).ok, true);
        assert.strictEqual(s.review.reason, 'Falta la ficha');
        como(ctx, 'jefe');
        assert.strictEqual((await resolver(ctx, tipo, s.id)).ok, true);
    });

    test(`${tipo}: solo el encargado de ese apartado`, async () => {
        const { ctx, solicitudes } = await preparar();
        const s = solicitudes[tipo];
        for (const [quien, error] of [['admin.sincuota', 'No se encontró la solicitud.'], ['admin.equipos', 'No se encontró la solicitud.'],
            ['jefe', 'No tienes permiso para esta acción.'], ['ing.sistemas', 'No tienes permiso para esta acción.'], ['friomax.sa', 'No tienes permiso para esta acción.']]) {
            como(ctx, quien);
            assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'recomendada')).error, error, quien);
        }
        ctx.setSession(null);
        assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'recomendada')).ok, false);
        assert.strictEqual(s.review, undefined);
    });

    test(`${tipo}: el jefe decide sin esperar y queda asentado; después ya no se revisa`, async () => {
        const { ctx, solicitudes } = await preparar();
        const s = solicitudes[tipo];
        como(ctx, 'jefe');
        assert.strictEqual((await resolver(ctx, tipo, s.id, 'rechazada')).ok, true);
        assert.match(ctx.appState.auditLogs.find(a => a.kind === 'revision').action, /^Decidió sin la revisión del encargado/);
        como(ctx, 'admin.cuota');
        assert.strictEqual((await ctx.reviewRequest(tipo, s.id, 'recomendada')).error, 'La solicitud ya no está pendiente.');
    });
}

test('un registro con el plazo cumplido ya no se revisa', async () => {
    const { ctx, solicitudes } = await preparar();
    solicitudes.registro.expiresAt = new Date(NOW - DAY).toISOString();
    como(ctx, 'admin.cuota');
    assert.strictEqual((await ctx.reviewRequest('registro', solicitudes.registro.id, 'recomendada')).error, 'La solicitud ya venció.');
});

test('avisos y contador: primero al encargado de ese apartado y luego al jefe', async () => {
    const { ctx, solicitudes } = await preparar();
    const jefe = usuario(ctx, 'jefe'), a1 = usuario(ctx, 'admin.cuota'), a2 = usuario(ctx, 'admin.sincuota'), ing = usuario(ctx, 'ing.sistemas');
    const avisos = u => Array.from(ctx.loginNotices(u, null), x => x.msg);
    assert.deepStrictEqual([jefe, a1, a2, ing].map(u => ctx.pendingRequestsCount(u)), [0, 2, 0, 0]);
    assert.deepStrictEqual(avisos(a1), ['Tienes 2 solicitudes por revisar']);
    assert.deepStrictEqual(avisos(a2), []);
    assert.deepStrictEqual(avisos(ing), []);
    assert.deepStrictEqual(avisos(jefe), ['Hay 2 solicitudes en revisión de los encargados']);
    como(ctx, 'admin.cuota');
    await ctx.reviewRequest('importacion', solicitudes.importacion.id, 'recomendada');
    assert.deepStrictEqual([jefe, a1].map(u => ctx.pendingRequestsCount(u)), [1, 1]);
    assert.deepStrictEqual(avisos(a1), ['Tienes 1 solicitud por revisar']);
    assert.deepStrictEqual(avisos(jefe), ['Tienes 1 solicitud lista para decidir', 'Hay 1 solicitud en revisión del encargado']);
});

test('la empresa no ve la revisión en su historial; el personal sí', async () => {
    const { ctx, solicitudes } = await preparar();
    const s = solicitudes.importacion;
    como(ctx, 'admin.cuota');
    await ctx.reviewRequest('importacion', s.id, 'no_recomendada', 'Observación interna');
    const ve = () => ctx.companyHistory(s.companyId, {}).some(a => a.action.includes('Observación interna'));
    assert.strictEqual(ve(), true);
    assert.strictEqual(ctx.companyHistory(s.companyId, { kind: 'revision' }).length, 1);
    ctx.setSession('u_c1');
    assert.strictEqual(ve(), false);
    assert.strictEqual(ctx.companyHistory(s.companyId, { kind: 'revision' }).length, 0);
});

// ---------- pantalla ----------

const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
function pantalla(quien, opciones) {
    const { window, document } = cargarConDom(HTML, DEFAULT_FILES, opciones);
    window.elegirDatos('demo');
    window.datosDemo.iniciar();
    window.renderAll = () => {};
    como(window, quien);
    // La demostración no trae pendientes con formulario: una resuelta del apartado 2 vuelve a pendiente.
    const imp = window.appState.imports.find(i => i.form && String(i.module) === '2');
    imp.status = 'pendiente';
    delete imp.resolution;
    return { window, document, imp };
}
const espera = () => new Promise(r => setTimeout(r, 20));

test('detalle: el encargado ve sus botones, los documentos y a la persona; al enviar se cierra', async () => {
    const { window, document, imp } = pantalla('admin.sincuota');
    assert.match(window.renderRequests(), /data-tipo="importacion"[^>]*>Revisar</);
    window.openRequestDetail('importacion', imp.id);
    const cuerpo = document.getElementById('request-detail-body').innerHTML;
    assert.ok(cuerpo.includes(imp.form.personaAutorizada));
    assert.strictEqual(document.getElementById('request-detail-approve'), null);
    assert.strictEqual(document.getElementById('request-detail-reject'), null);
    const enviar = document.getElementById('request-detail-recommend');
    assert.strictEqual(enviar.textContent, 'Aprobar y enviar al Jefe');
    enviar.click();
    enviar.click();
    await espera();
    assert.strictEqual(imp.review.opinion, 'recomendada');
    assert.ok(document.getElementById('request-detail-modal').classList.contains('hidden'));
    // Ya revisada: solo consulta.
    window.openRequestDetail('importacion', imp.id);
    assert.strictEqual(document.getElementById('request-detail-actions').innerHTML, '');
    assert.match(document.getElementById('request-detail-body').textContent, /Encargado del apartado: Aprobada/);
});

test('detalle: cancelar la confirmación o el motivo no envía nada', async () => {
    const { window, document, imp } = pantalla('admin.sincuota', { swalResult: { isConfirmed: false } });
    window.openRequestDetail('importacion', imp.id);
    document.getElementById('request-detail-recommend').click();
    await espera();
    document.getElementById('request-detail-not-recommended').click();
    await espera();
    assert.strictEqual(imp.review, undefined);
    assert.ok(!document.getElementById('request-detail-modal').classList.contains('hidden'));
});

test('detalle: el jefe ve la opinión escapada, o el aviso de que sigue con el encargado, y siempre puede decidir', async () => {
    const { window, document, imp } = pantalla('jefe');
    window.openRequestDetail('importacion', imp.id);
    const cuerpo = () => document.getElementById('request-detail-body');
    assert.match(cuerpo().textContent, /En revisión del encargado\. Puedes decidir sin esperar/);
    assert.ok(document.getElementById('request-detail-approve') && document.getElementById('request-detail-reject'));
    assert.strictEqual(document.getElementById('request-detail-recommend'), null);
    imp.review = { opinion: 'no_recomendada', reason: '<img src=x>', by: '<b>admin</b>', at: '2026-12-01T12:00:00.000Z' };
    window.openRequestDetail('importacion', imp.id);
    assert.match(cuerpo().textContent, /Encargado del apartado: No recomendada.*Motivo: <img src=x>.*Por <b>admin<\/b>/s);
    assert.strictEqual(cuerpo().querySelector('img'), null);
    assert.ok(document.getElementById('request-detail-approve'));
    assert.match(window.renderRequests(), /No recomendada/);
});

test('el encargado de otro apartado no tiene botones aunque abra el detalle', () => {
    const { window, document, imp } = pantalla('admin.equipos');
    window.openRequestDetail('importacion', imp.id);
    assert.strictEqual(document.getElementById('request-detail-actions').innerHTML, '');
    assert.ok(!document.getElementById('request-detail-body').innerHTML.includes(imp.form.personaAutorizada));
});

test('el filtro del historial no le ofrece a la empresa el tipo de la revisión', async () => {
    const { ctx } = await preparar();
    ctx.renderAll = () => {};
    ctx.setSession('u_c1');
    assert.ok(!ctx.renderHistory().includes('Revisión del encargado'));
    como(ctx, 'jefe');
    assert.ok(ctx.renderHistory().includes('Seleccione una empresa'));
    ctx.setHistoryCompany('c1');
    assert.ok(ctx.renderHistory().includes('Revisión del encargado'));
});

test('al personal se le marcan los documentos agregados después de la revisión; a la empresa no', () => {
    const { window, imp } = pantalla('jefe');
    const MARCA = 'Agregado después de la revisión del encargado';
    imp.adjuntos = [{ id: 'a', tipo: 'factura', nombre: 'a.pdf', tamano: 1, creadoEn: '2026-12-01T10:00:00.000Z' }, { id: 'b', tipo: 'otro', nombre: 'b.pdf', tamano: 1, creadoEn: '2026-12-01T14:00:00.000Z' }];
    assert.ok(!window.renderDocumentos(imp).includes(MARCA));
    imp.review = { opinion: 'recomendada', reason: '', by: 'admin.sincuota', at: '2026-12-01T12:00:00.000Z' };
    assert.strictEqual(window.renderDocumentos(imp).split(MARCA).length, 2);
    window.setSession(window.appState.users.find(u => u.companyId === imp.companyId).id);
    assert.ok(!window.renderDocumentos(imp).includes(MARCA));
});

test('si la revisión llega mientras el jefe decide, se le muestra antes de volver a decidir', async () => {
    const { window, document, imp } = pantalla('jefe');
    window.openRequestDetail('importacion', imp.id);
    let vista;
    window.askReason = async () => 'Cumple';
    window.datos.resolveImportRequest = async (id, decision, motivo, revisionVista) => {
        vista = revisionVista;
        imp.review = { opinion: 'no_recomendada', reason: 'Falta la ficha', by: 'admin.sincuota', at: '2026-12-01T12:00:00.000Z' };
        return { ok: false, error: 'El encargado acaba de enviar su revisión. Léela antes de decidir.' };
    };
    await window.decideRequest('importacion', imp.id, 'aprobada');
    assert.strictEqual(vista, false);
    assert.match(document.getElementById('request-detail-body').textContent, /No recomendada.*Falta la ficha/s);
    await window.decideRequest('importacion', imp.id, 'aprobada');
    assert.strictEqual(vista, true);
});

// ---------- modo API ----------

const ID = '11111111-1111-4111-8111-111111111111';
function api(rutas) {
    const fetch = crearFetchFalso({
        [`GET ${A}/registro/solicitudes`]: { estado: 200, cuerpo: [] },
        [`GET ${A}/importaciones`]: { estado: 200, cuerpo: [] },
        [`GET ${A}/bitacora`]: { estado: 200, cuerpo: { movimientos: [] } },
        ...rutas
    });
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.appState.usuarioSesion = ctx.traduccion.usuarioSesion({ id: 'u1', usuario: 'a', rol: 'admin1', empresaId: null });
    ctx.renderAll = () => {};
    return { ctx, fetch, urls: () => fetch.llamadas.map(l => `${l.metodo} ${l.url}`) };
}

for (const [tipo, ruta, lista] of [['registro', 'registro/solicitudes', 'registro/solicitudes'], ['importacion', 'importaciones', 'importaciones']]) {
    test(`API ${tipo}: manda dictamen y motivo a su ruta y recarga`, async () => {
        const { ctx, fetch, urls } = api({ [`POST ${A}/${ruta}/${ID}/revisar`]: { estado: 200, cuerpo: {} } });
        assert.deepStrictEqual(plano(await ctx.reviewRequest(tipo, ID, 'no_recomendada', ' Falta ')), { ok: true });
        assert.deepStrictEqual(plano(fetch.llamadas.find(l => l.metodo === 'POST').cuerpo), { dictamen: 'no_recomendada', motivo: 'Falta' });
        assert.ok(urls().includes(`GET ${A}/${lista}`) && urls().includes(`GET ${A}/bitacora`));
    });

    test(`API ${tipo}: con 409 recarga; con 400, 500 o sin red no`, async () => {
        for (const [respuesta, recarga] of [[{ estado: 409, cuerpo: { error: 'La solicitud ya no está pendiente.' } }, true], [{ estado: 400, cuerpo: { error: 'x' } }, false],
            [{ estado: 500, cuerpo: { error: 'x' } }, false], [{ red: true }, false]]) {
            const { ctx, urls } = api({ [`POST ${A}/${ruta}/${ID}/revisar`]: respuesta });
            assert.strictEqual((await ctx.reviewRequest(tipo, ID, 'recomendada')).ok, false);
            assert.strictEqual(urls().includes(`GET ${A}/${lista}`), recarga);
        }
    });
}

test('traducción: la revisión llega a la forma de la demostración', () => {
    const { ctx } = api({});
    const revision = { dictamen: 'no_recomendada', motivo: 'Falta', por: 'admin.cuota', creadaEn: '2026-12-01T12:00:00.000Z' };
    const esperado = { opinion: 'no_recomendada', reason: 'Falta', by: 'admin.cuota', at: '2026-12-01T12:00:00.000Z' };
    assert.deepStrictEqual(plano(ctx.traduccion.solicitud({ id: '1', revision }).review), esperado);
    assert.deepStrictEqual(plano(ctx.traduccion.importacion({ id: '1', revision }).review), esperado);
    assert.strictEqual(ctx.traduccion.solicitud({ id: '1', revision: null }).review, undefined);
    assert.strictEqual(ctx.traduccion.importacion({ id: '1', revision: null }).review, undefined);
});
