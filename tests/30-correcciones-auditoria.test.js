'use strict';
// Fallos encontrados en la auditoría general del 29 de diciembre de 2026: una prueba por cada uno.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const { crearFetchFalso } = require('./fetch-falso');
const { escribir, llenarModal } = require('./formulario-valido');

const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PANTALLAS = ['js/core/reports.js', 'js/views/module3.js', 'js/views/substances.js', 'js/views/login.js', 'js/views/sesion.js', 'js/views/company-portal.js',
    'js/modals/import-modal.js', 'js/modals/edit-delete.js', 'js/modals/receipt.js'];
const $ = (d, id) => d.getElementById(id);
const oculto = (d, id) => $(d, id).classList.contains('hidden');

function demo(usuario) {
    const { window, document } = cargarConDom(HTML, [...DEFAULT_FILES, ...PANTALLAS]);
    window.elegirDatos('demo');
    window.datosDemo.iniciar();
    window.renderAll = () => {};
    window.setSession(usuario);
    return { window, document };
}
function api(rol, rutas = {}) {
    const { window, document } = cargarConDom(HTML, [...DEFAULT_FILES, ...PANTALLAS]);
    window.fetch = crearFetchFalso(rutas);
    window.elegirDatos('api');
    window.renderAll = () => {};
    window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u1', usuario: 'alguien', rol, empresaId: null });
    return { window, document };
}
const enviar = w => w.handleImportSubmit({ preventDefault() {} });

// ---------- la fecha de orden no cambia la sustancia elegida ----------

test('cambiar la fecha de orden conserva la sustancia elegida y es la que se envía', async () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    const sel = $(document, 'modal_type_select_mod1');
    assert.notStrictEqual(sel.value, 'R-134a', 'la prueba necesita elegir otra que no sea la primera');
    escribir(document, 'modal_type_select_mod1', 'R-134a');
    llenarModal(document, '1');
    escribir(document, 'modal_ashrae', 'Mezcla propia');
    const arancel = $(document, 'modal_tariff').value;
    escribir(document, 'modal_order_date', $(document, 'modal_order_date').value.slice(0, 8) + '15');
    assert.strictEqual(sel.value, 'R-134a');
    assert.strictEqual($(document, 'modal_tariff').value, arancel);
    assert.strictEqual($(document, 'modal_ashrae').value, 'Mezcla propia');
    escribir(document, 'modal_arrival_date', '2027-12-30');
    await enviar(window);
    assert.strictEqual(window.appState.imports[0].type, 'R-134a');
});

test('apartados 2 y 3: la fecha tampoco cambia la sustancia, el equipo ni si es parte o equipo', () => {
    for (const mod of ['2', '3']) {
        const { window, document } = demo('u_c1');
        const u = window.appState.users.find(x => x.role === 'empresa' && window.can(x, 'requestImport', mod));
        window.setSession(u.id);
        window.openModuleImportModal(mod);
        const sel = $(document, `modal_type_select_mod${mod}`);
        const otra = sel.options[2].value;
        escribir(document, sel.id, otra);
        if (mod === '3') escribir(document, 'modal_item_kind', 'parte');
        escribir(document, 'modal_order_date', '2026-12-20');
        assert.strictEqual(sel.value, otra);
        if (mod === '3') assert.strictEqual($(document, 'modal_item_kind').value, 'parte');
    }
});

test('si la sustancia elegida no tiene cuota en el año de la nueva fecha, hay que volver a elegir', () => {
    const { window, document } = demo('u_c1');
    window.appState.quotas.push({ id: 'q-x', company: 'FrioMax S.A.', substance: 'R-22', year: 2031, limit: 10, limitCO2: null });
    window.openModuleImportModal('1');
    escribir(document, 'modal_type_select_mod1', 'R-134a');
    escribir(document, 'modal_order_date', '2031-06-01');
    assert.strictEqual($(document, 'modal_type_select_mod1').value, '');
    assert.strictEqual($(document, 'modal_tariff').value, '');
    // Al abrir otra vez empieza en la primera opción, como siempre.
    window.openModuleImportModal('1');
    assert.notStrictEqual($(document, 'modal_type_select_mod1').value, '');
});

