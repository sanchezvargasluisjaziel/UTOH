/* Utilidades: año fiscal, folios, bitácora y filtros activos. */

// Año fiscal en curso (hora local).
window.currentFiscalYear = function() {
    const d = new Date();
    return d.getMonth() === 0 && d.getDate() === 1 ? d.getFullYear() - 1 : d.getFullYear();
};

// Regla Fiscal: Del 2 de Enero al 31 de Diciembre según FECHA DE ORDEN
window.calculateFiscalYear = function(orderDateString) {
    if (!orderDateString) return window.currentFiscalYear();
    const parts = orderDateString.split('-');
    if (parts.length < 3) return window.currentFiscalYear();
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const day = parseInt(parts[2], 10);
    if (month === 1 && day === 1) return year - 1;
    return year;
};

// dd/mm/aaaa hh:mm (hora local) a partir de una fecha ISO
window.formatDateTimeMX = function(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// Nombres oficiales de los tres apartados (antes "Módulo 1/2/3"). El número sigue siendo la clave interna.
window.MODULE_NAMES = {
    '1': 'Sustancias reguladas sujetas a cuota',
    '2': 'Sustancias reguladas sin cuota',
    '3': 'Equipos y aparatos regulados'
};
window.moduleName = function(mod) {
    return window.MODULE_NAMES[String(mod)] || 'Sistema';
};

// Activo = no dado de baja (bajas lógicas: `active:false` o, en empresas, `status:'baja'`).
window.isActive = function(x) {
    return !!x && x.active !== false && x.status !== 'baja';
};

// "Mostrar bajas" por catálogo (estado de interfaz, no se guarda).
window.showBajas = function(cat) {
    return !!(window.appState.showBajas && window.appState.showBajas[cat]);
};
window.toggleShowBajas = function(cat) {
    if (!window.appState.showBajas) window.appState.showBajas = {};
    window.appState.showBajas[cat] = !window.showBajas(cat);
    window.renderAll();
};
window.renderBajasToggle = function(cat) {
    return `<label class="text-xs font-bold text-gray-600 flex items-center gap-2 cursor-pointer"><input type="checkbox" ${window.showBajas(cat) ? 'checked' : ''} data-al-cambiar="toggleShowBajas" data-cat="${window.escapeHtml(cat)}" class="rounded h-3.5 w-3.5">Mostrar bajas</label>`;
};
// Filtra una lista del catálogo: oculta las bajas salvo que el filtro esté activo.
window.visibleByBaja = function(list, cat) {
    return window.showBajas(cat) ? list : list.filter(window.isActive);
};
// Insignia "Baja" con el motivo en title (escapado).
window.bajaBadge = function(x) {
    const reason = x && x.baja && x.baja.reason ? x.baja.reason : '';
    const esc = typeof window.escapeHtml === 'function' ? window.escapeHtml : (v => String(v).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'));
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-700 whitespace-nowrap"${reason ? ` title="${esc(reason)}"` : ''}>Baja</span>`;
};
// Clase de fila atenuada para lo dado de baja.
window.bajaRowClass = function(x) {
    return window.isActive(x) ? 'hover:bg-gray-50' : 'bg-gray-50 opacity-60';
};

// Botón de acción de una fila de importación: Anular (solo Jefe, solo aprobadas). No se editan (spec §6.4). Nada se borra físicamente.
window.renderImportActions = function(imp) {
    const user = typeof window.currentUser === 'function' ? window.currentUser() : null;
    const id = window.escapeHtml(imp.id);
    let html = '';
    if (window.importStatus(imp) === 'aprobada' && window.can(user, 'annul', imp.module)) {
        html += `<button data-accion="annulImportPrompt" data-id="${id}" class="text-red-500 hover:text-red-700 font-bold text-xs">Anular</button>`;
    }
    return html;
};

// Apartados en los que participa una empresa en un año fiscal: con cuota si tiene cuotas asignadas,
// los asignados en Asignación de Cuota (sin cuota / equipos) y cualquiera donde tenga importaciones aprobadas (o sin estado).
window.companyModules = function(companyName, fy) {
    const mods = new Set();
    if (window.appState.quotas.some(q => q.company === companyName && Number(q.year) === Number(fy) && window.isActive(q))) mods.add('1');
    const comp = window.appState.companies.find(c => c.name === companyName);
    ((comp && comp.assignments) || []).filter(window.isActive).forEach(a => mods.add(String(a.module)));
    window.appState.imports
        .filter(i => i.company === companyName && Number(i.fiscalYear) === Number(fy) && window.importStatus(i) === 'aprobada')
        .forEach(i => mods.add(String(i.module)));
    return ['1', '2', '3'].filter(m => mods.has(m));
};

// Empresas de un apartado sin cuota / equipos: las asignadas más las que tienen importaciones en la lista dada.
// Respeta la vista filtrada por empresa (selector de usuario).
window.companiesInModule = function(mod, importsList) {
    const monitored = getMonitoredCompanyFilter();
    const names = new Set(importsList.map(i => i.company));
    window.appState.companies.forEach(c => {
        if (window.isActive(c) && (c.assignments || []).some(a => window.isActive(a) && a.module === String(mod))) names.add(c.name);
    });
    return [...names].filter(n => !monitored || n === monitored).sort((a, b) => a.localeCompare(b));
};

// Sustancias o equipos de una empresa en un apartado: asignados más los que importó en la lista dada.
window.substancesOfCompanyInModule = function(companyName, mod, compImports) {
    const comp = window.appState.companies.find(c => c.name === companyName);
    const names = new Set(((comp && comp.assignments) || []).filter(a => window.isActive(a) && a.module === String(mod)).map(a => a.substance));
    compImports.forEach(i => names.add(i.type));
    return [...names];
};

window.generateTrackingFolio = function(fy, mod) {
    const randomDigits = Math.floor(100000 + Math.random() * 900000);
    return `UTOH-${fy}-M${mod}-${randomDigits}`;
};

window.generateAuthHash = function() {
    const s4 = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).substring(1).toUpperCase();
    return `${s4()}-${s4()}-${s4()}-UTOH-${s4()}`;
};

// meta: { kind, companyId, module, user } — meta.user reemplaza la etiqueta del usuario en sesión (p. ej. 'Sistema').
window.logAudit = function(actionText, moduleName = 'Sistema', meta = {}) {
    if (window.esModoApi && window.esModoApi()) return; // en modo API la bitácora la escribe la API
    meta = meta || {};
    const user = meta.user ? String(meta.user) : (typeof window.currentUserLabel === 'function' ? window.currentUserLabel() : 'Sistema');
    const now = new Date();
    const ts = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    const entry = {
        id: 'aud_' + Date.now() + Math.random(),
        timestamp: ts,
        user,
        module: moduleName,
        action: actionText,
        kind: meta.kind || 'general'
    };
    if (meta.companyId) entry.companyId = meta.companyId;
    if (meta.module) entry.moduleId = String(meta.module);
    window.appState.auditLogs.unshift(entry);
};

function getActiveFiscalYear() {
    const sel = document.getElementById('global-fiscal-year');
    if (sel && sel.value) return Number(sel.value);
    return window.currentFiscalYear();
}

// Deja elegido un año en el selector. Uno recién agregado aún no está en la lista (se arma al dibujar):
// sin su opción el selector quedaría vacío y regresaría al año en curso.
window.elegirAnioFiscal = function(year) {
    const sel = document.getElementById('global-fiscal-year');
    if (!sel) return;
    if (!Array.from(sel.options || []).some(o => Number(o.value) === Number(year))) sel.add(new Option(`AF ${year}`, year));
    sel.value = String(year);
};

// Los filtros de las pantallas no pasan de un usuario a otro.
window.quitarFiltros = function() {
    if (window.reportFilters) Object.keys(window.reportFilters).forEach(k => { window.reportFilters[k] = 'all'; });
    if (window.historyFilters) window.historyFilters = { kind: 'todos', from: '', to: '' };
    ['inboxFilter', 'historyCompanyId', 'statusFilter', 'showBajas'].forEach(k => { delete window.appState[k]; });
};

function getMonitoredCompanyFilter() {
    const u = typeof window.currentUser === 'function' ? window.currentUser() : null;
    if (u && u.role === 'empresa') {
        const c = window.appState.companies.find(x => x.id === u.companyId);
        return c ? c.name : null;
    }
    return null;
}

// ---- Estado de las solicitudes de importación ----
window.IMPORT_STATUSES = ['pendiente', 'aprobada', 'rechazada', 'cancelada', 'anulada'];
window.STATUS_LABELS = { pendiente: 'Pendiente', aprobada: 'Aprobada', rechazada: 'Rechazada', cancelada: 'Cancelada', anulada: 'Anulada' };
window.STATUS_CLASSES = {
    pendiente: 'bg-amber-100 text-amber-800',
    aprobada: 'bg-emerald-100 text-emerald-800',
    rechazada: 'bg-red-100 text-red-800',
    cancelada: 'bg-gray-200 text-gray-700',
    anulada: 'bg-slate-300 text-slate-800'
};

// Estado efectivo: los registros anteriores sin estado cuentan como aprobados.
window.importStatus = function(imp) {
    return (imp && imp.status) || 'aprobada';
};

// Motivo visible de una importación (anulación primero, luego resolución).
window.statusReason = function(imp) {
    const r = imp && (imp.status === 'anulada' && imp.anulacion ? imp.anulacion : imp.resolution);
    return r && r.reason ? r.reason : '';
};

// Insignia HTML del estado. Estado desconocido: texto escapado en gris. El motivo va en title (escapado).
window.statusBadge = function(status, imp) {
    const esc = typeof window.escapeHtml === 'function' ? window.escapeHtml : (v => String(v).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'));
    const known = Object.prototype.hasOwnProperty.call(window.STATUS_LABELS, status);
    const label = known ? window.STATUS_LABELS[status] : String(status === undefined || status === null ? '' : status);
    const cls = known ? window.STATUS_CLASSES[status] : 'bg-gray-100 text-gray-600';
    const reason = imp ? window.statusReason(imp) : '';
    const title = reason ? ` title="${esc(reason)}"` : '';
    const click = imp && imp.id ? ` data-accion="showResolutionDetail" data-id="${esc(String(imp.id))}"` : '';
    const clase = `px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${cls}`;
    // La que abre el detalle es un botón: se alcanza con Tab y se activa con Enter.
    return click
        ? `<button type="button" class="${clase} cursor-pointer"${title}${click}>${esc(label)}</button>`
        : `<span class="${clase}"${title}>${esc(label)}</span>`;
};

// Filtro de estado por apartado (estado de interfaz, no se guarda).
window.getStatusFilter = function(mod) {
    const f = window.appState.statusFilter && window.appState.statusFilter[String(mod)];
    return f && window.IMPORT_STATUSES.includes(f) ? f : 'todos';
};
window.setStatusFilter = function(mod, value) {
    if (!window.appState.statusFilter) window.appState.statusFilter = {};
    window.appState.statusFilter[String(mod)] = window.IMPORT_STATUSES.includes(value) ? value : 'todos';
    window.renderAll();
};
window.applyStatusFilter = function(list, mod) {
    const f = window.getStatusFilter(mod);
    return f === 'todos' ? list : list.filter(i => window.importStatus(i) === f);
};
window.renderStatusFilter = function(mod) {
    const f = window.getStatusFilter(mod);
    const opts = [['todos', 'Todos']].concat(window.IMPORT_STATUSES.map(s => [s, window.STATUS_LABELS[s]]));
    return `<label class="text-xs font-bold text-gray-600 flex items-center gap-2">Estado
        <select data-al-cambiar="setStatusFilter" data-mod="${window.escapeHtml(String(mod))}" class="p-2 border border-gray-300 rounded-lg text-xs bg-white">
            ${opts.map(([v, l]) => `<option value="${v}" ${f === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>`;
};
window.countPending = function(list) {
    return list.filter(i => i.status === 'pendiente').length;
};

// Acciones de las plantillas de este archivo.
window.registrarAccion('toggleShowBajas', el => window.toggleShowBajas(el.dataset.cat));
window.registrarAccion('annulImportPrompt', el => window.annulImportPrompt(el.dataset.id));
window.registrarAccion('showResolutionDetail', el => window.showResolutionDetail(el.dataset.id));
window.registrarAccion('setStatusFilter', el => window.setStatusFilter(el.dataset.mod, el.value));
