/* Historial por empresa (spec §6.7). companyHistory y companySignedRecords no tocan el DOM y se prueban en Node. */

const HISTORY_KINDS = window.HISTORY_KINDS = {
    registro: 'Registro', revision: 'Revisión del encargado', resolucion: 'Resolución', vencimiento: 'Vencimiento', cancelacion: 'Cancelación',
    sesion: 'Inicio de sesión', solicitud: 'Solicitud', anulacion: 'Anulación', baja: 'Baja', reactivacion: 'Reactivación',
    edicion: 'Edición', cuota: 'Cuota', asignacion: 'Asignación', exportacion: 'Exportación', respaldo: 'Respaldo',
    general: 'General'
};

// Entradas de la bitácora ligadas a la empresa por companyId (sin buscar texto), más recientes primero.
// from/to: 'YYYY-MM-DD', ambos inclusivos.
// La revisión del encargado es interna: la empresa no la ve (la API aplica lo mismo).
window.companyHistory = function(companyId, { kind, from, to } = {}) {
    const user = window.currentUser();
    const esEmpresa = !!user && user.role === 'empresa';
    const logs = (window.appState.auditLogs || []).filter(a => {
        if (!companyId || a.companyId !== companyId) return false;
        if (esEmpresa && a.kind === 'revision') return false;
        if (kind && kind !== 'todos' && (a.kind || 'general') !== kind) return false;
        const day = String(a.timestamp || '').slice(0, 10);
        if (from && day < from) return false;
        if (to && day > to) return false;
        return true;
    });
    // Orden estable: a igual fecha se conserva el orden de la bitácora (lo más nuevo primero)
    return logs.map((a, i) => ({ a, i }))
        .sort((x, y) => String(y.a.timestamp || '').localeCompare(String(x.a.timestamp || '')) || x.i - y.i)
        .map(x => x.a);
};

// Registros firmados de la empresa: solicitudes de registro, sus importaciones y su historial de bajas.
window.companySignedRecords = function(companyId) {
    const s = window.appState;
    const out = [];
    // owner aporta folio y decisión cuando el objeto firmado es de un registro migrado (sin esos campos)
    const add = (o, label, owner) => {
        if (o && typeof o === 'object') out.push({ folio: o.folio || (owner && (owner.folio || owner.requestFolio)) || '', decision: o.decision || (owner && owner.status) || '', at: o.at || '', short: o.short || '', reason: o.reason || '', label });
    };
    (s.registrationRequests || []).filter(r => r.companyId === companyId).forEach(r => add(r.resolution, 'Registro', r));
    (s.imports || []).filter(i => i.companyId === companyId).forEach(i => { add(i.resolution, 'Importación', i); add(i.anulacion, 'Importación', Object.assign({}, i, { status: 'anulada' })); });
    const c = (s.companies || []).find(x => x.id === companyId);
    ((c && c.bajaHistory) || []).forEach(b => add(b, 'Empresa'));
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
};

const enModoApi = () => typeof window.esModoApi === 'function' && window.esModoApi();

// Tipos que acepta el filtro de la API (la demo usa HISTORY_KINDS).
const HISTORY_KINDS_API = ['registro', 'solicitud', 'revision', 'resolucion', 'cancelacion', 'vencimiento', 'baja', 'reactivacion', 'cuota', 'asignacion', 'edicion', 'sesion', 'seguridad', 'general'];
function historyKindLabel(k) { return HISTORY_KINDS[k] || (k === 'seguridad' ? 'Seguridad' : k); }

// Tope de firmas que devuelve la API (sin paginación): FILAS_MAXIMAS del servidor.
const HISTORY_FIRMAS_TOPE = 100000;
const HISTORY_AVISO_MAS = 'Se muestran los movimientos más recientes; hay más.';
const HISTORY_AVISO_FIRMAS = 'Se muestran las firmas más recientes; hay más.';

// Cargas en curso (empresa + filtros) para no repetir la petición mientras se dibuja.
const historyPendientes = new Set();