test('teclear el año pasa por años sin cuota: al llegar al correcto sigue la sustancia elegida', () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    escribir(document, 'modal_type_select_mod1', 'R-134a');
    const arancel = $(document, 'modal_tariff').value;
    for (const f of ['0002-12-20', '0020-12-20', '0202-12-20', '2026-12-20']) escribir(document, 'modal_order_date', f);
    assert.strictEqual($(document, 'modal_type_select_mod1').value, 'R-134a');
    assert.strictEqual($(document, 'modal_tariff').value, arancel);
    // Lo recordado es de este formulario: al abrirlo de nuevo empieza de cero.
    window.openModuleImportModal('1');
    assert.notStrictEqual($(document, 'modal_type_select_mod1').value, 'R-134a');
});

// ---------- registro repetido: el jefe ve lo que reemplaza ----------

const bloque = (nombre, correo) => ({ nombre, correo, rtn: '0801-1990-100009', representante: 'Persona ' + nombre, telefono: '1', direccion: 'TGU' });
function conRegistroRepetido(rol, bloques) {
    const { window, document } = api(rol);
    window.appState.companies = [{ id: 'e1', name: 'Vieja S.A.', rtn: '0801-1990-100009', email: 'vieja@x.com', assignments: [] }];
    window.appState.registrationRequests = [window.traduccion.solicitud({
        id: 's1', folio: 'SOL-REG-2026-000009', empresaId: 'e1', apartado: '1', estado: 'pendiente', creadaEn: '2026-12-29T10:00:00Z', venceEn: '2027-01-03T10:00:00Z',
        resolucion: null, revision: null, reutiliza: true, ...bloques
    })];
    window.openRequestDetail('registro', 's1');
    return $(document, 'request-detail-body');
}

test('registro repetido: el jefe ve los datos nuevos junto a los actuales y el aviso de la contraseña', () => {
    const cuerpo = conRegistroRepetido('jefe', { anterior: bloque('Vieja S.A.', 'vieja@x.com'), propuesta: bloque('<b>Nueva</b> S.A.', 'nueva@x.com') });
    const texto = cuerpo.textContent;
    for (const t of ['Vieja S.A.', '<b>Nueva</b> S.A.', 'vieja@x.com', 'nueva@x.com', 'contraseña']) assert.ok(texto.includes(t), t);
    assert.strictEqual(cuerpo.querySelector('b b'), null, 'lo que escribió la empresa va escapado');
    // Solo se marcan los datos que cambian.
    assert.deepStrictEqual(Array.from(cuerpo.querySelectorAll('[data-cambia]'), e => e.dataset.cambia), ['nombre', 'correo', 'representante']);
});

test('registro repetido: el encargado recibe el aviso, sin los datos que son solo del jefe', () => {
    const texto = conRegistroRepetido('admin1', { anterior: null, propuesta: null }).textContent;
    assert.match(texto, /ya existe/);
    assert.match(texto, /solo el Jefe/i);
});

// ---------- año fiscal ----------

test('el año fiscal inicial es el de hoy, no uno fijo', () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/views/login.js', 'js/core/app.js'], { now: new Date(2027, 0, 2, 9).getTime() });
    const sel = { value: '', add(o) { if (o.selected) this.value = String(o.value); } };
    ctx.Option = class { constructor(t, v) { this.value = v; } };
    ctx.document.getElementById = id => (id === 'global-fiscal-year' ? sel : null);
    ctx.appState.fiscalYears = [{ year: 2026 }, { year: 2027 }, { year: 2050 }];
    ctx.updateGlobalDropdowns();
    assert.strictEqual(sel.value, '2027');
    // Sin el año en curso, el anterior más cercano; nunca uno futuro.
    ctx.appState.fiscalYears = [{ year: 2025 }, { year: 2026 }, { year: 2050 }];
    sel.value = '';
    ctx.updateGlobalDropdowns();
    assert.strictEqual(String(sel.value), '2026');
    ctx.document.getElementById = () => null;
    assert.strictEqual(ctx.getActiveFiscalYear(), 2027);
    assert.strictEqual(ctx.calculateFiscalYear(''), 2027);
});

