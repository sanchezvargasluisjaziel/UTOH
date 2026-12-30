'use strict';
// Pantallas del formulario oficial con el index.html real (jsdom): modal, documentos, detalle y comprobante.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const { crearFetchFalso } = require('./fetch-falso');
const { formularioDe, archivo, pdf, escribir, ponerArchivos, llenarModal } = require('./formulario-valido');

const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const A = '/api/v1';
const MAS = ['js/modals/import-modal.js', 'js/modals/receipt.js', 'js/views/company-portal.js'];
const $ = (d, id) => d.getElementById(id);
const espera = () => new Promise(r => setTimeout(r, 30));

function demo(usuario) {
    const { window, document } = cargarConDom(HTML, [...DEFAULT_FILES, ...MAS]);
    window.elegirDatos('demo');
    window.datosDemo.iniciar();
    window.renderAll = () => {};
    window.setSession(usuario);
    return { window, document };
}
const avisos = w => w.__swalCalls.map(c => JSON.stringify(c.args)).join('\n');
const enviar = w => w.handleImportSubmit({ preventDefault() {} });
const mensaje = d => ($(d, 'modal_error') ? $(d, 'modal_error').textContent : null);

test('todo campo del modal tiene etiqueta y ningún id se repite', () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    const campos = document.querySelectorAll('#import-modal input:not([type=hidden]), #import-modal select, #docs-modal input, #docs-modal select');
    assert.ok(campos.length > 30);
    campos.forEach(c => assert.ok(document.querySelector(`label[for="${c.id}"]`), 'sin etiqueta: ' + c.id));
    const ids = Array.from(document.querySelectorAll('[id]'), e => e.id);
    assert.deepStrictEqual(ids.filter((x, i) => ids.indexOf(x) !== i), []);
});

test('apartado 1: datos de la empresa, renglones, total calculado y envío en la demostración', async () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    assert.strictEqual($(document, 'modal_company_rtn').textContent, '0801-1990-100001');
    assert.strictEqual($(document, 'modal_qty').readOnly, true);
    assert.strictEqual($(document, 'modal_docs_demo').classList.contains('hidden'), false);
    assert.strictEqual($(document, 'modal_ashrae').value, 'R-22');
    llenarModal(document, '1');
    assert.strictEqual($(document, 'modal_qty').value, '0.3405');
    // Segundo renglón y quitarlo, con las acciones reales del documento.
    $(document, 'modal_envase_agregar').click();
    escribir(document, 'modal_env_2_tipo', 'otro');
    assert.strictEqual($(document, 'modal_env_2_descripcion_wrap').classList.contains('hidden'), false);
    escribir(document, 'modal_env_2_cantidad', '1');
    escribir(document, 'modal_env_2_peso', '1000');
    assert.strictEqual($(document, 'modal_qty').value, '1.3405');
    document.querySelector('[data-accion="quitarEnvase"][data-fila="2"]').click();
    assert.strictEqual($(document, 'modal_qty').value, '0.3405');
    const antes = window.appState.imports.length;
    await enviar(window);
    assert.strictEqual(mensaje(document), null);
    assert.strictEqual(window.appState.imports.length, antes + 1);
    const imp = window.appState.imports[0];
    assert.strictEqual(imp.qty, 0.3405);
    assert.strictEqual(imp.form.envases.length, 1);
    assert.deepStrictEqual(Array.from(imp.adjuntos, a => a.tipo), ['factura', 'ficha']);
    assert.strictEqual($(document, 'import-modal').classList.contains('hidden'), true);
});

test('no se pueden agregar más de 10 renglones ni quitar el último', () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    const filas = () => document.querySelectorAll('#modal_envases [data-envase]').length;
    document.querySelector('[data-accion="quitarEnvase"]').click();
    assert.strictEqual(filas(), 1);
    for (let i = 0; i < 12; i++) $(document, 'modal_envase_agregar').click();
    assert.strictEqual(filas(), 10);
    assert.strictEqual($(document, 'modal_envase_agregar').disabled, true);
});

