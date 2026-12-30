'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const { crearFetchFalso } = require('./fetch-falso');

const ARCHIVOS = [
    ...DEFAULT_FILES,
    'vendor/qrcode-generator/qrcode.js',
    'js/core/qr.js',
    'js/views/login.js',
    'js/views/sesion.js',
    'js/modals/confirmar-firma.js'
];
const HTML_BASE = '<div id="auth-screen" class="hidden"></div><div id="app-shell" class="flex"></div>';
const A = '/api/v1';
const lista = { estado: 200, cuerpo: [] };
const SECRETO = 'JBSWY3DPEHPK3PXP';
const URI = `otpauth://totp/UTOH:jefe?secret=${SECRETO}&issuer=UTOH`;

const usuarioApi = (rol = 'jefe', nombre = 'jefe') => ({ id: `u-${nombre}`, usuario: nombre, rol, empresaId: rol === 'empresa' ? 'e-1' : null });
const sesion = (estado, rol, nombre) => ({ estado: 200, cuerpo: { estado, usuario: usuarioApi(rol, nombre) } });

function rutasCarga(extra = {}) {
    return Object.assign({
        [`GET ${A}/empresas`]: lista, [`GET ${A}/sustancias`]: lista, [`GET ${A}/anios`]: lista,
        [`GET ${A}/cuotas`]: lista, [`GET ${A}/asignaciones`]: lista, [`GET ${A}/importaciones`]: lista,
        [`GET ${A}/registro/solicitudes`]: lista,
        [`GET ${A}/bitacora`]: { estado: 200, cuerpo: { movimientos: [] } }
    }, extra);
}

function cargar(rutas = {}, opciones = {}) {
    const fetch = crearFetchFalso(rutas);
    const { window, document } = cargarConDom(opciones.html || HTML_BASE, opciones.archivos || ARCHIVOS, opciones);
    window.fetch = fetch;
    window.elegirDatos('api');
    // jsdom no dibuja canvas: se registra lo que se pinta.
    window.__rects = [];
    window.HTMLCanvasElement.prototype.getContext = function() {
        return { fillRect: (...a) => window.__rects.push(a), set fillStyle(v) {} };
    };
    // Cuenta las escrituras en el almacenamiento del navegador.
    window.__escrituras = 0;
    const setItem = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function(...a) { window.__escrituras++; return setItem.apply(this, a); };
    return { window, document, fetch };
}
const pedidos = f => f.llamadas.map(l => `${l.metodo} ${l.url}`);
const esperar = (ms = 15) => new Promise(r => setTimeout(r, ms));

function enviar(window, selector) {
    const form = window.document.querySelector(selector);
    assert.ok(form, `no hay ${selector}`);
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
}

test('entrar completa carga el estado del jefe', async () => {
    const { window, fetch } = cargar(rutasCarga({ [`POST ${A}/auth/entrar`]: sesion('completa') }));
    const r = await window.datosApi.login('jefe', 'x');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.estado, 'completa');
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, { usuario: 'jefe', contrasena: 'x' });
    const p = pedidos(fetch);
    ['empresas', 'sustancias', 'anios', 'cuotas', 'asignaciones', 'importaciones', 'registro/solicitudes', 'bitacora']
        .forEach(ruta => assert.ok(p.some(x => x.startsWith(`GET ${A}/${ruta}`)), `falta ${ruta}`));
    assert.strictEqual(window.currentUser().role, 'jefe');
});

test('una empresa no pide la bitácora', async () => {
    const { window, fetch } = cargar(rutasCarga({ [`POST ${A}/auth/entrar`]: sesion('completa', 'empresa', 'friomax.sa') }));
    const r = await window.datosApi.login('friomax.sa', 'x');
    assert.strictEqual(r.ok, true);
    assert.ok(!pedidos(fetch).some(x => x.includes('/bitacora')));
    assert.ok(pedidos(fetch).some(x => x.includes('/registro/solicitudes')));
    assert.strictEqual(window.currentUser().role, 'empresa');
});

test('entrar con contraseña mala devuelve el error de la API y no termina la sesión', async () => {
    const { window } = cargar({ [`POST ${A}/auth/entrar`]: { estado: 401, cuerpo: { error: 'Usuario o contraseña incorrectos.' } } });
    let terminadas = 0;
    window.alTerminarSesion = () => { terminadas++; };
    const r = await window.datosApi.login('jefe', 'mala');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, reason: 'api', error: 'Usuario o contraseña incorrectos.' });
    assert.strictEqual(terminadas, 0);
    assert.strictEqual(window.currentUser(), null);
});

