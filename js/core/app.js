/* Navegación, renderizado principal e inicialización. */

const TAB_LABELS = {
    requests: 'Solicitudes',
    quotas: 'Asignación de Cuota',
    mod1: 'Sustancias reguladas sujetas a cuota',
    mod2: 'Sustancias reguladas sin cuota',
    mod3: 'Equipos y aparatos regulados',
    portal: 'Mi Portal',
    history: 'Mi historial',
    companies: 'Catálogo de Empresas',
    substances: 'Catálogo de Sustancias',
    years: 'Años Fiscales',
    audit: 'Auditoría',
    tools: 'Herramientas'
};

// Pestaña de aterrizaje según el rol
window.landingTab = function(user) {
    if (!user) return 'quotas';
    if (user.role === 'empresa') return 'portal';
    if (user.role === 'ing') return 'quotas';
    return 'requests';
};

let authScreenShown = false;
// Las pantallas de sesión (modo API) dibujan #auth-screen por su cuenta: renderAll no debe borrarlas.
window.fijarAuthMostrada = function(valor) { authScreenShown = !!valor; };

window.renderAll = function() {
    // En modo API el servidor vence las solicitudes: aquí no se hace ninguna petición por dibujar.
    if (!(window.esModoApi && window.esModoApi()) && typeof window.expireRegistrationRequests === 'function') window.expireRegistrationRequests();
    const user = typeof window.currentUser === 'function' ? window.currentUser() : null;
    const shell = document.getElementById('app-shell');
    const auth = document.getElementById('auth-screen');
    if (!user) {
        // Sin sesión: solo se muestra el acceso (se dibuja una vez, para no borrar lo que se escribe)
        if (shell) { shell.classList.add('hidden'); shell.classList.remove('flex'); }
        if (auth) auth.classList.remove('hidden');
        if (!authScreenShown && typeof window.renderAuthScreen === 'function') window.renderAuthScreen('login');
        authScreenShown = true;
        return;
    }
    authScreenShown = false;
    if (auth) { auth.classList.add('hidden'); auth.innerHTML = ''; }
    if (shell) { shell.classList.remove('hidden'); shell.classList.add('flex'); }

    // Una pestaña no permitida para el rol lleva a la pestaña de aterrizaje
    const allowed = window.visibleTabs(user);
    if (!allowed.includes(window.appState.activeTab)) window.appState.activeTab = window.landingTab(user);

    updateShellForUser(user);
    updateGlobalDropdowns();
    updateFiscalYearControl(user);
    renderActiveTab();
    updateTopRegisterButton();
    window.savePersistedState();
};

// Barra lateral, selector móvil y barra superior según el usuario en sesión
function updateShellForUser(user) {
    // 'history' solo tiene botón para la empresa ("Mi historial"); el resto la abre desde el Catálogo de Empresas
    const allowed = window.visibleTabs(user).filter(t => t !== 'history' || user.role === 'empresa');
    const active = window.appState.activeTab;
    tabs.forEach(t => {
        const btn = document.getElementById('tab-' + t);
        if (!btn) return;
        btn.style.display = allowed.includes(t) ? '' : 'none';
        btn.className = (t === active)
            ? "tab-active flex items-center px-6 py-3 text-left w-full transition-colors duration-150 font-medium text-sm"
            : "tab-inactive flex items-center px-6 py-3 text-left w-full transition-colors duration-150 font-medium text-sm";
    });
    // Los encabezados de grupo solo se muestran si tienen algún botón visible debajo
    const nav = document.querySelector('#app-shell nav');
    if (nav) {
        let head = null, any = false;
        const flush = () => { if (head) head.style.display = any ? '' : 'none'; };
        Array.from(nav.children).forEach(el => {
            if (el.classList.contains('nav-head')) { flush(); head = el; any = false; }
            else if (el.tagName === 'BUTTON' && el.style.display !== 'none') any = true;
        });
        flush();
    }
    const badge = document.getElementById('tab-requests-badge');
    if (badge) {
        const n = typeof window.pendingRequestsCount === 'function' ? window.pendingRequestsCount(user) : 0;
        badge.textContent = n > 99 ? '99+' : String(n);
        badge.classList.toggle('hidden', n <= 0);
    }
    const mobSel = document.getElementById('mobile-nav-select');
    if (mobSel) {
        mobSel.innerHTML = '';
        allowed.forEach(t => mobSel.add(new Option(TAB_LABELS[t] || t, t)));
        mobSel.value = active;
    }
    const resetBtn = document.getElementById('sidebar-reset-btn');
    if (resetBtn) resetBtn.classList.toggle('hidden', !window.can(user, 'techTools'));

    const exportBtn = document.getElementById('top-export-btn');
    if (exportBtn) exportBtn.classList.toggle('hidden', !window.can(user, 'export'));

    const nameEl = document.getElementById('top-user-name');
    const roleEl = document.getElementById('top-user-role');
    if (nameEl) nameEl.textContent = user.username;
    if (roleEl) roleEl.textContent = window.ROLE_LABELS[user.role] || user.role;
    populateDemoUserSwitch(user);
}

