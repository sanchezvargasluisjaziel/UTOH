'use strict';
// Detalles menores de la auditoría general del 29 de diciembre de 2026: una prueba por cada uno.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const { crearFetchFalso } = require('./fetch-falso');
const { formularioDe, escribir, llenarModal } = require('./formulario-valido');

const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PANTALLAS = ['js/core/qr.js', 'js/core/reports.js', 'js/views/quotas.js', 'js/views/module1.js', 'js/views/module2.js', 'js/views/module3.js', 'js/views/companies.js',
    'js/views/substances.js', 'js/views/years.js', 'js/views/audit.js', 'js/views/login.js', 'js/views/sesion.js', 'js/views/company-portal.js',
    'js/modals/import-modal.js', 'js/modals/edit-delete.js', 'js/modals/receipt.js'];
const A = '/api/v1';
const $ = (d, id) => d.getElementById(id);
const oculto = (d, id) => $(d, id).classList.contains('hidden');
const avisos = w => w.__swalCalls.map(c => c.args[0]).filter(Boolean);
const textoDeAvisos = w => avisos(w).map(a => [a.titleText, a.text, a.inputLabel].filter(Boolean).join(' ')).join('\n');

// app.js arranca solo con DOMContentLoaded: aquí se carga sin ese arranque, que cada prueba hace a mano.
function cargar(opciones) {
    const { window, document } = cargarConDom(HTML, [...DEFAULT_FILES, ...PANTALLAS], opciones);
    const escuchar = window.addEventListener;
    window.addEventListener = (tipo, ...resto) => (tipo === 'DOMContentLoaded' ? undefined : escuchar.call(window, tipo, ...resto));
    // eval no comparte las constantes entre archivos: app.js usa la lista de pestañas de state.js.
    const pestanas = /^const tabs = .*;$/m.exec(fs.readFileSync(path.join(ROOT, 'js/core/state.js'), 'utf8'))[0];
    window.eval(pestanas + '\n' + fs.readFileSync(path.join(ROOT, 'js/core/app.js'), 'utf8'));
    window.addEventListener = escuchar;
    return { window, document };
}

function demo(usuario, opciones) {
    const { window, document } = cargar(opciones);
    window.elegirDatos('demo');
    window.datosDemo.iniciar();
    window.setSession(usuario);
    return { window, document };
}
function api(rol, rutas = {}, opciones) {
    const { window, document } = cargar(opciones);
    window.fetch = crearFetchFalso(rutas);
    window.elegirDatos('api');
    window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u1', usuario: 'alguien', rol, empresaId: null });
    return { window, document, fetch: window.fetch };
}
const pendienteM1 = (extra = {}) => ({
    id: 'i-p', module: '1', company: 'FrioMax S.A.', companyId: 'c1', type: 'R-22', tariff: '2903.71.00.00', qty: 1, orderDate: '2026-12-20', arrivalDate: '2026-12-28',
    fiscalYear: 2026, status: 'pendiente', requestFolio: 'SOL-IMP-2026-M1-000900', requestedAt: '2026-12-20T10:00:00.000Z', form: null, adjuntos: [], ...extra
});

// ---------- 1. auditoría en el celular ----------

test('la tabla de auditoría se desplaza sola y no corta los movimientos', () => {
    const { window, document } = demo('u_jefe');
    window.appState.activeTab = 'audit';
    window.renderAll();
    const tabla = document.querySelector('#main-content table');
    assert.ok(tabla.parentElement.classList.contains('overflow-x-auto'));
    assert.ok(tabla.querySelector('tbody td:last-child').classList.contains('break-words'));
});

// ---------- 2. detalle de una importación ya resuelta ----------

test('el detalle de una importación anulada muestra la anulación y no lo que pasaría al aprobarla', () => {
    const { window, document } = demo('u_jefe');
    window.appState.imports.unshift(pendienteM1({
        status: 'anulada', resolution: { decision: 'aprobada', reason: 'Cumple', by: 'jefe', at: '2026-12-21T10:00:00.000Z', signature: 'x', short: 'FD-1' },
        anulacion: { decision: 'anulada', reason: 'Se canceló <b>el</b> pedido', by: 'jefe', at: '2026-12-22T10:00:00.000Z', signature: 'y', short: 'FD-2222' }
    }));
    window.openRequestDetail('importacion', 'i-p');
    const cuerpo = $(document, 'request-detail-body');
    assert.match(cuerpo.textContent, /Anulada/);
    assert.match(cuerpo.textContent, /Se canceló <b>el<\/b> pedido/);
    assert.match(cuerpo.textContent, /FD-2222/);
    assert.doesNotMatch(cuerpo.textContent, /Después de aprobar/);
    assert.doesNotMatch(cuerpo.textContent, /Reglas/);
});