test('el error se muestra junto al campo, recibe el foco y se quita al corregir', async () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    llenarModal(document, '1');
    escribir(document, 'modal_env_1_peso', '13.625');
    await enviar(window);
    assert.strictEqual(mensaje(document), 'Peso neto por envase no es válido.');
    assert.strictEqual(document.activeElement.id, 'modal_env_1_peso');
    assert.strictEqual($(document, 'modal_env_1_peso').getAttribute('aria-invalid'), 'true');
    escribir(document, 'modal_env_1_peso', '13.62');
    assert.strictEqual(mensaje(document), null);
    escribir(document, 'modal_transito', 'si');
    await enviar(window);
    assert.strictEqual(mensaje(document), 'Falta: Destino final.');
    escribir(document, 'modal_destino', 'Choluteca');
    ponerArchivos(document, 'modal_doc_ficha', []);
    await enviar(window);
    assert.strictEqual(mensaje(document), 'Falta: Ficha de seguridad.');
    ponerArchivos(document, 'modal_doc_ficha', [archivo('hola', 'x.pdf', 'application/pdf')]);
    await enviar(window);
    assert.strictEqual(mensaje(document), 'x.pdf: El archivo debe ser PDF, JPG o PNG.');
});

test('las sugerencias no pisan lo que la persona corrigió', () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    escribir(document, 'modal_type_select_mod1', 'R-410A');
    assert.strictEqual($(document, 'modal_ashrae').value, 'R-410A');
    escribir(document, 'modal_ashrae', 'R-X');
    escribir(document, 'modal_type_select_mod1', 'R-22');
    assert.strictEqual($(document, 'modal_ashrae').value, 'R-X');
    assert.strictEqual($(document, 'modal_nombre_comercial').value, 'R-22');
});

test('apartado 3: unidades a mano, sin sustancia ni envases y con documentos de equipos', async () => {
    const { window, document } = demo('u_c3');
    window.openModuleImportModal('3');
    assert.strictEqual($(document, 'modal_qty').readOnly, false);
    assert.strictEqual($(document, 'modal_envases_bloque').classList.contains('hidden'), true);
    assert.strictEqual($(document, 'modal_doc_taller_wrap').classList.contains('hidden'), false);
    assert.strictEqual($(document, 'modal_doc_ficha_nombre').textContent, 'Ficha técnica');
    llenarModal(document, '3');
    await enviar(window);
    assert.strictEqual(mensaje(document), null, avisos(window));
    const imp = window.appState.imports[0];
    assert.strictEqual(imp.qty, 2);
    assert.strictEqual(imp.form.sustancia, null);
    assert.strictEqual(imp.form.envases, null);
});

test('teclado: Tab no sale de la ventana y Escape cierra la de documentos pero no el formulario', () => {
    const { window, document } = demo('u_c1');
    const tecla = (key, shiftKey) => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    window.openModuleImportModal('1');
    $(document, 'modal_submit').focus();
    tecla('Tab');
    assert.strictEqual(document.activeElement.getAttribute('aria-label'), 'Cerrar');
    tecla('Tab', true);
    assert.strictEqual(document.activeElement.id, 'modal_submit');
    tecla('Escape');
    assert.strictEqual($(document, 'import-modal').classList.contains('hidden'), false);
    window.closeModal();
    window.abrirDocumentos('imp1');
    tecla('Escape');
    assert.strictEqual($(document, 'docs-modal').classList.contains('hidden'), true);
});