test('entrar con un estado pendiente no carga datos y lo recuerda', async () => {
    const { window, fetch } = cargar({ [`POST ${A}/auth/entrar`]: sesion('falta_totp') });
    const r = await window.datosApi.login('jefe', 'x');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, estado: 'falta_totp' });
    assert.strictEqual(fetch.llamadas.length, 1);
    assert.strictEqual(window.currentUser(), null);
    assert.strictEqual(window.datosApi.estadoPendiente(), 'falta_totp');
});

test('el formulario de entrar lleva a la pantalla del estado y muestra el error de la API', async () => {
    const { window, document } = cargar({
        [`POST ${A}/auth/entrar`]: [{ estado: 401, cuerpo: { error: 'Usuario o contraseña incorrectos.' } }, sesion('falta_totp')]
    });
    window.renderAuthScreen('login');
    document.getElementById('login_identifier').value = 'jefe';
    document.getElementById('login_password').value = 'x';
    enviar(window, 'form');
    await esperar();
    assert.strictEqual(window.__swalCalls.length, 1);
    assert.strictEqual(window.__swalCalls[0].args[0].text, 'Usuario o contraseña incorrectos.');
    document.getElementById('login_password').value = 'x';
    enviar(window, 'form');
    await esperar();
    assert.ok(document.getElementById('sesion_codigo'), 'debe mostrar el campo del código');
});

test('en modo API la pantalla de entrar no lista usuarios de demostración', () => {
    const { window, document } = cargar();
    window.renderAuthScreen('login');
    assert.ok(!/demostraci/i.test(document.getElementById('auth-screen').textContent));
    assert.ok(!/Demo2026/.test(document.getElementById('auth-screen').textContent));
});

test('el registro muestra los 3 apartados como opción única y envía solo el elegido', async () => {
    const { window, document, fetch } = cargar({
        [`POST ${A}/registro`]: { estado: 201, cuerpo: { folios: ['REG-1'], usuario: 'frio.nuevo', mensaje: 'Listo.' } }
    });
    window.renderAuthScreen('register');
    const pantalla = document.getElementById('auth-screen');
    const opciones = Array.from(pantalla.querySelectorAll('input[name="reg_module"]'));
    assert.deepStrictEqual(opciones.map(o => [o.type, o.value]), [['radio', '1'], ['radio', '2'], ['radio', '3']]);
    assert.ok(pantalla.querySelector('legend').textContent.includes('Apartado que solicitas (seleccione uno)'));
    const llenar = (id, v) => { document.getElementById(id).value = v; };
    llenar('reg_name', 'Frio Nuevo S.A.'); llenar('reg_rtn', '0801-1999-123456'); llenar('reg_legal_rep', 'Ana');
    llenar('reg_email', 'ana@frionuevo.hn'); llenar('reg_phone', '9999-0000'); llenar('reg_address', 'Tegucigalpa');
    const clave = 'Clave-Segura-2026';
    llenar('reg_password', clave); llenar('reg_password2', clave);
    // Sin elegir apartado no se envía nada.
    enviar(window, 'form');
    await esperar();
    assert.strictEqual(fetch.llamadas.length, 0);
    assert.strictEqual(window.__swalCalls[0].args[0].text, 'Elige un apartado.');
    // Al marcar otro, el anterior se desmarca: solo viaja uno.
    opciones[0].checked = true;
    opciones[2].checked = true;
    assert.strictEqual(opciones[0].checked, false);
    enviar(window, 'form');
    await esperar();
    const envio = fetch.llamadas.find(l => l.metodo === 'POST' && l.url === `${A}/registro`);
    assert.deepStrictEqual(Array.from(envio.cuerpo.apartados), ['3']);
});