test('el detalle de una pendiente sigue mostrando el impacto y las reglas', () => {
    const { window, document } = demo('u_jefe');
    window.appState.imports.unshift(pendienteM1());
    window.openRequestDetail('importacion', 'i-p');
    assert.match($(document, 'request-detail-body').textContent, /Después de aprobar/);
    assert.match($(document, 'request-detail-body').textContent, /Reglas/);
});

// ---------- 3. qué se vuelve a pedir ----------

test('resolver un registro vuelve a pedir cuotas e importaciones; una importación, los años', () => {
    const { window } = api('jefe');
    const c = window.datosApi.COLECCIONES_POR_OPERACION;
    assert.deepStrictEqual([...c.solicitudes].sort(), ['bitacora', 'cuotas', 'empresas', 'importaciones', 'solicitudes']);
    assert.deepStrictEqual([...c.importaciones].sort(), ['anios', 'bitacora', 'cuotas', 'importaciones']);
});

// ---------- 4. selector de año fiscal ----------

test('al agregar un año fiscal, el selector queda en ese año', async () => {
    const { window, document } = demo('u_jefe');
    window.appState.activeTab = 'years';
    window.renderAll();
    $(document, 'new_fy_input').value = '2031';
    await window.handleAddYear({ preventDefault() {} });
    assert.strictEqual($(document, 'global-fiscal-year').value, '2031');
});

test('al enviar una solicitud de un año recién abierto, el selector queda en ese año', async () => {
    const { window, document } = demo('u_c1');
    const u = window.appState.users.find(x => x.role === 'empresa' && window.can(x, 'requestImport', '2'));
    window.setSession(u.id);
    window.renderAll();
    window.appState.fiscalYears = window.appState.fiscalYears.filter(y => y.year !== window.currentFiscalYear());
    window.renderAll();
    const hoy = window.currentFiscalYear();
    window.openModuleImportModal('2');
    llenarModal(document, '2');
    escribir(document, 'modal_ashrae', 'R-X');
    $(document, 'modal_order_date').value = `${hoy}-12-20`;
    $(document, 'modal_arrival_date').value = `${hoy}-12-28`;
    const antes = window.appState.imports.length;
    await window.handleImportSubmit({ preventDefault() {} });
    assert.strictEqual(window.appState.imports.length, antes + 1, JSON.stringify(avisos(window)));
    assert.strictEqual(window.appState.imports[0].fiscalYear, hoy);
    assert.strictEqual($(document, 'global-fiscal-year').value, String(hoy));
});

// ---------- 5. una acción rechazada actualiza la pantalla ----------

test('si la solicitud ya no estaba pendiente, el detalle se cierra y la lista se actualiza', async () => {
    const { window, document } = demo('u_jefe', { swalResult: { isConfirmed: true, value: 'Motivo' } });
    window.appState.imports.unshift(pendienteM1());
    window.openRequestDetail('importacion', 'i-p');
    window.resolveImportRequest = async () => { window.appState.imports[0].status = 'cancelada'; return { ok: false, error: 'La solicitud ya no está pendiente.' }; };
    let dibujos = 0;
    window.renderAll = () => { dibujos++; };
    await window.decideRequest('importacion', 'i-p', 'aprobada');
    assert.ok(oculto(document, 'request-detail-modal'));
    assert.ok(dibujos > 0);
});

test('si la decisión falla y sigue pendiente, el detalle queda abierto con los datos al día', async () => {
    const { window, document } = demo('u_jefe', { swalResult: { isConfirmed: true, value: 'Motivo' } });
    window.appState.imports.unshift(pendienteM1());
    window.openRequestDetail('importacion', 'i-p');
    window.resolveImportRequest = async () => { window.appState.imports[0].tariff = '9999.99.99.99'; return { ok: false, error: 'La cantidad supera la cuota.' }; };
    await window.decideRequest('importacion', 'i-p', 'aprobada');
    assert.ok(!oculto(document, 'request-detail-modal'));
    assert.match($(document, 'request-detail-body').textContent, /9999\.99\.99\.99/);
    assert.strictEqual($(document, 'request-detail-approve').disabled, false);
});