test('documentos: "Quitar" aparece con archivos elegidos y vacía la selección y su error', async () => {
    const { window, document } = demo('u_c1');
    window.openModuleImportModal('1');
    llenarModal(document, '1');
    // Como en el navegador: vaciar value deja el campo sin archivos.
    const campo = $(document, 'modal_doc_ficha');
    let elegidos = [archivo('hola', 'x.pdf', 'application/pdf')];
    Object.defineProperty(campo, 'files', { get: () => elegidos, configurable: true });
    Object.defineProperty(campo, 'value', { get: () => (elegidos.length ? 'C:\\fakepath\\x.pdf' : ''), set: v => { if (v === '') elegidos = []; }, configurable: true });
    const quitar = $(document, 'modal_doc_ficha_quitar');
    campo.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.strictEqual(quitar.classList.contains('hidden'), false);
    assert.strictEqual($(document, 'modal_doc_poder_quitar').classList.contains('hidden'), true);
    await enviar(window);
    assert.strictEqual(mensaje(document), 'x.pdf: El archivo debe ser PDF, JPG o PNG.');
    quitar.click();
    assert.strictEqual(campo.files.length, 0);
    assert.strictEqual(mensaje(document), null);
    assert.strictEqual(campo.hasAttribute('aria-invalid'), false);
    assert.strictEqual(quitar.classList.contains('hidden'), true);
    assert.strictEqual(document.activeElement, campo);
    // Al abrir de nuevo el formulario ningún "Quitar" queda a la vista.
    elegidos = [pdf('ficha.pdf')];
    campo.dispatchEvent(new window.Event('change', { bubbles: true }));
    window.closeModal();
    elegidos = [];
    delete $(document, 'modal_doc_factura').files; // la puso llenarModal; reset() de jsdom no la quita
    window.openModuleImportModal('1');
    assert.ok(Array.from(document.querySelectorAll('[data-accion="quitarArchivosDoc"]')).every(b => b.classList.contains('hidden')));
});

test('verificador de folio: Enter verifica y Escape cierra', () => {
    const { window, document } = demo('u_jefe');
    window.openVerifyFolioModal();
    const modal = $(document, 'verify-folio-modal');
    assert.strictEqual(modal.classList.contains('hidden'), false);
    assert.strictEqual(document.activeElement.id, 'verify_folio_input');
    const folio = window.appState.imports.find(i => i.trackingNumber).trackingNumber;
    $(document, 'verify_folio_input').value = folio.toLowerCase();
    // Enter en un campo de texto envía su formulario
    $(document, 'verify_folio_input').closest('form').requestSubmit();
    assert.ok($(document, 'verify_folio_result').textContent.includes('FOLIO OFICIAL VÁLIDO'));
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.strictEqual(modal.classList.contains('hidden'), true);
});

// ---------- detalle y comprobante ----------

test('detalle: secciones, persona autorizada, aviso de faltantes y texto escapado', () => {
    const { window } = demo('u_jefe');
    const imp3 = window.appState.imports.find(i => i.id === 'imp3');
    imp3.form.proveedor.nombre = '<img src=x onerror=alert(1)>';
    const html = window.renderAvisoDocumentos(imp3) + window.renderFormularioDetalle(imp3) + window.renderDocumentos(imp3);
    assert.ok(html.includes('Faltan documentos esperados'));
    assert.ok(html.includes('Persona Ficticia Dos'));
    assert.ok(html.includes('&lt;img'));
    assert.ok(!html.includes('<img'));
    assert.ok(!html.includes('descargarDocumento'), 'la demostración no ofrece descargas');
    const imp2 = window.appState.imports.find(i => i.id === 'imp2');
    assert.ok(window.renderFormularioDetalle(imp2).includes('Solicitud anterior al formulario'));
    assert.strictEqual(window.renderAvisoDocumentos(imp2), '');
});

test('comprobante: secciones y condiciones, nunca la persona autorizada ni su DNI', () => {
    const { window, document } = demo('u_jefe');
    window.dibujarQr = () => {}; // el QR tiene su propia prueba
    window.openReceiptById('imp1');
    const area = $(document, 'printable-receipt-area').textContent;
    for (const t of ['Proveedor Ficticio Uno', 'Isotanque', '120,000.00', 'Puerto Cortés', 'San Pedro Sula, Cortés']) assert.ok(area.includes(t), t);
    assert.ok(!area.includes('Persona Ficticia'));
    assert.ok(!area.includes('0000-0000-0000'));
    assert.strictEqual($(document, 'rec_condiciones').classList.contains('hidden'), false);
    assert.strictEqual($(document, 'rec_condiciones').querySelectorAll('li').length, 5);
    window.openReceiptById('imp2');
    assert.ok($(document, 'rec_formulario').textContent.includes('Solicitud anterior al formulario'));
});