test('el 1 de enero todavía es el año fiscal anterior', () => {
    const ctx = loadApp(DEFAULT_FILES, { now: new Date(2027, 0, 1, 9).getTime() });
    assert.strictEqual(ctx.getActiveFiscalYear(), 2026);
});

// ---------- verificador interno ----------

function verificar(window, document, folio) {
    window.openVerifyFolioModal();
    $(document, 'verify_folio_input').value = folio;
    window.verifyTrackingFolio();
    return $(document, 'verify_folio_result').textContent;
}

test('verificador interno: una importación anulada no sale como folio válido', () => {
    const { window, document } = demo('u_jefe');
    const imp = window.appState.imports.find(i => i.trackingNumber && window.importStatus(i) === 'aprobada');
    assert.match(verificar(window, document, imp.trackingNumber), /FOLIO OFICIAL VÁLIDO/);
    imp.status = 'anulada';
    const texto = verificar(window, document, imp.trackingNumber);
    assert.match(texto, /ANULADA/);
    assert.doesNotMatch(texto, /VÁLIDO/);
});

test('demostración: una empresa no ve el comprobante de otra', () => {
    const { window, document } = demo('u_c1');
    const ajena = window.appState.imports.find(i => i.trackingNumber && i.company === 'FrioMax S.A.');
    const propia = verificar(window, document, ajena.trackingNumber);
    assert.match(propia, /VÁLIDO/);
    window.setSession(window.appState.users.find(u => u.role === 'empresa' && u.companyId !== 'c1').id);
    assert.match(verificar(window, document, ajena.trackingNumber), /No se encontró/);
    $(document, 'receipt-modal').classList.add('hidden');
    window.openReceiptById(ajena.id);
    assert.strictEqual(oculto(document, 'receipt-modal'), true);
});

// ---------- gas del equipo elegido del catálogo ----------

test('equipos: el gas elegido del catálogo se ve por su nombre en el detalle, la tabla y el reporte', () => {
    const { window, document } = api('jefe');
    window.appState.fiscalYears = [{ id: 'f', year: 2026 }];
    window.appState.substances = [
        window.traduccion.sustancia({ id: 'g1', nombre: 'R-410A', fraccion: '1', apartado: '1', pcg: 2088, pcgConfirmado: true, activo: true }),
        window.traduccion.sustancia({ id: 'q1', nombre: 'Minisplit', fraccion: '2', apartado: '3', pcg: null, activo: true })
    ];
    window.appState.companies = [{ id: 'e1', name: 'Clima S.A.', assignments: [] }];
    const imp = window.traduccion.importacion({
        id: 'i1', empresaId: 'e1', empresaNombre: 'Clima S.A.', apartado: '3', sustanciaId: 'q1', sustanciaNombre: 'Minisplit', fraccion: '2', cantidad: 2,
        fechaOrden: '2026-06-01', anioFiscal: 2026, estado: 'pendiente', folioSolicitud: 'SOL-IMP-2026-M3-000001', creadaEn: '2026-06-01T10:00:00Z',
        estadoEquipo: 'nuevo', tipoArticulo: 'equipo', gasSustanciaId: 'g1', gasTexto: null, cargaGasKg: 2
    });
    assert.strictEqual(window.gasDelEquipo(imp), 'R-410A');
    window.appState.imports = [imp];
    window.openRequestDetail('importacion', 'i1');
    assert.match($(document, 'request-detail-body').textContent, /Gas\s*R-410A/);
    assert.strictEqual(window.gasDelEquipo({ gasSubstanceId: 'otro', gasLabel: 'Aire' }), 'Aire');
    assert.strictEqual(window.gasDelEquipo({ contained: 'R-22' }), 'R-22');
    assert.strictEqual(window.gasDelEquipo({}), '');
    for (const f of ['js/views/module3.js', 'js/core/reports.js', 'js/views/requests.js']) {
        const codigo = fs.readFileSync(path.join(ROOT, f), 'utf8');
        assert.ok(codigo.includes('gasDelEquipo(') && !/escapeHtml\(\w+\.gasLabel|imp\.gasLabel\)/.test(codigo), f);
    }
});