// Selector "Cambiar usuario (demo)": usuarios activos agrupados en Administración / Empresas
function populateDemoUserSwitch(user) {
    const sel = document.getElementById('demo-user-switch');
    if (!sel) return;
    sel.innerHTML = '';
    const users = (window.appState.users || []).filter(u => u.active !== false);
    [['Administración', u => u.role !== 'empresa'], ['Empresas', u => u.role === 'empresa']].forEach(([label, test]) => {
        const group = document.createElement('optgroup');
        group.label = label;
        users.filter(test).forEach(u => {
            group.appendChild(new Option(`${window.ROLE_LABELS[u.role] || u.role} · ${u.username}`, u.id));
        });
        if (group.children.length) sel.appendChild(group);
    });
    sel.value = user.id;
}

window.onDemoUserChange = async function(userId) {
    if (!await window.switchDemoUser(userId)) return;
    window.appState.activeTab = window.landingTab(window.currentUser());
    window.renderAll();
    if (typeof window.notifyOnLogin === 'function') window.notifyOnLogin(window.currentUser());
};

window.doLogout = async function() {
    await window.cerrarSesion(() => {
        window.appState.activeTab = null; // al entrar, cada rol empieza en su pestaña
        window.renderAll();
    });
};

// Pantallas que dependen del año fiscal activo. En las demás (catálogos, años, auditoría) el selector se oculta;
// el valor elegido se conserva para cuando se regrese a una de estas pantallas.
const FISCAL_YEAR_TABS = ['quotas', 'mod1', 'mod2', 'mod3', 'portal'];

// El botón "+ Año" lleva a la pestaña de años: solo se muestra a quien tiene esa pestaña.
function updateFiscalYearControl(user) {
    const ctrl = document.getElementById('fiscal-year-control');
    if (ctrl) ctrl.classList.toggle('hidden', !FISCAL_YEAR_TABS.includes(window.appState.activeTab));
    const addYear = document.getElementById('fiscal-year-add');
    if (addYear) addYear.classList.toggle('hidden', !window.visibleTabs(user).includes('years'));
}

function updateGlobalDropdowns() {
    const fySelect = document.getElementById('global-fiscal-year');
    if (fySelect) {
        const currentVal = fySelect.value ? Number(fySelect.value) : window.currentFiscalYear();
        fySelect.innerHTML = '';
        const sortedYears = [...window.appState.fiscalYears].sort((a,b) => a.year - b.year);
        sortedYears.forEach(y => {
            const opt = new Option(`AF ${y.year}`, y.year);
            if (Number(y.year) === currentVal) opt.selected = true;
            fySelect.add(opt);
        });
        if (!sortedYears.some(y => Number(y.year) === currentVal) && sortedYears.length > 0) {
            // Si ese año no existe, el anterior más cercano: uno futuro llevaría a capturar en el año equivocado.
            const previos = sortedYears.filter(y => Number(y.year) < currentVal);
            fySelect.value = (previos.length ? previos[previos.length - 1] : sortedYears[0]).year;
        }
    }

}

function updateTopRegisterButton() {
    const btn = document.getElementById('top-register-btn');
    if (!btn) return;
    const user = window.currentUser();
    // Solo la empresa solicita, y con al menos un apartado aprobado
    const canRequest = !!user && user.role === 'empresa' && window.userModules(user).some(m => window.can(user, 'requestImport', m));
    btn.style.display = canRequest ? '' : 'none';
    btn.innerText = '+ Solicitar Importación';
    const tab = window.appState.activeTab;
    const color = tab === 'mod2' ? 'emerald' : (tab === 'mod3' ? 'purple' : 'indigo');
    btn.className = `px-3.5 py-1.5 bg-${color}-600 hover:bg-${color}-700 text-white rounded-lg text-xs font-bold shadow-sm transition-colors flex items-center`;
}

function switchTab(tabId) {
    const user = window.currentUser();
    if (!user) { window.renderAll(); return; }
    if (!window.visibleTabs(user).includes(tabId)) tabId = window.landingTab(user);
    window.appState.activeTab = tabId;
    window.renderAll();
}

function renderActiveTab() {
    const contentDiv = document.getElementById('main-content');
    if (!contentDiv) return;
    const currentTab = window.appState.activeTab;
    const currentFY = getActiveFiscalYear();
    const monitoredCompany = getMonitoredCompanyFilter();

    let activeImports = window.appState.imports.filter(imp => Number(imp.fiscalYear) === currentFY);
    if (monitoredCompany) {
        activeImports = activeImports.filter(imp => imp.company === monitoredCompany);
    }

    let html = '';

    if (currentTab === 'quotas') {
        html += renderQuotas();
    } else if (currentTab === 'mod1') {
        html += renderModule1(activeImports);
    } else if (currentTab === 'mod2') {
        html += renderModule2(activeImports);
    } else if (currentTab === 'mod3') {
        html += renderModule3(activeImports);
    } else if (currentTab === 'portal') {
        html += renderCompanyPortal();
    } else if (currentTab === 'companies') {
        html += renderCompanies();
    } else if (currentTab === 'substances') {
        html += renderSubstances();
    } else if (currentTab === 'years') {
        html += renderYears();
    } else if (currentTab === 'audit') {
        html += renderAudit();
    } else if (currentTab === 'requests' || currentTab === 'history' || currentTab === 'tools') {
        const fn = window['render' + currentTab.charAt(0).toUpperCase() + currentTab.slice(1)];
        html += typeof fn === 'function' ? fn() : `<div class="bg-white p-10 rounded-xl border text-center text-gray-500"><div class="text-lg font-bold text-slate-700 mb-1">${escapeHtml(TAB_LABELS[currentTab])}</div>Próximamente.</div>`;
    }

    contentDiv.innerHTML = html;
}