test('el registro exige una contraseña de 12 a 128 caracteres, como el servidor, y no promete el correo como usuario', async () => {
    const { window, document, fetch } = cargar({
        [`POST ${A}/registro`]: { estado: 201, cuerpo: { folios: ['REG-1'], usuario: 'frio.nuevo', mensaje: 'Listo.' } }
    });
    window.renderAuthScreen('register');
    const pantalla = document.getElementById('auth-screen');
    const etiquetas = pantalla.textContent;
    assert.ok(etiquetas.includes('Contraseña (12 a 128 caracteres)'));
    assert.ok(etiquetas.includes('Correo') && !etiquetas.includes('sirve para iniciar sesión'));
    assert.ok(!etiquetas.includes('será tu usuario') && !etiquetas.includes('mínimo 8'));
    const llenar = (id, v) => { document.getElementById(id).value = v; };
    llenar('reg_name', 'Frio Nuevo S.A.'); llenar('reg_rtn', '0801-1999-123456'); llenar('reg_legal_rep', 'Ana');
    llenar('reg_email', 'ana@frionuevo.hn'); llenar('reg_phone', '9999-0000'); llenar('reg_address', 'Tegucigalpa');
    pantalla.querySelector('input[name="reg_module"][value="1"]').checked = true;
    for (const clave of ['Clave-12345', 'x'.repeat(129)]) {
        window.__swalCalls.length = 0;
        llenar('reg_password', clave); llenar('reg_password2', clave);
        enviar(window, 'form');
        await esperar();
        assert.strictEqual(fetch.llamadas.length, 0, clave.length + ' caracteres');
        assert.strictEqual(window.__swalCalls[0].args[0].text, 'La contraseña debe tener entre 12 y 128 caracteres.');
    }
    llenar('reg_password', 'Clave-123456'); llenar('reg_password2', 'Clave-123456');
    enviar(window, 'form');
    await esperar();
    assert.ok(fetch.llamadas.some(l => l.metodo === 'POST' && l.url === `${A}/registro`));
});

test('cada estado lleva a su pantalla', async () => {
    const { window, document } = cargar({
        [`POST ${A}/auth/totp/inscribir`]: { estado: 200, cuerpo: { secreto: SECRETO, uri: URI } }
    });
    const pantalla = () => document.getElementById('auth-screen');

    await window.renderPantallaSesion('falta_totp');
    assert.ok(document.getElementById('sesion_codigo'));
    assert.ok(/Salir/.test(pantalla().textContent));

    await window.renderPantallaSesion('cambiar_contrasena');
    ['sesion_actual', 'sesion_nueva', 'sesion_repetir'].forEach(id => assert.ok(document.getElementById(id), id));
    assert.ok(/Salir/.test(pantalla().textContent));

    await window.renderPantallaSesion('inscribir_totp');
    assert.ok(pantalla().querySelector('canvas'), 'debe haber un QR');
    assert.ok(window.__rects.length > 50, 'el QR debe pintarse');
    assert.ok(pantalla().textContent.includes('JBSW Y3DP EHPK 3PXP'), 'el secreto va en texto, de 4 en 4');
    assert.ok(document.getElementById('sesion_codigo'));
    assert.ok(/Salir/.test(pantalla().textContent));
    assert.strictEqual(pantalla().querySelector('[style]'), null);
});

test('contraseñas distintas no llaman a la API', async () => {
    const { window, document, fetch } = cargar();
    await window.renderPantallaSesion('cambiar_contrasena');
    document.getElementById('sesion_actual').value = 'Actual-2026!';
    document.getElementById('sesion_nueva').value = 'Nueva-Larga-2026!';
    document.getElementById('sesion_repetir').value = 'Otra-Larga-2026!';
    enviar(window, 'form');
    await esperar();
    assert.strictEqual(fetch.llamadas.length, 0);
    assert.ok(document.getElementById('auth-screen').textContent.includes('Las contraseñas no coinciden.'));
});

test('cambiar la contraseña con sesión completa envía el cuerpo y no vacía el estado', async () => {
    const { window, fetch } = cargar({ [`POST ${A}/auth/contrasena`]: sesion('completa') });
    window.appState.usuarioSesion = { id: 'u-jefe', username: 'jefe', role: 'jefe', companyId: null, active: true };
    window.appState.companies = [{ id: 'e1', name: 'Una' }];
    const r = await window.datosApi.cambiarContrasena('Actual-2026!', 'Nueva-Larga-2026!');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.estado, 'completa');
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, { contrasenaActual: 'Actual-2026!', contrasenaNueva: 'Nueva-Larga-2026!' });
    assert.strictEqual(fetch.llamadas[0].url, `${A}/auth/contrasena`);
    assert.strictEqual(window.appState.companies.length, 1);
    assert.strictEqual(window.currentUser().username, 'jefe');
});