test('comprobante: el acuse del administrador muestra quién resolvió, nunca un nombre fijo', () => {
    const { window, document } = demo('u_jefe');
    window.dibujarQr = () => {};
    const imp = window.appState.imports.find(i => i.id === 'imp1');
    imp.resolution = { ...(imp.resolution || {}), decision: 'aprobada', by: 'jefe.utoh', at: '2026-11-15T10:30:00.000Z' };
    window.openReceiptById('imp1');
    assert.strictEqual($(document, 'rec_user').textContent, 'jefe.utoh');
    delete imp.resolution.by;
    window.openReceiptById('imp1');
    assert.strictEqual($(document, 'rec_user').textContent, 'Sin registro de quién resolvió');
    imp.status = 'anulada';
    imp.anulacion = { decision: 'anulada', by: 'jefe.anula', at: '2026-11-20T10:00:00.000Z' };
    window.openReceiptById('imp1');
    assert.strictEqual($(document, 'rec_user').textContent, 'jefe.anula');
    assert.ok(!$(document, 'printable-receipt-area').textContent.includes('Admin 1 (Sistema)'));
});

// ---------- modo conectado ----------

const IMP = '22222222-2222-4222-8222-222222222222';
const impApi = (extra = {}) => ({
    id: IMP, folioSolicitud: 'SOL-IMP-2026-M2-000001', folioUtoh: null, codigoAutorizacion: null, empresaId: 'e1', empresaNombre: 'Empresa Uno', apartado: '2',
    sustanciaId: 's2', sustanciaNombre: 'HFO-1234yf', fraccion: '2903.51', cantidad: 0.3405, fechaOrden: '2026-03-01', fechaLlegada: '2026-03-16', anioFiscal: 2026,
    estado: 'pendiente', creadaEn: '2026-03-01T00:00:00Z', resolucion: null, anulacion: null, formulario: formularioDe('2'), adjuntos: [], ...extra
});
const adjunto = (id, tipo) => ({ id, tipo, nombre: tipo + '.pdf', mime: 'application/pdf', tamano: 20, creadoEn: '2026-03-01T00:00:00Z' });
const CREAR = `POST ${A}/importaciones`;
const SUBIR = `POST ${A}/importaciones/${IMP}/adjuntos`;

function api(rutas) {
    const fetch = crearFetchFalso({ [`GET ${A}/importaciones`]: { estado: 200, cuerpo: [impApi()] }, [`GET ${A}/cuotas`]: { estado: 200, cuerpo: [] }, ...rutas });
    const { window, document } = cargarConDom(HTML, [...DEFAULT_FILES, ...MAS]);
    window.fetch = fetch;
    window.elegirDatos('api');
    window.renderAll = () => {};
    window.appState.companies = [{ id: 'e1', name: 'Empresa Uno', status: 'activa' }];
    window.appState.substances = [{ id: 's2', name: 'HFO-1234yf', tariff: '2903.51', module: '2', active: true }];
    window.approvedModules = () => ['2'];
    window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u1', usuario: 'emp', rol: 'empresa', empresaId: 'e1' });
    return { window, document, fetch };
}
const de = (f, llave) => f.llamadas.filter(l => `${l.metodo} ${l.url}` === llave);

test('API: crea la solicitud y sube cada documento con su tipo, nombre y Content-Type', async () => {
    const { window, document, fetch } = api({
        [CREAR]: { estado: 201, cuerpo: impApi() },
        [SUBIR]: [{ estado: 201, cuerpo: adjunto('a1', 'factura') }, { estado: 201, cuerpo: adjunto('a2', 'ficha') }]
    });
    window.openModuleImportModal('2');
    assert.strictEqual($(document, 'modal_docs_demo').classList.contains('hidden'), true);
    llenarModal(document, '2');
    await enviar(window);
    assert.strictEqual(mensaje(document), null, avisos(window));
    const { cuerpo } = de(fetch, CREAR)[0];
    assert.strictEqual(cuerpo.cantidad, 0.3405);
    assert.deepStrictEqual(cuerpo.formulario.envases, [{ tipo: 'cilindro', descripcion: null, cantidad: 25, pesoKg: 13.62 }]);
    assert.deepStrictEqual(de(fetch, SUBIR).map(l => l.consulta), [{ tipo: 'factura', nombre: 'factura.pdf' }, { tipo: 'ficha', nombre: 'ficha.pdf' }]);
    de(fetch, SUBIR).forEach(l => {
        assert.strictEqual(l.encabezados['Content-Type'], 'application/pdf');
        assert.ok(l.cuerpo instanceof File);
    });
    assert.strictEqual($(document, 'import-modal').classList.contains('hidden'), true);
});

