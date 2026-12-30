/* Vista: pantalla de acceso (inicio de sesión y registro de empresa), página completa. */

const LOGIN_MODULE_DESCRIPTIONS = {
    '1': 'Importación de HCFC y HFC con cuota anual asignada (Arts. 28-31)',
    '2': 'Sustancias reguladas que no requieren cuota (Art. 24)',
    '3': 'Equipos y aparatos de refrigeración y aire acondicionado, nuevos o usados (Art. 70, Anexo 4)'
};
const LOGIN_DEMO_PASSWORD = 'Demo2026!';
const LOGIN_INPUT_CLASS = 'w-full p-2.5 border border-slate-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-indigo-500';

// formatDateTimeMX vive en js/core/helpers.js

function authShell(innerHtml) {
    return `
    <div class="min-h-full flex flex-col items-center justify-center px-4 py-8">
        <div class="w-full max-w-md">
            <div class="flex items-center justify-center mb-6">
                <div class="w-11 h-11 rounded-xl bg-indigo-500 flex items-center justify-center font-extrabold text-white text-xl mr-3 shadow-lg">U</div>
                <div class="leading-tight">
                    <div class="text-white font-bold text-lg tracking-tight">UTOH · Control de Importaciones</div>
                    <div class="text-indigo-300 text-xs">Unidad Técnica de Ozono de Honduras · Protocolo de Montreal</div>
                </div>
            </div>
            <div class="bg-white rounded-2xl shadow-2xl p-6 sm:p-7 text-left">${innerHtml}</div>
        </div>
    </div>`;
}

// Bloque de usuarios de demostración: solo en modo demo.
function renderDemoUsersBlock() {
    const demoUsers = (window.appState.users || []).filter(u => u.active !== false);
    const rows = demoUsers.map(u => `
        <tr class="border-t border-slate-100">
            <td class="py-1 pr-2 font-mono text-slate-800">${escapeHtml(u.username)}</td>
            <td class="py-1 text-slate-500">${escapeHtml((window.ROLE_LABELS || {})[u.role] || u.role)}</td>
        </tr>`).join('');
    return `
        <div class="mt-5 pt-4 border-t border-slate-200">
            <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">Usuarios de demostración</div>
            <div class="max-h-40 overflow-y-auto">
                <table class="w-full text-[11px]">
                    <thead><tr class="text-left text-slate-400"><th class="font-semibold pb-1">Usuario</th><th class="font-semibold pb-1">Rol</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            <p class="text-[11px] text-slate-600 mt-2">Contraseña: <code class="font-mono font-bold bg-slate-100 px-1 rounded">${escapeHtml(LOGIN_DEMO_PASSWORD)}</code></p>
        </div>`;
}

function renderLoginForm(aviso) {
    const esApi = !!(window.esModoApi && window.esModoApi());
    const avisoHtml = aviso ? `<div id="login_aviso" role="alert" class="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900">${escapeHtml(aviso)}</div>` : '';
    return authShell(`
        <h1 class="text-xl font-bold text-slate-900 mb-1">Iniciar sesión</h1>
        <p class="text-xs text-slate-500 mb-5">${esApi ? 'Ingresa con tu usuario.' : 'Ingresa con tu usuario o correo.'}</p>
        ${avisoHtml}
        <form data-al-enviar="handleLoginSubmit" class="space-y-4" novalidate>
            <div>
                <label for="login_identifier" class="block text-xs font-bold text-slate-700 mb-1">${esApi ? 'Usuario' : 'Usuario o correo'}</label>
                <input type="text" id="login_identifier" autocomplete="username" autofocus class="${LOGIN_INPUT_CLASS}" placeholder="jefe">
            </div>
            <div>
                <label for="login_password" class="block text-xs font-bold text-slate-700 mb-1">Contraseña</label>
                <input type="password" id="login_password" autocomplete="current-password" class="${LOGIN_INPUT_CLASS}">
            </div>
            <button type="submit" id="login_submit" class="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-bold shadow-sm transition-colors">Entrar</button>
        </form>
        <div class="mt-4 text-center text-xs">
            <span class="text-slate-500">¿Tu empresa no está registrada?</span>
            <a href="#" data-accion="mostrarRegistro" class="font-bold text-indigo-600 hover:underline">Solicita tu registro</a>
        </div>
        ${esApi ? '' : renderDemoUsersBlock()}`);
}