test('el segundo factor y su activación mandan { codigoTotp } y siguen el estado', async () => {
    const { window, fetch } = cargar(rutasCarga({
        [`POST ${A}/auth/totp`]: sesion('completa'),
        [`POST ${A}/auth/totp/inscribir`]: { estado: 200, cuerpo: { secreto: SECRETO, uri: URI } },
        [`POST ${A}/auth/totp/activar`]: sesion('completa')
    }));
    const ins = await window.datosApi.inscribirTotp();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ins)), { ok: true, secreto: SECRETO, uri: URI });
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, {});
    const act = await window.datosApi.activarTotp('123456');
    assert.strictEqual(act.estado, 'completa');
    assert.deepStrictEqual(fetch.llamadas[1].cuerpo, { codigoTotp: '123456' });
    assert.strictEqual(window.currentUser().role, 'jefe');
    const tot = await window.datosApi.enviarCodigoTotp('654321');
    assert.strictEqual(tot.ok, true);
    assert.deepStrictEqual(fetch.llamadas.find(l => l.url === `${A}/auth/totp`).cuerpo, { codigoTotp: '654321' });
});

test('un código incorrecto no termina la sesión', async () => {
    const { window } = cargar({ [`POST ${A}/auth/totp`]: { estado: 400, cuerpo: { error: 'Código incorrecto.' } } });
    let terminadas = 0;
    window.alTerminarSesion = () => { terminadas++; };
    const r = await window.datosApi.enviarCodigoTotp('000000');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, reason: 'api', error: 'Código incorrecto.' });
    assert.strictEqual(terminadas, 0);
});

test('401 a media acción vacía el estado, muestra el aviso en entrar y no repite la petición', async () => {
    const { window, document, fetch } = cargar({ [`POST ${A}/cuotas`]: { estado: 401, cuerpo: { error: 'Sesión vencida.' } } });
    window.appState.usuarioSesion = { id: 'u-jefe', username: 'jefe', role: 'jefe', companyId: null, active: true };
    window.appState.companies = [{ id: 'e1' }];
    window.appState.quotas = [{ id: 'c1' }];
    window.appState.imports = [{ id: 'i1' }];
    const r = await window.clienteApi.pedir('POST', '/cuotas', { x: 1 });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual([window.appState.companies.length, window.appState.quotas.length, window.appState.imports.length], [0, 0, 0]);
    assert.strictEqual(window.appState.usuarioSesion, null);
    const auth = document.getElementById('auth-screen');
    assert.ok(!auth.classList.contains('hidden'));
    assert.ok(document.getElementById('login_identifier'), 'se ve la pantalla de entrar');
    assert.ok(auth.textContent.includes('Tu sesión terminó. Vuelve a entrar.'));
    assert.ok(document.getElementById('app-shell').classList.contains('hidden'));
    assert.strictEqual(pedidos(fetch).filter(x => x === `POST ${A}/cuotas`).length, 1);
});

test('salir vacía el estado aunque falle la red', async () => {
    const { window, fetch } = cargar({ [`POST ${A}/auth/salir`]: { red: true } });
    window.appState.usuarioSesion = { id: 'u-jefe', username: 'jefe', role: 'jefe', companyId: null, active: true };
    window.appState.companies = [{ id: 'e1' }];
    await window.datosApi.logout();
    assert.strictEqual(pedidos(fetch)[0], `POST ${A}/auth/salir`);
    assert.strictEqual(window.appState.companies.length, 0);
    assert.strictEqual(window.currentUser(), null);
});

test('iniciar: 200 completa carga todo; otro estado muestra su pantalla; 401 muestra entrar', async () => {
    let c = cargar(rutasCarga({ [`GET ${A}/auth/yo`]: { estado: 200, cuerpo: { estado: 'completa', usuario: usuarioApi(), confirmadoMfaHasta: null } } }));
    let r = await c.window.datosApi.iniciar();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(c.window.currentUser().role, 'jefe');
    assert.ok(pedidos(c.fetch).some(x => x.startsWith(`GET ${A}/empresas`)));

    c = cargar({ [`GET ${A}/auth/yo`]: { estado: 200, cuerpo: { estado: 'cambiar_contrasena', usuario: usuarioApi(), confirmadoMfaHasta: null } } });
    r = await c.window.datosApi.iniciar();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(c.window.datosApi.estadoPendiente(), 'cambiar_contrasena');
    assert.strictEqual(c.window.currentUser(), null);

    let terminadas = 0;
    c = cargar({ [`GET ${A}/auth/yo`]: { estado: 401, cuerpo: { error: 'No hay sesión.' } } });
    c.window.alTerminarSesion = () => { terminadas++; };
    r = await c.window.datosApi.iniciar();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(c.window.datosApi.estadoPendiente(), null);
    assert.strictEqual(c.window.currentUser(), null);
    assert.strictEqual(terminadas, 0);

    c = cargar({ [`GET ${A}/auth/yo`]: { red: true } });
    r = await c.window.datosApi.iniciar();
    assert.strictEqual(r.ok, false);
});