test('si no se pudo anular, la lista se actualiza', async () => {
    const { window } = demo('u_jefe', { swalResult: { isConfirmed: true, value: 'Motivo' } });
    window.annulImport = async () => ({ ok: false, error: 'Solo se puede anular una importación aprobada.' });
    let dibujos = 0;
    window.renderAll = () => { dibujos++; };
    await window.annulImportPrompt(window.appState.imports[0].id);
    assert.ok(dibujos > 0);
});

// ---------- 6. los filtros no pasan de un usuario a otro ----------

function ponerFiltros(w) {
    w.reportFilters.mod1 = '3';
    w.reportFilters.auditCompany = 'c1';
    w.historyFilters.kind = 'baja';
    Object.assign(w.appState, { inboxFilter: { status: 'aprobada' }, historyCompanyId: 'c1', statusFilter: { 1: 'anulada' }, showBajas: { quotas: true } });
}
function sinFiltros(w) {
    assert.strictEqual(w.reportFilters.mod1, 'all');
    assert.strictEqual(w.reportFilters.auditCompany, 'all');
    assert.strictEqual(w.historyFilters.kind, 'todos');
    for (const k of ['inboxFilter', 'historyCompanyId', 'statusFilter', 'showBajas']) assert.ok(!w.appState[k], k);
}

test('demostración: al salir, entrar o cambiar de usuario se quitan los filtros', async () => {
    const { window } = demo('u_jefe');
    ponerFiltros(window);
    await window.logout();
    sinFiltros(window);
    ponerFiltros(window);
    await window.switchDemoUser('u_admin_cuota');
    sinFiltros(window);
    ponerFiltros(window);
    assert.strictEqual((await window.login('jefe', 'Demo2026!')).ok, true);
    sinFiltros(window);
});

test('conectado: al terminar la sesión se quitan los filtros', () => {
    const { window } = api('jefe');
    ponerFiltros(window);
    window.datosApi.vaciar();
    sinFiltros(window);
});

// ---------- 7. fecha de alta en el Excel ----------

test('la fecha de alta de una empresa sale en hora local', () => {
    const ctx = loadApp();
    const iso = '2026-12-30T03:30:00.000Z';
    const d = new Date(iso);
    const p = n => String(n).padStart(2, '0');
    ctx.appState.companies[0].createdAt = iso;
    ctx.appState.companies[1].createdAt = '2026-05-04';
    const filas = ctx.buildExportSheets(ctx.appState.users.find(u => u.role === 'jefe')).Empresas;
    assert.strictEqual(filas[0]['Fecha de alta'], `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
    assert.strictEqual(filas[1]['Fecha de alta'], '2026-05-04');
});

// ---------- 8. ventanas e insignias con teclado y lector de pantalla ----------

test('todas las ventanas son diálogos con título, y Escape cierra las de consulta y edición', () => {
    const { window, document } = demo('u_jefe');
    for (const v of document.querySelectorAll('[id$="-modal"]')) {
        assert.strictEqual(v.getAttribute('role'), 'dialog', v.id);
        assert.strictEqual(v.getAttribute('aria-modal'), 'true', v.id);
        assert.ok($(document, v.getAttribute('aria-labelledby')), v.id + ' sin título');
    }
    for (const id of ['edit-modal', 'receipt-modal', 'import-db-modal']) {
        $(document, id).classList.remove('hidden');
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.ok(oculto(document, id), id);
        const cerrar = document.querySelector(`#${id} [data-accion^="close"]`);
        assert.ok(cerrar.getAttribute('aria-label') === 'Cerrar', id);
    }
});

test('la insignia de estado que abre el detalle es un botón; la que no, solo texto', () => {
    const ctx = loadApp();
    assert.match(ctx.statusBadge('aprobada', { id: 'i1', status: 'aprobada' }), /^<button type="button"[^>]*data-accion="showResolutionDetail"[^>]*>Aprobada<\/button>$/);
    assert.match(ctx.statusBadge('aprobada'), /^<span/);
});

// ---------- 9. comprobante histórico que después se anuló ----------