// Movimientos y firmas de la empresa según el modo. En modo API salen de appState.historial; si no están
// al día con los filtros actuales se piden y se vuelve a dibujar al llegar.
function historyDatos(companyId) {
    const f = window.historyFilters;
    if (!enModoApi()) {
        return { logs: window.companyHistory(companyId, { kind: f.kind, from: f.from, to: f.to }), recs: window.companySignedRecords(companyId), cargando: false, error: null, mas: false, tope: false };
    }
    const clave = window.datosApi.claveHistorial(f);
    const h = (window.appState.historial || {})[companyId];
    if (h && h.clave === clave) return { logs: h.movimientos, recs: h.firmas, cargando: false, error: h.error, mas: h.siguiente !== null && h.siguiente !== undefined, tope: h.firmas.length >= HISTORY_FIRMAS_TOPE };
    const llave = companyId + '|' + clave;
    if (!historyPendientes.has(llave)) {
        historyPendientes.add(llave);
        window.datos.cargarHistorial(companyId, { kind: f.kind, from: f.from, to: f.to })
            .catch(() => ({ ok: false }))
            .then(() => {
                historyPendientes.delete(llave);
                if (typeof window.renderAll === 'function') window.renderAll();
            });
    }
    return { logs: h ? h.movimientos : [], recs: h ? h.firmas : [], cargando: true, error: null, mas: false, tope: false };
}

// Empresa cuyo historial se muestra: la propia si es empresa; si no, la elegida.
window.historyTargetId = function() {
    const user = window.currentUser();
    if (user && user.role === 'empresa') return user.companyId;
    return window.appState.historyCompanyId || null;
};

window.historyFilters = { kind: 'todos', from: '', to: '' };
window.setHistoryFilter = function(key, value) {
    window.historyFilters[key] = value;
    window.renderAll();
};
window.setHistoryCompany = function(id) {
    window.appState.historyCompanyId = id || null;
    window.renderAll();
};
window.openCompanyHistory = function(id) {
    window.appState.historyCompanyId = id;
    if (enModoApi() && window.appState.historial) delete window.appState.historial[id];
    window.historyFilters = { kind: 'todos', from: '', to: '' };
    if (typeof window.switchTab === 'function') window.switchTab('history'); else window.renderAll();
};

function historyFormatDecision(d) {
    const map = { aprobada: 'Aprobada', rechazada: 'Rechazada', anulada: 'Anulada', baja: 'Baja', reactivacion: 'Reactivación', reactivada: 'Reactivación' };
    return map[d] || String(d || '');
}
// Fecha de una firma en hora local (dd/mm/aaaa hh:mm)
function historyStamp(at) { return at ? window.formatDateTimeMX(at) : ''; }

function historyFirmasHtml(companyId, recs) {
    if (!recs) recs = window.companySignedRecords(companyId);
    return `
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mt-6">
            <div class="px-5 py-3 border-b border-gray-100 bg-gray-50 text-sm font-bold text-gray-800">Firmas</div>
            <div class="overflow-x-auto"><table class="w-full text-left border-collapse">
                <thead><tr class="bg-gray-50 border-b text-xs uppercase text-gray-500">
                    <th class="p-3">Folio</th><th class="p-3">Tipo</th><th class="p-3">Decisión</th><th class="p-3">Fecha</th><th class="p-3">Firma digital</th></tr></thead>
                <tbody class="divide-y text-sm">
                ${recs.length === 0 ? '<tr><td colspan="5" class="p-6 text-center text-gray-400">Sin resoluciones firmadas.</td></tr>' : recs.map(r => `
                    <tr><td class="p-3 font-mono text-xs font-bold text-indigo-700">${escapeHtml(r.folio)}</td>
                    <td class="p-3 text-xs">${escapeHtml(r.label)}</td>
                    <td class="p-3 text-xs font-semibold" ${r.reason ? `title="${escapeHtml(r.reason)}"` : ''}>${escapeHtml(historyFormatDecision(r.decision))}</td>
                    <td class="p-3 font-mono text-xs text-gray-500 whitespace-nowrap">${escapeHtml(historyStamp(r.at))}</td>
                    <td class="p-3 font-mono text-xs">${r.short ? escapeHtml(r.short) : '<span class="text-gray-400">—</span>'}</td></tr>`).join('')}
                </tbody></table></div>
        </div>`;
}