test('en modo API no hay selector de usuario de demo, ni botón de restaurar, ni banda de demostración', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const { window, document } = cargar({}, { html });
    assert.ok(document.getElementById('demo-user-switch'), 'la plantilla lo trae para la demo');
    window.prepararShellApi();
    assert.strictEqual(document.getElementById('demo-user-switch'), null);
    assert.strictEqual(document.getElementById('sidebar-reset-btn'), null);
    assert.strictEqual(document.getElementById('demo-band'), null);
    assert.ok(!document.getElementById('top-cambiar-contrasena').classList.contains('hidden'));
});

test('en modo demo el botón de cambiar contraseña sigue oculto', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const { document } = cargar({}, { html });
    assert.ok(document.getElementById('top-cambiar-contrasena').classList.contains('hidden'));
});

test('ninguna operación de sesión escribe localStorage ni sessionStorage', async () => {
    const { window } = cargar(rutasCarga({
        [`POST ${A}/auth/entrar`]: sesion('inscribir_totp'),
        [`POST ${A}/auth/totp/inscribir`]: { estado: 200, cuerpo: { secreto: SECRETO, uri: URI } },
        [`POST ${A}/auth/totp/activar`]: sesion('cambiar_contrasena'),
        [`POST ${A}/auth/contrasena`]: sesion('completa'),
        [`POST ${A}/auth/salir`]: { estado: 200, cuerpo: { ok: true } }
    }));
    await window.datosApi.login('jefe', 'x');
    await window.renderPantallaSesion('inscribir_totp');
    await window.datosApi.activarTotp('123456');
    await window.datosApi.cambiarContrasena('a', 'b');
    await window.datosApi.logout();
    window.alTerminarSesion();
    assert.strictEqual(window.__escrituras, 0);
});

// Swal falso que corre preConfirm con los códigos que se le den, en orden, como si se escribieran en el diálogo.
function swalConCodigos(window, codigos) {
    const llamadas = [];
    const mensajes = [];
    window.Swal = {
        fire: async opciones => {
            llamadas.push(opciones);
            for (const c of codigos) {
                if (c === null) return { isConfirmed: false, isDismissed: true };
                const v = await opciones.preConfirm(c);
                if (v !== false) return { isConfirmed: true, value: v };
            }
            return { isConfirmed: false, isDismissed: true };
        },
        mixin: () => ({ fire: o => { llamadas.push(o); return Promise.resolve({}); } }),
        showValidationMessage: m => mensajes.push(m),
        close() {}, stopTimer() {}, resumeTimer() {}
    };
    return { llamadas, mensajes };
}

test('pedirCodigoConfirmacion: opciones exactas, sin window.prompt, confirma con el servidor y cancelar da null', async () => {
    const { window, fetch } = cargar({ [`POST ${A}/auth/confirmar`]: { estado: 200, cuerpo: { confirmadoMfaHasta: 1 } } });
    window.prompt = () => { throw new Error('no debe usar prompt'); };
    const { llamadas } = swalConCodigos(window, ['123 456']);
    const r = await window.pedirCodigoConfirmacion();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { confirmado: true });
    assert.deepStrictEqual(fetch.llamadas[0].cuerpo, { codigoTotp: '123456' });
    const o = llamadas[0];
    assert.strictEqual(o.title, 'Confirma con tu código');
    assert.strictEqual(o.text, 'Escribe el código de 6 dígitos de tu aplicación de autenticación. La confirmación dura 5 minutos.');
    assert.strictEqual(o.input, 'text');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(o.inputAttributes)), { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' });
    assert.strictEqual(o.showCancelButton, true);
    assert.strictEqual(o.confirmButtonText, 'Confirmar');
    assert.strictEqual(o.cancelButtonText, 'Cancelar');
    assert.strictEqual(o.inputValidator('123 456'), null);
    assert.strictEqual(o.inputValidator('12345'), 'Escribe los 6 dígitos.');
    assert.strictEqual(o.inputValidator('abcdef'), 'Escribe los 6 dígitos.');

    swalConCodigos(window, [null]);
    assert.strictEqual(await window.pedirCodigoConfirmacion(), null);
});