test('verificar: un comprobante histórico cuyo estado cambió también lo avisa', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'verificar.html'), 'utf8');
    const codigo = 'FD-A1F3-9C0E-77B2-04DD';
    const { window, document } = cargarConDom(html, ['js/core/helpers.js', 'js/core/validators.js', 'js/core/tco2.js'].filter(f => f !== 'js/core/helpers.js'),
        { url: `http://localhost/verificar.html?c=${codigo}` });
    window.registrarAccion = () => {};
    window.eval(fs.readFileSync(path.join(ROOT, 'js/core/helpers.js'), 'utf8'));
    window.fetch = crearFetchFalso({
        [`GET ${A}/verificar/${codigo}`]: {
            estado: 200, cuerpo: {
                codigoCorto: codigo, contrato: 1, importada: true, firmado: null, firma: null, idLlave: null, fechaOriginal: '2026-01-02',
                comprobante: {
                    folio: 'UTOH-2026-M1-1', folioSolicitud: 'x', decision: 'aprobada', estadoActual: 'anulada', empresa: 'X', apartado: '1', sustancia: 'R-22', descripcion: null,
                    fraccion: null, cantidad: 1, tco2: null, fechaOrden: '2026-01-02', anioFiscal: 2026
                }
            }
        },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: 'x', idLlave: 'y' } }
    });
    window.eval(fs.readFileSync(path.join(ROOT, 'js/verificar.js'), 'utf8'));
    await window.verificacionLista;
    assert.ok(!oculto(document, 'status-warning'));
    assert.match($(document, 'status-warning').textContent, /Estado actual: Anulada/);
});

// ---------- 10. doble clic ----------

// Llama dos veces seguidas y cuenta cuántas llegaron a la capa de datos.
async function dosVeces(window, operacion, accion, respuesta = { ok: true }) {
    let n = 0;
    window[operacion] = () => { n++; return new Promise(r => setTimeout(() => r(respuesta), 5)); };
    await Promise.all([accion(), accion()]);
    const primera = n;
    await accion();
    assert.strictEqual(n, primera + 1, 'al terminar se puede volver a usar');
    return primera;
}
const EVENTO = { preventDefault() {} };

test('un doble clic no guarda dos veces una cuota, una sustancia, un año ni una edición', async () => {
    const { window, document } = demo('u_jefe');
    window.appState.activeTab = 'quotas';
    window.renderAll();
    window.renderAll = () => {};
    $(document, 'quota_company').value = 'FrioMax S.A.';
    $(document, 'quota_limit').value = '5';
    assert.strictEqual(await dosVeces(window, 'saveQuotaToDB', () => window.handleQuotaSubmit(EVENTO), true), 1);

    $(document, 'main-content').innerHTML = window.renderSubstances();
    assert.strictEqual(await dosVeces(window, 'addSubstance', () => window.handleAddSubstance(EVENTO)), 1);

    $(document, 'main-content').innerHTML = window.renderYears();
    $(document, 'new_fy_input').value = '2032';
    assert.strictEqual(await dosVeces(window, 'addFiscalYear', () => window.handleAddYear(EVENTO)), 1);

    window.openEditQuotaModal(window.appState.quotas[0].id);
    assert.strictEqual(await dosVeces(window, 'editQuota', () => window.saveEdit()), 1);
});

test('un doble clic no cancela dos veces la misma solicitud de importación', async () => {
    const { window } = demo('u_c1');
    window.renderAll = () => {};
    window.customConfirm = (t, m, si) => si();
    assert.strictEqual(await dosVeces(window, 'cancelImportRequest', () => { window.portalCancelImport('i-p'); return new Promise(r => setTimeout(r, 20)); }), 1);
});

// ---------- 11. salir sin que el servidor lo confirme ----------

test('salir: si el servidor no lo confirma se avisa y se puede reintentar', async () => {
    const { window, fetch, document } = api('jefe', { [`POST ${A}/auth/salir`]: [{ red: true }, { estado: 200, cuerpo: { ok: true } }] });
    await window.doLogout();
    assert.strictEqual(fetch.llamadas.filter(l => l.url === `${A}/auth/salir`).length, 2);
    assert.match(textoDeAvisos(window), /No se pudo cerrar la sesión en el servidor/);
    assert.ok($(document, 'login_identifier'));
});