function renderRegisterForm() {
    const field = (id, label, type = 'text', extra = '') => `
        <div>
            <label for="${id}" class="block text-xs font-bold text-slate-700 mb-1">${label} <span class="text-red-500">*</span></label>
            <input type="${type}" id="${id}" ${extra} class="${LOGIN_INPUT_CLASS}">
        </div>`;
    const modules = ['1', '2', '3'].map(m => `
        <label class="flex items-start gap-2 p-2.5 border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50">
            <input type="radio" name="reg_module" value="${m}" class="mt-0.5 h-4 w-4">
            <span class="text-xs leading-snug">
                <span class="font-bold text-slate-800">${escapeHtml(window.moduleName(m))}</span><br>
                <span class="text-slate-500">${escapeHtml(LOGIN_MODULE_DESCRIPTIONS[m])}</span>
            </span>
        </label>`).join('');
    return authShell(`
        <h1 class="text-xl font-bold text-slate-900 mb-1">Registro de empresa</h1>
        <p class="text-xs text-slate-500 mb-4">Un administrador verificará tu solicitud antes de que puedas entrar.</p>
        <form data-al-enviar="handleRegisterSubmit" class="space-y-3" novalidate>
            ${field('reg_name', 'Razón social', 'text', 'maxlength="120" autocomplete="organization"')}
            ${field('reg_rtn', 'RTN (14 dígitos)', 'text', 'maxlength="20" placeholder="0801-1999-123456"')}
            ${field('reg_legal_rep', 'Representante legal', 'text', 'maxlength="120"')}
            ${field('reg_email', window.esModoApi && window.esModoApi() ? 'Correo' : 'Correo (también sirve para iniciar sesión)', 'email', 'maxlength="320" autocomplete="email"')}
            ${field('reg_phone', 'Teléfono', 'tel', 'maxlength="30"')}
            ${field('reg_address', 'Dirección', 'text', 'maxlength="200"')}
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                ${field('reg_password', 'Contraseña (12 a 128 caracteres)', 'password', 'autocomplete="new-password"')}
                ${field('reg_password2', 'Confirmar contraseña', 'password', 'autocomplete="new-password"')}
            </div>
            <fieldset>
                <legend class="block text-xs font-bold text-slate-700 mb-1">Apartado que solicitas (seleccione uno) <span class="text-red-500">*</span></legend>
                <div class="space-y-2">${modules}</div>
            </fieldset>
            <button type="submit" id="register_submit" class="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-bold shadow-sm transition-colors">Enviar solicitud</button>
        </form>
        <div class="mt-4 text-center text-xs">
            <a href="#" data-accion="mostrarAcceso" class="font-bold text-indigo-600 hover:underline">Volver a iniciar sesión</a>
        </div>`);
}

window.renderAuthScreen = function(mode = 'login', aviso) {
    const el = document.getElementById('auth-screen');
    if (!el) return;
    el.classList.remove('hidden');
    el.innerHTML = mode === 'register' ? renderRegisterForm() : renderLoginForm(aviso);
    const first = el.querySelector('input');
    if (first) first.focus();
};

const SIN_CRYPTO_MSG = 'Este navegador no ofrece el cifrado necesario en esta dirección. Ábrelo con doble clic en el archivo, desde localhost o desde la liga publicada.';

// Explica cada motivo de rechazo de login()
function explainLoginFailure(res) {
    const d = res.detail || {};
    switch (res.reason) {
        case 'sin_crypto':
            return customAlert('No se puede iniciar sesión aquí', SIN_CRYPTO_MSG, 'warning');
        case 'credenciales':
            return customAlert('Datos incorrectos', 'El usuario o la contraseña no coinciden. Revisa e inténtalo de nuevo.', 'error');
        case 'inactivo':
            return customAlert('Usuario dado de baja', 'Este usuario está dado de baja. Comunícate con la UTOH.', 'warning');
        case 'empresa_baja':
            return customAlert('Empresa dada de baja', 'Tu empresa está dada de baja. Comunícate con la UTOH.', 'warning');
        case 'empresa_pendiente':
            return customAlert('Registro pendiente', `Tu solicitud de registro aún está en revisión. Vence el ${window.formatDateTimeMX(d.expiresAt)}.`, 'info');
        case 'empresa_rechazada':
            return customAlert('Registro rechazado', `Tu solicitud de registro fue rechazada.${d.reason ? ' Motivo: ' + String(d.reason).trim().replace(/\.+$/, '') + '.' : ''} Puedes volver a solicitarlo desde el registro.`, 'error');
        case 'empresa_vencida':
            return customAlert('Solicitud vencida', 'Tu solicitud de registro venció sin respuesta. Puedes volver a solicitar tu registro.', 'info');
        default:
            return customAlert('No se pudo iniciar sesión', 'Inténtalo de nuevo.', 'error');
    }
}