test('API: si un documento falla la solicitud no se pierde ni se repite, y se avisa', async () => {
    const { window, document, fetch } = api({
        [CREAR]: { estado: 201, cuerpo: impApi() },
        [SUBIR]: [{ red: true }, { estado: 201, cuerpo: adjunto('a2', 'ficha') }]
    });
    window.openModuleImportModal('2');
    llenarModal(document, '2');
    await enviar(window);
    assert.strictEqual(de(fetch, CREAR).length, 1);
    assert.strictEqual(de(fetch, SUBIR).length, 2);
    assert.strictEqual($(document, 'import-modal').classList.contains('hidden'), true);
    assert.match(avisos(window), /sí se envió; no la captures de nuevo/);
    assert.match(avisos(window), /factura\.pdf/);
});

test('API: un 401 al subir detiene las demás subidas', async () => {
    const { window, fetch } = api({ [CREAR]: { estado: 201, cuerpo: impApi() }, [SUBIR]: { estado: 401, cuerpo: { error: 'No autorizado.' } } });
    const documentos = ['factura', 'ficha'].map(tipo => ({ tipo, archivo: pdf() }));
    const r = await window.submitImportRequest({ module: '2', substance: 'HFO-1234yf', qty: 1, orderDate: '2026-03-01', arrivalDate: '2026-03-16', form: formularioDe('2'), documentos });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.documentosFallidos.length, 2);
    assert.strictEqual(de(fetch, SUBIR).length, 1);
});

test('API: agregar documentos desde la solicitud pendiente', async () => {
    const { window, document, fetch } = api({ [SUBIR]: { estado: 201, cuerpo: adjunto('a1', 'factura') } });
    window.appState.imports = [window.traduccion.importacion(impApi())];
    assert.ok(window.botonDocumentos(window.appState.imports[0]).includes('Agregar documentos'));
    window.abrirDocumentos(IMP);
    assert.strictEqual($(document, 'docs_tipo').value, 'factura');
    ponerArchivos(document, 'docs_archivo', [pdf('nueva.pdf')]);
    $(document, 'docs_form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await espera();
    assert.deepStrictEqual(de(fetch, SUBIR).map(l => l.consulta), [{ tipo: 'factura', nombre: 'nueva.pdf' }]);
    assert.strictEqual(de(fetch, `GET ${A}/importaciones`).length, 1);
});

test('solo el jefe, la empresa dueña y el encargado del apartado descargan y ven a la persona autorizada', () => {
    const { window } = api({});
    const con = window.traduccion.importacion(impApi({ adjuntos: [adjunto('a1', 'factura')] }));
    con.adjuntos[0].nombre = 'poder de Ana.pdf';
    const persona = con.form.personaAutorizada;
    const entrar = rol => { window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u9', usuario: 'x', rol, empresaId: rol === 'empresa' ? 'e1' : null }); };
    const descarga = imp => window.renderDocumentos(imp).includes('data-accion="descargarDocumento"');
    window.appState.companies = [{ id: 'e1', name: con.company, status: 'activa' }];
    assert.strictEqual(String(con.module), '2');
    ['jefe', 'empresa', 'admin2'].forEach(rol => {
        entrar(rol);
        assert.ok(descarga(con), rol);
        assert.ok(window.renderDocumentos(con).includes('poder de Ana.pdf'), rol);
        assert.ok(window.renderFormularioDetalle(con).includes(persona), rol);
    });
    ['admin1', 'admin3', 'ing'].forEach(rol => {
        entrar(rol);
        assert.ok(!descarga(con), rol);
        // También en una solicitud anterior al formulario.
        assert.ok(!descarga({ ...con, form: null }), rol);
        assert.ok(!window.renderDocumentos(con).includes('Ana'), rol);
        assert.ok(window.renderDocumentos(con).includes('factura.pdf'), rol);
        const detalle = window.renderFormularioDetalle(con);
        assert.ok(detalle.includes('No visibles para tu usuario') && !detalle.includes(persona), rol);
    });
});