test('un 403 de confirmación: código incorrecto deja el diálogo abierto con el mensaje y luego reintenta una vez', async () => {
    const { window, fetch } = cargar({
        [`POST ${A}/importaciones/1/resolver`]: [
            { estado: 403, cuerpo: { error: 'Confirma la firma con tu código del segundo factor.' } },
            { estado: 200, cuerpo: { ok: true } }
        ],
        [`POST ${A}/auth/confirmar`]: [
            { estado: 400, cuerpo: { error: 'Código incorrecto.' } },
            { estado: 200, cuerpo: { confirmadoMfaHasta: 1 } }
        ]
    });
    const { llamadas, mensajes } = swalConCodigos(window, ['000000', '123456']);
    const r = await window.clienteApi.pedir('POST', '/importaciones/1/resolver', {});
    assert.strictEqual(r.ok, true);
    assert.strictEqual(llamadas.length, 1, 'un solo diálogo');
    assert.deepStrictEqual(mensajes, ['Código incorrecto.']);
    const p = pedidos(fetch);
    assert.strictEqual(p.filter(x => x === `POST ${A}/auth/confirmar`).length, 2);
    assert.strictEqual(p.filter(x => x === `POST ${A}/importaciones/1/resolver`).length, 2, 'se reintenta una sola vez');
});

test('pedirCodigoConfirmacion: el mensaje de error de la API se muestra como texto, nunca como HTML', async () => {
    const malo = '<img src=x onerror=alert(1)> Código incorrecto.';
    const { window } = cargar({ [`POST ${A}/auth/confirmar`]: { estado: 400, cuerpo: { error: malo } } });
    const { mensajes } = swalConCodigos(window, ['000000']);
    const caja = { textContent: '' };
    window.Swal.getValidationMessage = () => caja;
    assert.strictEqual(await window.pedirCodigoConfirmacion(), null);
    assert.deepStrictEqual(mensajes, ['']);
    assert.strictEqual(caja.textContent, malo);
    // Sin getValidationMessage el texto va escapado
    const otro = swalConCodigos(window, ['000000']);
    assert.strictEqual(await window.pedirCodigoConfirmacion(), null);
    assert.deepStrictEqual(otro.mensajes, ['&lt;img src=x onerror=alert(1)&gt; Código incorrecto.']);
});

test('pedirCodigoConfirmacion: quien lo pide mientras está abierto recibe la misma respuesta', async () => {
    const { window } = cargar({ [`POST ${A}/auth/confirmar`]: { estado: 200, cuerpo: { confirmadoMfaHasta: 1 } } });
    const { llamadas } = swalConCodigos(window, ['123456']);
    const [a, b] = await Promise.all([window.pedirCodigoConfirmacion(), window.pedirCodigoConfirmacion()]);
    assert.strictEqual(llamadas.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify([a, b])), [{ confirmado: true }, { confirmado: true }]);
});

test('los avisos y confirmaciones esperan a que cierre el diálogo del código', async () => {
    const { window } = cargar({});
    const orden = [];
    let cerrar;
    window.Swal = {
        fire: o => {
            orden.push(o.title || o.titleText);
            return o.title === 'Confirma con tu código' ? new Promise(r => { cerrar = () => r({ isConfirmed: false }); }) : Promise.resolve({ isConfirmed: true });
        },
        mixin: () => ({ fire: o => { orden.push('toast:' + o.titleText); return Promise.resolve({}); } }),
        showValidationMessage() {}, stopTimer() {}, resumeTimer() {}
    };
    const codigo = window.pedirCodigoConfirmacion();
    const aviso = window.customAlert('Aviso', 'texto');
    const conf = window.customConfirm('Otra', 'texto');
    window.showToast('Listo');
    const motivo = window.askReason('Motivo');
    await esperar();
    assert.deepStrictEqual(orden, ['Confirma con tu código']);
    cerrar();
    await Promise.all([codigo, aviso, conf]);
    await esperar();
    assert.strictEqual(orden[0], 'Confirma con tu código');
    assert.ok(orden.includes('Aviso') && orden.includes('Otra') && orden.includes('toast:Listo'));
    assert.strictEqual(window.confirmacionPendiente, null);
    void motivo;
});