test('salir: con la sesión ya terminada (401) no se avisa nada', async () => {
    const { window } = api('jefe', { [`POST ${A}/auth/salir`]: { estado: 401, cuerpo: { error: 'No hay sesión.' } } });
    await window.doLogout();
    assert.strictEqual(textoDeAvisos(window), '');
});

test('salir desde el segundo factor también avisa', async () => {
    const { window, document } = api('jefe', { [`POST ${A}/auth/salir`]: { red: true } }, { swalResult: { isConfirmed: false } });
    await window.renderPantallaSesion('falta_totp');
    document.querySelector('[data-accion="salirDeSesion"]').click();
    await new Promise(r => setTimeout(r, 30));
    assert.match(textoDeAvisos(window), /No se pudo cerrar la sesión en el servidor/);
    assert.ok($(document, 'login_identifier'));
});

// ---------- 12. sello del comprobante ----------

test('un comprobante sin sello guardado no inventa uno', () => {
    const { window, document } = demo('u_jefe');
    const imp = window.appState.imports.find(i => i.status === 'aprobada');
    delete imp.authCode;
    window.openReceiptById(imp.id);
    assert.strictEqual($(document, 'rec_auth_hash').innerText, '---');
});

// ---------- 13. hora de los movimientos migrados ----------

test('los movimientos migrados llevan la hora local', () => {
    const ctx = loadApp();
    const iso = '2026-12-30T03:30:00.000Z';
    const d = new Date(iso);
    const p = n => String(n).padStart(2, '0');
    const st = ctx.migrateV1toV2({ companies: [{ id: 'c', name: 'X' }], quotas: [{ company: 'X' }] }, { now: iso });
    assert.strictEqual(st.auditLogs[0].timestamp, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`);
});

// ---------- 14. motivo de hasta 500 caracteres ----------

test('el motivo se limita a 500 caracteres y la pantalla lo dice', async () => {
    const { window } = demo('u_jefe', { swalResult: { isConfirmed: true, value: 'ok' } });
    await window.askReason('Título', { label: 'Motivo' });
    const d = avisos(window).pop();
    assert.match(d.inputLabel, /500/);
    assert.strictEqual(String(d.inputAttributes.maxlength), '500');
    assert.match(d.inputValidator('x'.repeat(501)), /500 caracteres/);
    assert.strictEqual(d.inputValidator('x'.repeat(500)), undefined);
    const sin = loadApp(undefined, { noSwal: true });
    sin.alert = () => {};
    sin.prompt = () => 'x'.repeat(501);
    assert.strictEqual(await sin.askReason('T'), null);
});

// ---------- 15. textos para la empresa ----------

test('la empresa sin cuota lee qué hacer, y el aviso de envío habla de la UTOH', async () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    $(document, 'modal_order_date').value = '2040-06-01';
    window.onOrderDateOrCompanyChange();
    const texto = $(document, 'mod1_quota_available_text').innerText;
    assert.match(texto, /Tu empresa no tiene cuota/);
    assert.doesNotMatch(texto, /Asigne/);
    const fuente = fs.readFileSync(path.join(ROOT, 'js/modals/import-modal.js'), 'utf8');
    assert.match(fuente, /enviada\. La UTOH la revisará\./);
});

// ---------- 16 y 21. acceso y registro ----------

test('el correo del registro tiene el mismo límite que el servidor', () => {
    const { window, document } = demo('nadie');
    window.renderAuthScreen('register');
    assert.strictEqual($(document, 'reg_email').getAttribute('maxlength'), '320');
});

test('el motivo de un registro rechazado termina en un solo punto', async () => {
    for (const motivo of ['Datos falsos', 'Datos falsos.']) {
        const { window, document } = demo('nadie');
        window.login = async () => ({ ok: false, reason: 'empresa_rechazada', detail: { reason: motivo } });
        window.renderAuthScreen('login');
        $(document, 'login_identifier').value = 'x';
        $(document, 'login_password').value = 'y';
        await window.handleLoginSubmit(EVENTO);
        assert.match(textoDeAvisos(window), /Motivo: Datos falsos\. Puedes volver/);
    }
});

// ---------- 17. datos guardados dañados ----------

test('si lo guardado en el navegador está dañado se conserva una copia', () => {
    for (const danado of ['{"companies": [', '{"companies": {}}']) {
        const ctx = loadApp(undefined, { localStorage: { utoh_state_v2: danado } });
        ctx.savePersistedState();
        assert.strictEqual(ctx.localStorage.getItem('utoh_state_v2_danado'), danado);
        assert.notStrictEqual(ctx.localStorage.getItem('utoh_state_v2'), danado);
    }
    assert.strictEqual(loadApp().localStorage.getItem('utoh_state_v2_danado'), null);
});

// ---------- 18. catálogo: solo lo que el rol puede editar ----------

test('cada encargado solo ve su clasificación al agregar, con los campos que le tocan', () => {
    const opciones = d => Array.from($(d, 'sub_module').options).map(o => o.value);
    for (const [id, mod] of [['u_admin_cuota', '1'], ['u_admin_sincuota', '2'], ['u_admin_equipos', '3']]) {
        const { window, document } = demo(id);
        $(document, 'main-content').innerHTML = window.renderSubstances();
        assert.deepStrictEqual(opciones(document), [mod]);
        assert.strictEqual(oculto(document, 'sub_ref_wrap'), mod !== '3');
        assert.strictEqual(oculto(document, 'sub_gwp_wrap'), mod === '3');
    }
    const { window, document } = demo('u_jefe');
    $(document, 'main-content').innerHTML = window.renderSubstances();
    assert.deepStrictEqual(opciones(document), ['1', '2', '3']);
});

// ---------- 19. pestaña al recargar ----------

test('al recargar o volver a entrar, cada quien cae en su pantalla de inicio', async () => {
    const { window } = demo('u_jefe');
    window.renderAll();
    assert.strictEqual(window.appState.activeTab, 'requests');
    window.appState.activeTab = 'years';
    await window.doLogout();
    window.setSession('u_admin_cuota');
    window.renderAll();
    assert.strictEqual(window.appState.activeTab, 'requests');
});

// ---------- 20. respaldo con registros incompletos ----------

test('cargar un respaldo rechaza sustancias, movimientos y solicitudes incompletos', () => {
    const ctx = loadApp();
    const base = () => { const r = {}; ctx.PERSISTED_KEYS.forEach(k => { r[k] = JSON.parse(JSON.stringify(ctx.appState[k])); }); return r; };
    assert.strictEqual(ctx.buildStateFromBackup(base()).error, undefined);
    const con = (k, x) => { const r = base(); r[k].push(x); return ctx.buildStateFromBackup(r).error || ''; };
    assert.match(con('substances', { id: 's', module: '1' }), /^substances\[\d+\]/);
    assert.match(con('substances', { id: 's', name: 'X', module: '9' }), /^substances\[\d+\]/);
    assert.match(con('auditLogs', {}), /^auditLogs\[\d+\]/);
    assert.match(con('registrationRequests', { id: 'r' }), /^registrationRequests\[\d+\]/);
});

// ---------- 21. cuotas en una laptop ----------

test('las tablas de cuotas juntan TM y TCO₂eq para que quepan Disponible y Acciones', () => {
    const { window, document } = demo('u_jefe');
    for (const tab of ['quotas', 'mod1']) {
        window.appState.activeTab = tab;
        window.renderAll();
        const titulos = Array.from(document.querySelector('#main-content table').querySelectorAll('th')).map(t => t.textContent.trim());
        assert.strictEqual(titulos.length, 8, tab);
        assert.match(titulos[6], /Disponible/);
        assert.strictEqual(titulos[7], 'Acciones');
        const fila = document.querySelector('#main-content table tbody tr');
        assert.strictEqual(fila.children.length, 8);
        assert.match(fila.children[2].textContent, /TCO₂eq/);
    }
});

// ---------- 22. verificador interno ----------

test('el encargado sabe que el verificador solo busca en su apartado', () => {
    const { window, document } = api('admin2');
    $(document, 'verify_folio_input').value = 'UTOH-2026-M1-1';
    window.verifyTrackingFolio();
    assert.match($(document, 'verify_folio_result').textContent, /tu apartado/);
    const jefe = demo('u_jefe');
    $(jefe.document, 'verify_folio_input').value = 'UTOH-2026-M1-1';
    jefe.window.verifyTrackingFolio();
    assert.doesNotMatch($(jefe.document, 'verify_folio_result').textContent, /tu apartado/);
});

// ---------- 23. la demostración aplica las mismas reglas que el servidor ----------

const comoJefe = async ctx => { ctx.renderAll = () => {}; assert.strictEqual((await ctx.login('jefe', 'Demo2026!')).ok, true); return ctx; };

test('demostración: decimales exactos en cuotas, PCG y carga de gas', async () => {
    const ctx = await comoJefe(loadApp());
    const q = ctx.appState.quotas[0];
    const cuota = (limit, limitCO2 = null) => ctx.validateQuotaData({ company: q.company, substance: q.substance, year: q.year, limit, limitCO2 });
    assert.strictEqual(cuota(9000.01), null);
    assert.strictEqual(cuota(9000.001), 'La cuota admite máximo 2 decimales.');
    assert.strictEqual(cuota(9000, 99999999.123), 'La cuota en TCO₂eq admite máximo 2 decimales.');
    const sus = gwp => ctx.validateSubstanceData({ name: 'Nueva', tariff: '2903.71.00.00', module: '1', gwp });
    assert.strictEqual(sus(1.12345), null);
    assert.strictEqual(sus(1.123456), 'El factor TCO₂eq admite máximo 5 decimales.');
});

const empresaDe = (ctx, mod) => ctx.appState.users.find(u => u.role === 'empresa' && ctx.can(u, 'requestImport', mod));
function solicitudDemo(ctx, mod, extra) {
    const s = ctx.appState.substances.find(x => String(x.module) === mod);
    return { module: mod, substance: s.name, tariff: s.tariff, qty: 1, orderDate: '2026-12-20', arrivalDate: '2026-12-28', form: formularioDe(mod), ...extra };
}

test('demostración: la empresa solo abre el año fiscal en curso o el siguiente', async () => {
    const ctx = loadApp(undefined, { now: Date.parse('2026-12-29T18:00:00Z') });
    ctx.setSession(empresaDe(ctx, '2').id);
    ctx.appState.fiscalYears = ctx.appState.fiscalYears.filter(y => y.year === 2025);
    const pedir = f => ctx.submitImportRequest(solicitudDemo(ctx, '2', { orderDate: `${f}-06-01`, arrivalDate: `${f}-06-20` }));
    assert.strictEqual((await pedir(2028)).error, 'El Año Fiscal 2028 no está abierto. Revisa la fecha de orden.');
    assert.strictEqual((await pedir(2024)).error, 'El Año Fiscal 2024 no está abierto. Revisa la fecha de orden.');
    for (const a of [2025, 2026, 2027]) assert.strictEqual((await pedir(a)).ok, true, String(a));
});

test('demostración: la carga de gas admite 5 decimales', async () => {
    const ctx = loadApp();
    ctx.setSession(empresaDe(ctx, '3').id);
    const con = kg => ctx.submitImportRequest(solicitudDemo(ctx, '3', { productDescription: 'Split', condition: 'nuevo', itemKind: 'equipo', brand: 'LG', origin: 'Corea', gasSubstanceId: 'otro', gasLabel: 'Sin gas', gasChargeKg: kg }));
    assert.strictEqual((await con('1.123456')).error, 'La carga de gas admite máximo 5 decimales.');
    assert.strictEqual((await con('1.12345')).ok, true);
});

test('demostración: ningún motivo pasa de 500 caracteres', async () => {
    const ctx = await comoJefe(loadApp());
    const largo = 'x'.repeat(501);
    const s = ctx.appState;
    s.imports.unshift(pendienteM1());
    s.registrationRequests.push({ id: 'r-p', folio: 'SOL-REG-2026-000900', companyId: 'c1', module: '2', status: 'pendiente', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const aprobada = s.imports.find(i => i.status === 'aprobada');
    const errores = [
        await ctx.resolveImportRequest('i-p', 'rechazada', largo),
        await ctx.resolveRegistration('r-p', 'rechazada', largo),
        await ctx.annulImport(aprobada.id, largo),
        await ctx.deactivateEntity('company', s.companies[0].id, largo),
        await ctx.deactivateEntity('quota', s.quotas[0].id, largo),
        await ctx.reactivateEntity('company', s.companies[0].id, largo)
    ].map(r => r.error);
    assert.deepStrictEqual(errores, Array(6).fill('El motivo no puede exceder 500 caracteres.'));
});

test('demostración: guardar sin cambiar nada no deja movimiento', async () => {
    const ctx = await comoJefe(loadApp());
    const s = ctx.appState;
    const antes = s.auditLogs.length;
    const c = s.companies[0];
    const q = s.quotas[0];
    const x = s.substances.find(y => String(y.module) === '1' && y.gwp);
    const datosEmpresa = { name: c.name, rtn: c.rtn, legalRep: c.legalRep, email: c.email, phone: c.phone, address: c.address };
    const datosSustancia = { name: x.name, module: String(x.module), tariff: x.tariff, refrigerant: x.refrigerant || '', gwp: Number(x.gwp), confirmed: false };
    assert.strictEqual((await ctx.updateCompany(c.id, datosEmpresa)).sinCambio, true);
    assert.strictEqual((await ctx.editQuota(q.id, Number(q.limit), q.limitCO2 === undefined ? null : q.limitCO2)).sinCambio, true);
    assert.strictEqual((await ctx.editSubstance(x.id, datosSustancia)).sinCambio, true);
    await ctx.saveQuotaToDB(q.company, q.substance, Number(q.limit), Number(q.year), q.limitCO2 === undefined ? null : q.limitCO2);
    assert.strictEqual(s.auditLogs.length, antes);
    assert.ok(!(await ctx.updateCompany(c.id, { ...datosEmpresa, phone: '9999-0000' })).sinCambio);
    assert.strictEqual(s.auditLogs.length, antes + 1);
});

test('demostración: borrar el correo de la empresa también lo quita de su usuario', async () => {
    const ctx = await comoJefe(loadApp());
    const c = ctx.appState.companies[0];
    const u = ctx.appState.users.find(x => x.companyId === c.id);
    const generado = u.email;
    // Sin correo en la empresa, editar otra cosa no toca el del usuario.
    c.email = '';
    await ctx.updateCompany(c.id, { email: '', phone: '1' });
    assert.strictEqual(u.email, generado);
    await ctx.updateCompany(c.id, { email: 'nuevo@x.com' });
    assert.strictEqual(u.email, 'nuevo@x.com');
    await ctx.updateCompany(c.id, { email: '' });
    assert.strictEqual(u.email, '');
});

test('demostración: la baja de una empresa deja un movimiento por cada solicitud cancelada', async () => {
    const ctx = await comoJefe(loadApp());
    const s = ctx.appState;
    const c = s.companies[0];
    s.imports.unshift(pendienteM1({ company: c.name, companyId: c.id }));
    s.registrationRequests.push({ id: 'r-p', folio: 'SOL-REG-2026-000900', companyId: c.id, module: '2', status: 'pendiente', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString() });
    assert.strictEqual((await ctx.deactivateEntity('company', c.id, 'Cierre')).ok, true);
    const filas = s.auditLogs.filter(a => a.kind === 'cancelacion').map(a => [a.action, a.moduleId, a.companyId]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(filas)).sort(), [
        [`Canceló la solicitud de importación [SOL-IMP-2026-M1-000900] de "${c.name}" porque la empresa se dio de baja`, '1', c.id],
        [`Canceló la solicitud de registro [SOL-REG-2026-000900] de "${c.name}" porque la empresa se dio de baja`, '2', c.id]
    ]);
    assert.strictEqual(s.auditLogs[0].kind, 'baja');
});

test('una sustancia que solo se usa como gas de un equipo cuenta como usada', () => {
    const ctx = loadApp();
    const x = ctx.appState.substances.find(y => String(y.module) === '2');
    ctx.appState.imports = [{ id: 'e', module: '3', type: 'Split', gasSubstanceId: x.id }];
    assert.strictEqual(ctx.countSubstanceUsage(x.name, '2').imports, 1);
});

// ---------- 24. restablecer el segundo factor ----------

test('si no se cerraron las sesiones al restablecer el segundo factor, se avisa', async () => {
    const ruta = `POST ${A}/herramientas/usuarios/u9/restablecer-totp`;
    for (const cerradas of [true, false]) {
        const { window } = api('jefe', { [ruta]: { estado: 200, cuerpo: { ok: true, sesionesCerradas: cerradas } }, [`GET ${A}/bitacora`]: { estado: 200, cuerpo: { movimientos: [], siguiente: null } } });
        window.appState.usuariosHerramientas = [{ id: 'u9', usuario: 'ana', rol: 'admin1', activo: true }];
        await window.restablecerTotpUI('u9');
        assert.strictEqual(/siguen abiertas/.test(textoDeAvisos(window)), !cerradas);
    }
});