window.renderHistory = function(companyId) {
    const user = window.currentUser();
    const isCompany = !!user && user.role === 'empresa';
    const id = isCompany ? user.companyId : (companyId || window.historyTargetId());
    const companies = window.appState.companies || [];
    const company = companies.find(c => c.id === id);
    let html = `<div class="mb-6"><span class="text-xs font-bold uppercase tracking-wider text-indigo-600">Línea de tiempo</span>
        <h2 class="text-2xl font-bold text-gray-800">${isCompany ? 'Mi historial' : 'Historial por empresa'}</h2></div>`;
    if (!isCompany) {
        html += `<div class="mb-4 bg-white border border-gray-200 rounded-xl p-3.5 shadow-sm">
            <label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Empresa</label>
            <select data-al-cambiar="setHistoryCompany" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white">
                <option value="">Seleccione una empresa…</option>
                ${companies.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === id ? 'selected' : ''}>${escapeHtml(c.name)}${isActive(c) ? '' : ' (no activa)'}</option>`).join('')}
            </select></div>`;
    }
    if (!company) return html + `<div class="bg-white p-8 rounded-xl border text-center text-gray-500">${isCompany ? 'No se encontró tu empresa.' : 'Elija una empresa para ver su historial.'}</div>`;

    const f = window.historyFilters;
    const datos = historyDatos(company.id);
    const logs = datos.logs;
    const kinds = (enModoApi() ? HISTORY_KINDS_API : Object.keys(HISTORY_KINDS)).filter(k => !isCompany || k !== 'revision');
    html += `
        <div class="mb-4 flex flex-wrap items-end gap-3 bg-white border border-gray-200 rounded-xl p-3.5 shadow-sm">
            <div><label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Tipo</label>
                <select data-al-cambiar="setHistoryFilter" data-campo="kind" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white">
                    <option value="todos" ${f.kind === 'todos' ? 'selected' : ''}>Todos</option>
                    ${kinds.map(k => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${historyKindLabel(k)}</option>`).join('')}
                </select></div>
            <div><label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Desde</label>
                <input type="date" value="${escapeHtml(f.from)}" data-al-cambiar="setHistoryFilter" data-campo="from" class="p-2 border border-gray-300 rounded-lg text-xs bg-white"></div>
            <div><label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Hasta</label>
                <input type="date" value="${escapeHtml(f.to)}" data-al-cambiar="setHistoryFilter" data-campo="to" class="p-2 border border-gray-300 rounded-lg text-xs bg-white"></div>
            <button data-accion="printHistory" class="ml-auto px-4 py-2 bg-slate-900 hover:bg-slate-700 text-white rounded-lg text-xs font-bold shadow-sm">Imprimir</button>
        </div>
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div class="px-5 py-3 border-b border-gray-100 bg-gray-50 text-sm font-bold text-gray-800">${escapeHtml(company.name)}
                <span class="ml-2 text-xs font-semibold text-gray-500">${datos.cargando ? 'Cargando…' : `${logs.length} movimiento(s)`}</span></div>
            ${datos.mas ? `<div class="px-5 py-2 text-xs font-semibold text-amber-700">${HISTORY_AVISO_MAS}</div>` : ''}
            ${datos.tope ? `<div class="px-5 py-2 text-xs font-semibold text-amber-700">${HISTORY_AVISO_FIRMAS}</div>` : ''}
            ${datos.error ? `<div class="px-5 py-2 text-xs font-semibold text-red-600">${escapeHtml(datos.error)}</div>` : ''}
            <div class="overflow-x-auto"><table class="w-full text-left border-collapse">
                <thead><tr class="bg-gray-50 border-b text-xs uppercase text-gray-500">
                    <th class="p-3.5">Fecha / Hora</th><th class="p-3.5">Usuario</th><th class="p-3.5">Apartado</th><th class="p-3.5">Tipo</th><th class="p-3.5">Movimiento</th></tr></thead>
                <tbody class="divide-y text-sm">
                ${logs.length === 0 ? `<tr><td colspan="5" class="p-8 text-center text-gray-400">${datos.cargando ? 'Cargando…' : 'Sin movimientos con estos filtros.'}</td></tr>` : logs.map(a => `
                    <tr><td class="p-3.5 font-mono text-xs text-gray-500 whitespace-nowrap">${escapeHtml(a.timestamp)}</td>
                    <td class="p-3.5 font-bold text-indigo-700 whitespace-nowrap">${escapeHtml(a.user)}</td>
                    <td class="p-3.5 text-xs font-semibold">${escapeHtml(a.module)}</td>
                    <td class="p-3.5 text-xs">${escapeHtml(historyKindLabel(a.kind || 'general'))}</td>
                    <td class="p-3.5 text-xs text-gray-700">${escapeHtml(a.action)}</td></tr>`).join('')}
                </tbody></table></div>
            ${datos.mas ? '<div class="p-3 border-t border-gray-100 text-center"><button type="button" data-accion="cargarMasHistorial" class="px-4 py-2 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg text-xs font-bold text-gray-700">Ver más</button></div>' : ''}
        </div>
        ${historyFirmasHtml(company.id, datos.recs)}`;
    return html;
};

// Impresión: reutiliza el contenedor y los estilos de los reportes (#printable-report).
window.printHistory = function() {
    const id = window.historyTargetId();
    const company = (window.appState.companies || []).find(c => c.id === id);
    const container = document.getElementById('printable-report');
    if (!company || !container) { window.print(); return; }
    const { logs, recs, mas, tope } = historyDatos(id);
    const avisos = (mas ? `<p>${HISTORY_AVISO_MAS}</p>` : '') + (tope ? `<p>${HISTORY_AVISO_FIRMAS}</p>` : '');
    const TH = 'class="rpt-th"';
    const TD = 'class="rpt-td rpt-td-compacto"';
    const header = typeof window.reportHeaderHtml === 'function'
        ? window.reportHeaderHtml(`Historial de ${company.name}`, [`RTN: ${company.rtn || '—'}`])
        : `<h1>${escapeHtml(company.name)}</h1>`;
    container.innerHTML = `${header}
        ${avisos}
        <table class="rpt-tabla"><thead><tr><th ${TH}>Fecha / Hora</th><th ${TH}>Usuario</th><th ${TH}>Apartado</th><th ${TH}>Movimiento</th></tr></thead><tbody>
        ${logs.map(a => `<tr><td ${TD}>${escapeHtml(a.timestamp)}</td><td ${TD}>${escapeHtml(a.user)}</td><td ${TD}>${escapeHtml(a.module)}</td><td ${TD}>${escapeHtml(a.action)}</td></tr>`).join('') || `<tr><td ${TD} colspan="4">Sin movimientos.</td></tr>`}
        </tbody></table>
        <h2 class="rpt-h2">Firmas</h2>
        <table class="rpt-tabla"><thead><tr><th ${TH}>Folio</th><th ${TH}>Decisión</th><th ${TH}>Fecha</th><th ${TH}>Firma digital</th></tr></thead><tbody>
        ${recs.map(r => `<tr><td ${TD}>${escapeHtml(r.folio)}</td><td ${TD}>${escapeHtml(historyFormatDecision(r.decision))}</td><td ${TD}>${escapeHtml(historyStamp(r.at))}</td><td ${TD}>${escapeHtml(r.short)}</td></tr>`).join('') || `<tr><td ${TD} colspan="4">Sin firmas.</td></tr>`}
        </tbody></table>`;
    document.body.classList.add('printing-report');
    const cleanup = () => { document.body.classList.remove('printing-report'); container.innerHTML = ''; window.removeEventListener('afterprint', cleanup); };
    window.addEventListener('afterprint', cleanup);
    window.print();
};

// Acciones de las plantillas de este archivo.
window.registrarAccion('setHistoryCompany', el => window.setHistoryCompany(el.value));
window.registrarAccion('setHistoryFilter', el => window.setHistoryFilter(el.dataset.campo, el.value));
window.cargarMasHistorial = async function() {
    const id = window.historyTargetId();
    const h = id && (window.appState.historial || {})[id];
    if (!h || h.siguiente === null || h.siguiente === undefined) return;
    const f = window.historyFilters;
    const r = await window.datos.cargarHistorial(id, { kind: f.kind, from: f.from, to: f.to, antesDe: h.siguiente });
    if (!r.ok) {
        await window.customAlert('No se pudo cargar el historial', r.error, 'error');
        return;
    }
    window.renderAll();
};
window.registrarAccionesSimples(['cargarMasHistorial']);
window.registrarAccion('printHistory', () => window.printHistory());
