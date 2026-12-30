/* Vista: pantallas de la sesión conectada a la API (segundo factor, cambio de contraseña) y fin de sesión.
   Se dibujan en #auth-screen con la misma carcasa que el acceso. No usa estilos ni manejadores en línea. */

const SESION_MENSAJE_SESION_TERMINADA = 'Tu sesión terminó. Vuelve a entrar.';
const SESION_INPUT_CLASS = 'w-full p-2.5 border border-slate-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-indigo-500';
const SESION_BOTON_CLASS = 'w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-bold shadow-sm transition-colors';
const SESION_BOTON_SECUNDARIO_CLASS = 'w-full py-2 bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 rounded-lg text-xs font-semibold transition-colors';

// true cuando "Cambiar contraseña" se abrió desde la barra superior con la sesión ya completa.
let sesionVoluntaria = false;

function sesionCampo(id, etiqueta, extra) {
    return `
        <div>
            <label for="${id}" class="block text-xs font-bold text-slate-700 mb-1">${etiqueta}</label>
            <input type="password" id="${id}" ${extra || ''} class="${SESION_INPUT_CLASS}">
        </div>`;
}

function sesionCampoCodigo() {
    return `
        <div>
            <label for="sesion_codigo" class="block text-xs font-bold text-slate-700 mb-1">Código de 6 dígitos</label>
            <input type="text" id="sesion_codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="7" class="${SESION_INPUT_CLASS}">
        </div>`;
}

const SESION_ERROR = '<p id="sesion_error" role="alert" class="hidden text-xs font-semibold text-red-600"></p>';
const SESION_SALIR = `<button type="button" data-accion="salirDeSesion" class="${SESION_BOTON_SECUNDARIO_CLASS}">Salir</button>`;

function sesionPlantilla(estado, voluntaria) {
    if (estado === 'cambiar_contrasena') {
        return authShell(`
        <h1 class="text-xl font-bold text-slate-900 mb-1">Cambiar contraseña</h1>
        <p class="text-xs text-slate-500 mb-5">${voluntaria ? 'Escribe tu contraseña actual y la nueva.' : 'Debes cambiar tu contraseña antes de continuar.'}</p>
        <form data-al-enviar="enviarCambioContrasena" class="space-y-4" novalidate>
            ${sesionCampo('sesion_actual', 'Contraseña actual', 'autocomplete="current-password"')}
            ${sesionCampo('sesion_nueva', 'Contraseña nueva', 'autocomplete="new-password"')}
            ${sesionCampo('sesion_repetir', 'Repite la contraseña nueva', 'autocomplete="new-password"')}
            ${SESION_ERROR}
            <button type="submit" id="sesion_enviar" class="${SESION_BOTON_CLASS}">Cambiar contraseña</button>
        </form>
        <div class="mt-3 space-y-2">
            ${voluntaria ? `<button type="button" data-accion="cancelarCambioContrasena" class="${SESION_BOTON_SECUNDARIO_CLASS}">Cancelar</button>` : SESION_SALIR}
        </div>`);
    }
    if (estado === 'inscribir_totp') {
        return authShell(`
        <h1 class="text-xl font-bold text-slate-900 mb-1">Activa tu segundo factor</h1>
        <p class="text-xs text-slate-500 mb-4">Escanea el código QR con tu aplicación de autenticación y escribe el código de 6 dígitos que muestre.</p>
        <div class="flex justify-center mb-3"><canvas id="sesion_qr" class="border border-slate-200 rounded-lg" aria-label="Código QR para tu aplicación de autenticación"></canvas></div>
        <p class="text-[11px] text-slate-500 mb-1 text-center">Si no puedes escanear, escribe esta clave en tu aplicación:</p>
        <p id="sesion_secreto" class="font-mono text-sm font-bold text-slate-800 text-center bg-slate-100 rounded-lg py-2 mb-4"></p>
        <form data-al-enviar="enviarActivarTotp" class="space-y-4" novalidate>
            ${sesionCampoCodigo()}
            ${SESION_ERROR}
            <button type="submit" id="sesion_enviar" class="${SESION_BOTON_CLASS}">Activar</button>
        </form>
        <div class="mt-3 space-y-2">${SESION_SALIR}</div>`);
    }
    return authShell(`
        <h1 class="text-xl font-bold text-slate-900 mb-1">Verifica tu identidad</h1>
        <p class="text-xs text-slate-500 mb-5">Escribe el código de 6 dígitos de tu aplicación de autenticación.</p>
        <form data-al-enviar="enviarCodigoTotp" class="space-y-4" novalidate>
            ${sesionCampoCodigo()}
            ${SESION_ERROR}
            <button type="submit" id="sesion_enviar" class="${SESION_BOTON_CLASS}">Continuar</button>
        </form>
        <div class="mt-3 space-y-2">${SESION_SALIR}</div>`);
}

function sesionMostrarError(texto) {
    const el = document.getElementById('sesion_error');
    if (!el) return;
    el.textContent = texto;
    el.classList.remove('hidden');
}

function sesionOcultarAplicacion() {
    const shell = document.getElementById('app-shell');
    if (shell) { shell.classList.add('hidden'); shell.classList.remove('flex'); }
    if (typeof window.fijarAuthMostrada === 'function') window.fijarAuthMostrada(true);
}