// ---------- entrar con correo ----------

test('modo conectado: la pantalla no ofrece entrar con el correo; la demostración sí', () => {
    const c = api('jefe');
    c.window.renderAuthScreen('login');
    assert.doesNotMatch($(c.document, 'auth-screen').textContent, /correo/i);
    c.window.renderAuthScreen('register');
    assert.doesNotMatch($(c.document, 'auth-screen').textContent, /sirve para iniciar sesión/);
    const d = demo('u_jefe');
    d.window.renderAuthScreen('login');
    assert.match($(d.document, 'auth-screen').textContent, /Usuario o correo/);
});

// ---------- cuotas dadas de baja ----------

test('una cuota dada de baja no aparece como vigente en el portal ni en el reporte', () => {
    const { window } = demo('u_c1');
    const q = window.appState.quotas.find(x => x.company === 'FrioMax S.A.' && x.substance === 'R-134a' && Number(x.year) === 2026);
    const portal = () => window.eval('portalQuotasHtml')({ name: 'FrioMax S.A.' }, 2026);
    const reporte = () => { const h = window.eval('buildModuleReport')('1'); return h.slice(h.indexOf('Balance anual')); };
    window.appState.imports = [];
    assert.ok(portal().includes('R-134a') && reporte().includes('R-134a'));
    q.active = false;
    assert.ok(!portal().includes('R-134a'));
    assert.ok(!reporte().includes('R-134a'));
});

// ---------- sesión terminada ----------

test('al terminar la sesión se cierran las ventanas abiertas y se borra el detalle', () => {
    const { window, document } = api('jefe');
    const ventanas = Array.from(document.querySelectorAll('[id$="-modal"]'), e => e.id);
    assert.ok(ventanas.length >= 7, ventanas.join());
    ventanas.forEach(id => $(document, id).classList.remove('hidden'));
    $(document, 'request-detail-body').textContent = 'Persona 0801-1990-12345';
    window.alTerminarSesion();
    assert.deepStrictEqual(ventanas.filter(id => !oculto(document, id)), []);
    assert.strictEqual($(document, 'request-detail-body').textContent, '');
});

// ---------- demostración: PCG ----------

test('demostración: si un encargado cambia el PCG queda por confirmar; si lo cambia el jefe, confirmado', async () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/views/substances.js']);
    const s = ctx.appState.substances.find(x => x.name === 'R-22');
    const campos = gwp => ({ name: s.name, module: '1', tariff: s.tariff, refrigerant: s.refrigerant, gwp });
    ctx.setSession('u_admin_cuota');
    assert.strictEqual((await ctx.datos.editSubstance(s.id, campos(1234))).ok, true);
    assert.deepStrictEqual([s.gwp, s.gwpConfirmed, s.gwpPending], [1234, false, true]);
    assert.ok(s.gwpNote);
    assert.doesNotMatch(ctx.appState.auditLogs[0].action, /confirmado/);
    // La nota de "por confirmar" no se pierde al recargar.
    ctx.applyOfficialPcg();
    assert.strictEqual(s.gwpPending, true);
    await ctx.datos.addSubstance({ name: 'R-Nueva', tariff: '2903.39.10.00', module: '1', refrigerant: '', gwp: 10 });
    assert.strictEqual(ctx.appState.substances.find(x => x.name === 'R-Nueva').gwpPending, true);
    ctx.setSession('u_jefe');
    assert.strictEqual((await ctx.datos.editSubstance(s.id, campos(1300))).ok, true);
    assert.deepStrictEqual([s.gwp, s.gwpConfirmed, s.gwpPending], [1300, true, false]);
});