test('un error al cambiar la contraseña o al enviar el código limpia los campos', async () => {
    const { window, document } = cargar({
        [`POST ${A}/auth/contrasena`]: { estado: 400, cuerpo: { error: 'La contraseña actual no es correcta.' } },
        [`POST ${A}/auth/totp`]: { estado: 400, cuerpo: { error: 'Código incorrecto.' } }
    });
    await window.renderPantallaSesion('cambiar_contrasena');
    document.getElementById('sesion_actual').value = 'Mala-2026!';
    document.getElementById('sesion_nueva').value = 'Nueva-Larga-2026!';
    document.getElementById('sesion_repetir').value = 'Nueva-Larga-2026!';
    enviar(window, 'form');
    await esperar();
    assert.ok(document.getElementById('auth-screen').textContent.includes('La contraseña actual no es correcta.'));
    ['sesion_actual', 'sesion_nueva', 'sesion_repetir'].forEach(id => assert.strictEqual(document.getElementById(id).value, ''));

    await window.renderPantallaSesion('falta_totp');
    document.getElementById('sesion_codigo').value = '000000';
    enviar(window, 'form');
    await esperar();
    assert.strictEqual(document.getElementById('sesion_codigo').value, '');
    assert.ok(document.getElementById('auth-screen').textContent.includes('Código incorrecto.'));
});

test('si la carga posterior a entrar da 401 no se avisa dos veces', async () => {
    const { window, document } = cargar(rutasCarga({
        [`POST ${A}/auth/entrar`]: sesion('completa'),
        [`GET ${A}/empresas`]: { estado: 401, cuerpo: { error: 'No hay sesión.' } }
    }));
    window.renderAuthScreen('login');
    document.getElementById('login_identifier').value = 'jefe';
    document.getElementById('login_password').value = 'x';
    enviar(window, 'form');
    await esperar(40);
    assert.strictEqual(window.__swalCalls.length, 0, 'ningún Swal');
    assert.ok(document.getElementById('auth-screen').textContent.includes('Tu sesión terminó. Vuelve a entrar.'));
    assert.strictEqual(window.currentUser(), null);
});

// Un 401 en cualquier colección de la carga inicial termina la sesión (vaciar) antes de que la carga
// acabe: la carga queda descartada y debe leerse como sesión terminada, no como una entrada exitosa.
function contarDibujos(window) {
    const cuenta = { dibujos: 0, avisos: 0 };
    window.renderAll = () => { cuenta.dibujos++; };
    window.notifyOnLogin = () => { cuenta.avisos++; };
    return cuenta;
}
const CARGA_401 = { [`GET ${A}/empresas`]: { estado: 401, cuerpo: { error: 'No hay sesión.' } } };

test('entrar: un 401 durante la carga inicial es sesión terminada, sin dibujar ni avisar', async () => {
    const { window, document } = cargar(rutasCarga({ [`POST ${A}/auth/entrar`]: sesion('completa'), ...CARGA_401 }));
    const directo = await window.datosApi.login('jefe', 'x');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(directo)), { ok: false, reason: 'sesion_terminada' });

    const cuenta = contarDibujos(window);
    window.renderAuthScreen('login');
    document.getElementById('login_identifier').value = 'jefe';
    document.getElementById('login_password').value = 'x';
    enviar(window, 'form');
    await esperar(40);
    assert.deepStrictEqual(cuenta, { dibujos: 0, avisos: 0 });
    assert.ok(document.getElementById('auth-screen').textContent.includes('Tu sesión terminó. Vuelve a entrar.'));
    assert.strictEqual(window.currentUser(), null);
});

test('segundo factor: un 401 durante la carga inicial es sesión terminada, sin dibujar ni avisar', async () => {
    const { window, document } = cargar(rutasCarga({ [`POST ${A}/auth/totp`]: sesion('completa'), ...CARGA_401 }));
    const cuenta = contarDibujos(window);
    await window.renderPantallaSesion('falta_totp');
    document.getElementById('sesion_codigo').value = '123456';
    enviar(window, 'form[data-al-enviar="enviarCodigoTotp"]');
    await esperar(40);
    assert.deepStrictEqual(cuenta, { dibujos: 0, avisos: 0 });
    assert.ok(document.getElementById('auth-screen').textContent.includes('Tu sesión terminó. Vuelve a entrar.'));
    assert.strictEqual(window.currentUser(), null);
});

test('iniciar: un 401 durante la carga inicial es sesión terminada y el arranque no dibuja encima', async () => {
    const c = cargar(rutasCarga({ [`GET ${A}/auth/yo`]: { estado: 200, cuerpo: { estado: 'completa', usuario: usuarioApi(), confirmadoMfaHasta: null } }, ...CARGA_401 }));
    const r = await c.window.datosApi.iniciar();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, reason: 'sesion_terminada' });
});