// El secreto se agrupa de 4 en 4 para teclearlo; solo vive en esta pantalla.
function sesionAgrupar(secreto) {
    return String(secreto).replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

async function sesionPrepararInscripcion(el) {
    const r = await window.datos.inscribirTotp();
    const qr = el.querySelector('#sesion_qr');
    const texto = el.querySelector('#sesion_secreto');
    if (!r.ok) { sesionMostrarError(r.error); if (qr) qr.classList.add('hidden'); return; }
    if (texto) texto.textContent = sesionAgrupar(r.secreto);
    if (qr && !window.dibujarQr(qr, r.uri, 200)) qr.classList.add('hidden');
}

// Dibuja la pantalla de un estado de sesión: 'cambiar_contrasena', 'inscribir_totp' o 'falta_totp'.
window.renderPantallaSesion = async function(estado, opciones) {
    const el = document.getElementById('auth-screen');
    if (!el) return;
    sesionVoluntaria = !!(opciones && opciones.voluntaria) && estado === 'cambiar_contrasena';
    sesionOcultarAplicacion();
    el.classList.remove('hidden');
    el.innerHTML = sesionPlantilla(estado, sesionVoluntaria);
    const primero = el.querySelector('input');
    if (primero) primero.focus();
    if (estado === 'inscribir_totp') await sesionPrepararInscripcion(el);
};

// Resultado de una operación de sesión: lleva a la pantalla que sigue o entra a la aplicación.
async function sesionContinuar(res) {
    if (!res.ok) {
        if (res.reason === 'sesion_terminada') return; // ya se volvió a la pantalla de entrar
        // Tras un error se limpian los campos para no reenviar lo mismo.
        ['sesion_actual', 'sesion_nueva', 'sesion_repetir', 'sesion_codigo'].forEach(id => {
            const campo = document.getElementById(id);
            if (campo) campo.value = '';
        });
        const primero = document.querySelector('#auth-screen input');
        if (primero) primero.focus();
        sesionMostrarError(res.error);
        return;
    }
    if (res.estado !== 'completa') { await window.renderPantallaSesion(res.estado); return; }
    const voluntaria = sesionVoluntaria;
    sesionVoluntaria = false;
    // Con "Cambiar contraseña" desde la barra superior se vuelve a la pestaña en que estaba.
    if (!voluntaria) window.appState.activeTab = window.landingTab(res.user || window.currentUser());
    window.renderAll();
    if (!voluntaria && typeof window.notifyOnLogin === 'function') window.notifyOnLogin(window.currentUser());
}

async function sesionEnviar(operacion) {
    const boton = document.getElementById('sesion_enviar');
    if (boton) boton.disabled = true;
    try {
        await sesionContinuar(await operacion());
    } finally {
        const b = document.getElementById('sesion_enviar');
        if (b) b.disabled = false;
    }
}

const sesionValor = id => { const e = document.getElementById(id); return e ? e.value : ''; };
const sesionCodigo = () => sesionValor('sesion_codigo').replace(/\s+/g, '');

function sesionValidarCodigo() {
    if (/^\d{6}$/.test(sesionCodigo())) return true;
    sesionMostrarError('Escribe los 6 dígitos.');
    return false;
}

window.registrarAccion('enviarCambioContrasena', async () => {
    const actual = sesionValor('sesion_actual');
    const nueva = sesionValor('sesion_nueva');
    const repetida = sesionValor('sesion_repetir');
    if (!actual || !nueva) { sesionMostrarError('Completa los tres campos.'); return; }
    if (nueva !== repetida) { sesionMostrarError('Las contraseñas no coinciden.'); return; }
    await sesionEnviar(() => window.datos.cambiarContrasena(actual, nueva));
});

window.registrarAccion('enviarCodigoTotp', async () => {
    if (!sesionValidarCodigo()) return;
    await sesionEnviar(() => window.datos.enviarCodigoTotp(sesionCodigo()));
});

window.registrarAccion('enviarActivarTotp', async () => {
    if (!sesionValidarCodigo()) return;
    await sesionEnviar(() => window.datos.activarTotp(sesionCodigo()));
});

window.registrarAccion('salirDeSesion', async () => {
    sesionVoluntaria = false;
    await window.cerrarSesion(() => window.renderAuthScreen('login'));
});

window.registrarAccion('abrirCambioContrasena', () => window.renderPantallaSesion('cambiar_contrasena', { voluntaria: true }));

window.registrarAccion('cancelarCambioContrasena', () => {
    sesionVoluntaria = false;
    window.renderAll();
});

// Las ventanas flotan por encima de la pantalla de entrar: abiertas dejarían datos de la sesión anterior a la vista.
function sesionCerrarVentanas() {
    document.querySelectorAll('[id$="-modal"]').forEach(v => v.classList.add('hidden'));
    const detalle = document.getElementById('request-detail-body');
    if (detalle) detalle.textContent = '';
}

// La API terminó la sesión (401): se vacía todo y se vuelve a entrar con el aviso.
window.alTerminarSesion = function() {
    sesionVoluntaria = false;
    if (window.datosApi) window.datosApi.vaciar();
    sesionCerrarVentanas();
    sesionOcultarAplicacion();
    window.renderAuthScreen('login', window.clienteApi ? window.clienteApi.MENSAJE_SESION_TERMINADA : SESION_MENSAJE_SESION_TERMINADA);
};

// Modo API: se quitan los controles de la demostración y se muestra "Cambiar contraseña".
window.prepararShellApi = function() {
    const selector = document.getElementById('demo-user-switch');
    if (selector) {
        const caja = selector.closest('label');
        (caja || selector).remove();
    }
    ['sidebar-reset-btn', 'demo-band'].forEach(id => {
        const e = document.getElementById(id);
        if (e) e.remove();
    });
    const boton = document.getElementById('top-cambiar-contrasena');
    if (boton) boton.classList.remove('hidden');
};