window.handleLoginSubmit = async function(e) {
    if (e && e.preventDefault) e.preventDefault();
    const idEl = document.getElementById('login_identifier');
    const pwEl = document.getElementById('login_password');
    const btn = document.getElementById('login_submit');
    const identifier = idEl ? idEl.value : '';
    const password = pwEl ? pwEl.value : '';
    if (!identifier.trim() || !password) {
        await customAlert('Faltan datos', 'Escribe tu usuario o correo y tu contraseña.', 'warning');
        return;
    }
    if (btn) btn.disabled = true;
    try {
        const res = await window.login(identifier, password);
        if (!res.ok) {
            if (res.reason === 'sesion_terminada') return; // ya se avisó que la sesión terminó
            // Modo API: el texto lo da la API (usuario o contraseña incorrectos, bloqueo por intentos, etc.)
            if (res.reason === 'api') await customAlert('No se pudo iniciar sesión', res.error, 'error');
            else await explainLoginFailure(res);
            if (pwEl) { pwEl.value = ''; pwEl.focus(); }
            return;
        }
        // Modo API: puede faltar el segundo factor o cambiar la contraseña antes de entrar.
        if (res.estado && res.estado !== 'completa') { await window.renderPantallaSesion(res.estado); return; }
        window.appState.activeTab = window.landingTab(res.user);
        window.renderAll();
        if (typeof window.notifyOnLogin === 'function') window.notifyOnLogin(res.user);
    } finally {
        if (btn) btn.disabled = false;
    }
};

window.handleRegisterSubmit = async function(e) {
    if (e && e.preventDefault) e.preventDefault();
    const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
    const data = {
        name: val('reg_name'),
        rtn: val('reg_rtn'),
        legalRep: val('reg_legal_rep'),
        email: val('reg_email'),
        phone: val('reg_phone'),
        address: val('reg_address'),
        password: (document.getElementById('reg_password') || {}).value || '',
        modules: Array.from(document.querySelectorAll('input[name="reg_module"]:checked')).map(c => c.value)
    };
    const confirmPw = (document.getElementById('reg_password2') || {}).value || '';
    const warn = msg => customAlert('Revisa el formulario', msg, 'warning');

    if (!data.name || !data.rtn || !data.legalRep || !data.email || !data.phone || !data.address) {
        return warn('Completa todos los campos obligatorios.');
    }
    if (!window.formatRTN(data.rtn)) return warn('El RTN debe tener 14 dígitos (formato 0000-0000-000000).');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return warn('Escribe un correo con formato válido.');
    if (data.password.length < 12 || data.password.length > 128) return warn(window.MENSAJE_LARGO_CONTRASENA);
    if (data.password !== confirmPw) return warn('La contraseña y su confirmación no coinciden.');
    if (data.modules.length === 0) return warn('Elige un apartado.');
    if (data.modules.length > 1) return warn(window.MENSAJE_UN_APARTADO);
    data.rtn = window.formatRTN(data.rtn);

    if (typeof window.submitRegistration !== 'function') {
        return customAlert('Registro no disponible', 'El registro se habilita en la siguiente versión.', 'info');
    }
    if (!window.esModoApi() && !window.hasSecureCrypto()) return customAlert('No se puede registrar aquí', SIN_CRYPTO_MSG, 'warning');

    const btn = document.getElementById('register_submit');
    if (btn) btn.disabled = true;
    try {
        const res = await window.submitRegistration(data);
        if (res && res.error === 'sin_crypto') {
            await customAlert('No se puede registrar aquí', SIN_CRYPTO_MSG, 'warning');
            return;
        }
        if (!res || !res.ok) {
            await customAlert('No se pudo enviar la solicitud', (res && res.error) || 'Inténtalo de nuevo.', 'error');
            return;
        }
        const times = (res.requests || []).map(r => new Date(r.expiresAt).getTime()).filter(t => !isNaN(t));
        const when = times.length ? ` Tienes hasta el ${window.formatDateTimeMX(new Date(Math.min(...times)).toISOString())} (5 días).` : '';
        // En modo API el mensaje y el usuario salen de la respuesta; el texto de la API se muestra tal cual.
        const detalle = window.esModoApi()
            ? (res.mensaje || ('Un administrador debe verificar tu registro.' + (res.usuario ? ` Tu usuario es ${res.usuario}.` : '')))
            : 'Un administrador debe verificar tu registro.' + when;
        await customAlert('Solicitud enviada', detalle, 'success');
        window.renderAuthScreen('login');
    } finally {
        if (btn) btn.disabled = false;
    }
};

// Acciones de las plantillas de este archivo.
window.registrarAccion('handleLoginSubmit', (el, e) => window.handleLoginSubmit(e));
window.registrarAccion('handleRegisterSubmit', (el, e) => window.handleRegisterSubmit(e));
window.registrarAccion('mostrarRegistro', (el, e) => { e.preventDefault(); window.renderAuthScreen('register'); });
window.registrarAccion('mostrarAcceso', (el, e) => { e.preventDefault(); window.renderAuthScreen('login'); });