test('los textos del PCG no le prometen al encargado que lo confirma', () => {
    const { window, document } = demo('u_admin_cuota');
    const s = window.appState.substances.find(x => x.gwpPending);
    window.openEditSubstanceModal(s.id);
    assert.doesNotMatch($(document, 'edit-modal-gwp-note').innerText, /también lo confirma/);
    assert.doesNotMatch(window.renderSubstances(), /también quita la marca/);
    window.setSession('u_jefe');
    window.openEditSubstanceModal(s.id);
    assert.match($(document, 'edit-modal-gwp-note').innerText, /también lo confirma/);
});

// ---------- demostración: dos pestañas ----------

test('demostración: lo que guarda otra pestaña no se pierde al dibujar esta', () => {
    const { window } = demo('u_jefe');
    let dibujos = 0;
    window.renderAll = () => { dibujos++; window.savePersistedState(); };
    const otra = JSON.parse(JSON.stringify(Object.fromEntries(window.PERSISTED_KEYS.map(k => [k, window.appState[k]]))));
    otra.imports.unshift({ ...otra.imports[0], id: 'de-la-otra', requestFolio: 'SOL-IMP-2026-M1-999999' });
    const guardado = JSON.stringify(otra);
    window.localStorage.setItem(window.STORAGE_KEY, guardado);
    window.dispatchEvent(new window.StorageEvent('storage', { key: window.STORAGE_KEY, newValue: guardado }));
    assert.strictEqual(window.appState.imports[0].id, 'de-la-otra');
    assert.strictEqual(dibujos, 1);
    // Volver a guardar escribe lo mismo: así dos pestañas no se responden sin fin.
    assert.strictEqual(window.localStorage.getItem(window.STORAGE_KEY), guardado);
});

test('demostración: con alguien escribiendo se toman los datos sin volver a dibujar', () => {
    const { window, document } = demo('u_jefe');
    let dibujos = 0;
    window.renderAll = () => { dibujos++; };
    const campo = document.createElement('input');
    $(document, 'app-shell').appendChild(campo);
    $(document, 'app-shell').classList.remove('hidden');
    campo.focus();
    window.savePersistedState();
    const otra = JSON.parse(window.localStorage.getItem(window.STORAGE_KEY));
    otra.imports = [];
    window.localStorage.setItem(window.STORAGE_KEY, JSON.stringify(otra));
    window.dispatchEvent(new window.StorageEvent('storage', { key: window.STORAGE_KEY }));
    assert.strictEqual(window.appState.imports.length, 0);
    assert.strictEqual(dibujos, 0);
});

test('demostración: lo capturado en un formulario no se borra aunque el cursor ya no esté en él', () => {
    const { window, document } = demo('u_jefe');
    let dibujos = 0;
    window.renderAll = () => { dibujos++; };
    const main = $(document, 'main-content');
    const avisar = () => window.dispatchEvent(new window.StorageEvent('storage', { key: window.STORAGE_KEY }));
    window.savePersistedState();

    main.innerHTML = window.renderSubstances();
    avisar();
    assert.strictEqual(dibujos, 1, 'sin nada capturado sí se dibuja');

    $(document, 'sub_name').value = 'R-32';
    avisar();
    assert.strictEqual(dibujos, 1, 'con texto capturado no se dibuja');

    main.innerHTML = window.renderSubstances();
    $(document, 'sub_module').value = '3';
    avisar();
    assert.strictEqual(dibujos, 1, 'con otra opción elegida tampoco');
});

test('modo conectado: el almacenamiento del navegador no toca el estado', () => {
    const { window } = api('jefe');
    window.appState.imports = [];
    window.localStorage.setItem(window.STORAGE_KEY, JSON.stringify(window.buildDemoStateV2()));
    window.dispatchEvent(new window.StorageEvent('storage', { key: window.STORAGE_KEY }));
    assert.strictEqual(window.appState.imports.length, 0);
});