test('arranque conectado: un 401 durante la carga inicial deja el aviso de sesión terminada sin dibujar encima', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map(m => m[1]).filter(x => !x.startsWith('vendor/'));
    const { window, document } = cargarConDom(html, scripts);
    try {
        window.fetch = crearFetchFalso(rutasCarga({
            [`GET ${A}/config/cliente`]: { estado: 200, cuerpo: { modo: 'api' } },
            [`GET ${A}/auth/yo`]: { estado: 200, cuerpo: { estado: 'completa', usuario: usuarioApi(), confirmadoMfaHasta: null } },
            ...CARGA_401
        }));
        const cuenta = contarDibujos(window);
        for (let i = 0; i < 100 && !document.getElementById('auth-screen').textContent.includes('Tu sesión terminó'); i++) await esperar(10);
        await esperar(50);
        assert.ok(document.getElementById('auth-screen').textContent.includes('Tu sesión terminó. Vuelve a entrar.'));
        assert.deepStrictEqual(cuenta, { dibujos: 0, avisos: 0 });
        assert.strictEqual(window.currentUser(), null);
    } finally {
        window.close();
    }
});

test('una operación cuya recarga queda descartada por un 401 no dibuja encima de la pantalla de entrar', async () => {
    const CUO = '77777777-7777-4777-8777-777777777777';
    const { window, document } = cargar(rutasCarga({
        [`POST ${A}/cuotas`]: { estado: 409, cuerpo: { error: 'Ya existe.' } },
        [`GET ${A}/cuotas`]: { estado: 401, cuerpo: { error: 'No hay sesión.' } }
    }));
    window.appState.usuarioSesion = window.traduccion.usuarioSesion({ id: 'u-jefe', usuario: 'jefe', rol: 'jefe', empresaId: null });
    window.appState.companies = [{ id: 'e1', name: 'Empresa Uno', assignments: [] }];
    window.appState.substances = [{ id: CUO, name: 'R-22', module: '1' }];
    const cuenta = contarDibujos(window);
    await window.datosApi.saveQuotaToDB('Empresa Uno', 'R-22', 10, 2026, null);
    assert.strictEqual(cuenta.dibujos, 0);
    assert.ok(document.getElementById('auth-screen').textContent.includes('Tu sesión terminó. Vuelve a entrar.'));
});

test('un cambio voluntario de contraseña no vuelve a cargar todos los datos', async () => {
    const { window, fetch } = cargar({ [`POST ${A}/auth/contrasena`]: sesion('completa') });
    window.appState.usuarioSesion = { id: 'u-jefe', username: 'jefe', role: 'jefe', companyId: null, active: true };
    const r = await window.datosApi.cambiarContrasena('a', 'b');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(pedidos(fetch), [`POST ${A}/auth/contrasena`]);
});

// ---- QR (arreglos pendientes de la Task 2) ----

function cargarQr() {
    const ctx = { module: undefined };
    ctx.window = ctx;
    vm.createContext(ctx);
    for (const f of ['vendor/qrcode-generator/qrcode.js', 'js/core/qr.js']) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
    }
    return ctx;
}
const lienzo = () => {
    const rects = [];
    return { rects, width: 0, height: 0, getContext: () => ({ fillRect: (...a) => rects.push(a), set fillStyle(v) {} }) };
};

test('dibujarQr devuelve false (sin lanzar) cuando el texto excede la capacidad', () => {
    const ctx = cargarQr();
    assert.strictEqual(ctx.dibujarQr(lienzo(), 'x'.repeat(5000), 180), false);
});

test('dibujarQr deja el canvas del tamaño pedido', () => {
    const ctx = cargarQr();
    for (const [texto, lado] of [['https://ejemplo.test/verificar.html?c=ABC', 180], [URI, 200], ['x', 180]]) {
        const c = lienzo();
        assert.strictEqual(ctx.dibujarQr(c, texto, lado), true);
        assert.strictEqual(c.width, lado);
        assert.strictEqual(c.height, lado);
        assert.ok(c.rects.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= lado && y + h <= lado && w > 0 && h > 0));
    }
});

test('dibujarQr devuelve false si el canvas no tiene contexto', () => {
    const ctx = cargarQr();
    assert.strictEqual(ctx.dibujarQr({ width: 0, height: 0, getContext: () => null }, 'x', 180), false);
});