// Si el arranque falla, el usuario ve un aviso en lugar de una página en blanco.
function mostrarFalloDeArranque(err) {
    console.error('No se pudo iniciar el sistema:', err);
    const shell = document.getElementById('app-shell');
    if (shell) { shell.classList.add('hidden'); shell.classList.remove('flex'); }
    const auth = document.getElementById('auth-screen');
    if (!auth) return;
    auth.classList.remove('hidden');
    auth.innerHTML = '';
    const aviso = document.createElement('div');
    aviso.className = 'p-10 text-center text-red-600 font-bold';
    aviso.textContent = 'No se pudo iniciar el sistema. Recarga la página; si el problema continúa, avisa a Sistemas.';
    auth.appendChild(aviso);
}

// La API no respondió (red, espera, 5xx, 429…): se avisa y se ofrece reintentar. No se entra a la
// demostración, no se siembran datos y no se escribe nada en el navegador.
function mostrarSinConexion() {
    const shell = document.getElementById('app-shell');
    if (shell) { shell.classList.add('hidden'); shell.classList.remove('flex'); }
    const auth = document.getElementById('auth-screen');
    if (!auth) return;
    auth.classList.remove('hidden');
    auth.innerHTML = '';
    const caja = document.createElement('div');
    caja.className = 'p-10 text-center';
    const aviso = document.createElement('p');
    aviso.className = 'text-white font-bold mb-4';
    aviso.textContent = window.clienteApi.MENSAJE_RED;
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.className = 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-6 rounded-lg';
    boton.setAttribute('data-accion', 'reintentarConexion');
    boton.textContent = 'Reintentar';
    caja.appendChild(aviso);
    caja.appendChild(boton);
    auth.appendChild(caja);
}

// Primero se elige el modo (demo o conectado a la API) y se inicia su capa de datos; recién entonces se dibuja.
let arrancando = false;
let estadoVaciado = false;
async function arrancar() {
    if (arrancando) return;
    arrancando = true;
    try {
        const modo = await window.detectarModo();
        if (modo === 'sin-conexion') {
            // Los datos de demostración que state.js arma en memoria no deben quedar a la vista.
            if (window.datosApi && typeof window.datosApi.vaciar === 'function') { window.datosApi.vaciar(); estadoVaciado = true; }
            mostrarSinConexion();
            return;
        }
        // Un reintento que termina en demostración vuelve a armar en memoria lo que se vació.
        if (modo === 'demo' && estadoVaciado) { Object.assign(window.appState, window.buildDemoStateV2()); estadoVaciado = false; }
        window.elegirDatos(modo);
        if (!window.datos) throw new Error('Modo API no disponible');
        if (window.esModoApi() && typeof window.prepararShellApi === 'function') window.prepararShellApi();
        if (!window.esModoApi()) {
            const banda = document.getElementById('demo-band');
            if (banda) banda.classList.remove('hidden');
        }
        const inicio = await window.datos.iniciar();
        if (inicio && inicio.ok === false && inicio.reason !== 'sesion_terminada') throw new Error(inicio.error || 'No se pudo iniciar la sesión');
        // La sesión terminó durante la carga: la pantalla de entrar ya tiene su aviso; no se dibuja encima.
        if (inicio && inicio.reason === 'sesion_terminada') return;
        if (!window.esModoApi() && typeof window.expireRegistrationRequests === 'function') await window.expireRegistrationRequests();
        // Modo API: una sesión a medias (segundo factor o cambio de contraseña) continúa en su pantalla.
        const pendiente = window.esModoApi() && window.datosApi.estadoPendiente();
        if (pendiente) await window.renderPantallaSesion(pendiente);
        else window.renderAll();
    } catch (err) {
        mostrarFalloDeArranque(err);
        return;
    } finally {
        arrancando = false;
    }
    // Revisa vencimientos cada minuto; vuelve a dibujar solo si venció algo (en modo API lo hace el servidor)
    if (!window.esModoApi()) {
        setInterval(async () => {
            if (typeof window.expireRegistrationRequests === 'function' && await window.expireRegistrationRequests() > 0) window.renderAll();
        }, 60000);
    }
}

// Inicializar al cargar la ventana
window.addEventListener('DOMContentLoaded', arrancar);

// Acciones de index.html (barra lateral y barra superior).
window.registrarAccion('onDemoUserChangeDesdeSelect', el => window.onDemoUserChange(el.value));
window.registrarAccionesSimples(['renderAll', 'doLogout']);
window.registrarAccion('reintentarConexion', () => arrancar());
