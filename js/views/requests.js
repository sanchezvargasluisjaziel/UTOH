/* Bandeja de solicitudes (spec §6.8). Los ayudantes de arriba no tocan el DOM y se prueban en Node. */

// ------------------------------------------------------------------ ayudantes sin DOM

const REQ_STATUS_LABEL = { pendiente: 'Pendiente', aprobada: 'Aprobada', rechazada: 'Rechazada', vencida: 'Vencida', cancelada: 'Cancelada', anulada: 'Anulada' };
const REQ_STATUS_CLASS = {
    pendiente: 'bg-amber-100 text-amber-800', aprobada: 'bg-emerald-100 text-emerald-800', rechazada: 'bg-red-100 text-red-800',
    vencida: 'bg-gray-200 text-gray-700', cancelada: 'bg-gray-200 text-gray-700', anulada: 'bg-gray-200 text-gray-700'
};

// Paso del encargado: su opinión, si ya la dio; si no, en revisión mientras siga pendiente.
const REVIEW_LABEL = { recomendada: 'Aprobada por el encargado', no_recomendada: 'No recomendada', en_revision: 'En revisión', sin_revision: 'Sin revisión' };
const REVIEW_CLASS = {
    recomendada: 'bg-emerald-100 text-emerald-800', no_recomendada: 'bg-red-100 text-red-800',
    en_revision: 'bg-amber-100 text-amber-800', sin_revision: 'bg-gray-200 text-gray-700'
};
function reviewState(x) {
    if (x.review) return x.review.opinion;
    return x.status === 'pendiente' ? 'en_revision' : 'sin_revision';
}
// El encargado revisa una vez las pendientes de su apartado.
function canReview(user, x) {
    return x.status === 'pendiente' && !x.review && window.can(user, 'review', x.module);
}

// Apartado visible para el usuario: null = todos, '1'|'2'|'3' = solo ese, false = ninguno.
function inboxScope(user) {
    if (!user) return false;
    if (user.role === 'jefe') return null;
    if (window.ROLE_MODULE && window.ROLE_MODULE[user.role]) return window.ROLE_MODULE[user.role];
    return false;
}

// Solicitudes de la bandeja para el usuario, más recientes primero.
window.listInboxItems = function(user, { kind, module, status } = {}) {
    const scope = inboxScope(user);
    if (scope === false) return [];
    const state = window.appState;
    const now = Date.now();
    const items = [];
    const okModule = m => (scope === null || String(m) === scope) && (!module || String(m) === String(module));
    const okStatus = s => !status || status === 'todas' || s === status;
    if (!kind || kind === 'registro') {
        (state.registrationRequests || []).forEach(r => {
            if (!okModule(r.module) || !okStatus(r.status)) return;
            const c = state.companies.find(x => x.id === r.companyId);
            const item = { kind: 'registro', id: r.id, folio: r.folio, companyName: c ? c.name : '(empresa no encontrada)', module: String(r.module), status: r.status, review: r.review, createdAt: r.createdAt, expiresAt: r.expiresAt };
            if (r.status === 'pendiente') item.remainingMs = Date.parse(r.expiresAt) - now;
            items.push(item);
        });
    }
    if (!kind || kind === 'importacion') {
        (state.imports || []).forEach(i => {
            // Los movimientos anteriores sin estado no son solicitudes
            if (!i.status || !okModule(i.module) || !okStatus(i.status)) return;
            items.push({ kind: 'importacion', id: i.id, folio: i.requestFolio || '', companyName: i.company || '', module: String(i.module), status: i.status, review: i.review, createdAt: i.requestedAt || i.orderDate || '' });
        });
    }
    return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
};

// '3 d 4 h', 'menos de 1 h' o 'vencida'.
window.formatRemaining = function(ms) {
    if (!(ms > 0)) return 'vencida';
    const hours = Math.floor(ms / 3600000);
    if (hours < 1) return 'menos de 1 h';
    const d = Math.floor(hours / 24);
    return `${d} d ${hours % 24} h`;
};

// Reglas que se revisan al aprobar una importación: [{ label, ok }]
window.importRuleChecks = function(imp) {
    const state = window.appState;
    const mod = String(imp.module);
    const checks = [];
    const company = state.companies.find(c => c.id === imp.companyId) || state.companies.find(c => c.name === imp.company);
    checks.push({ label: 'Empresa activa', ok: !!company && company.status === 'activa' });
    const approved = company && typeof window.approvedModules === 'function' ? window.approvedModules(company.id) : [];
    checks.push({ label: 'Apartado aprobado para la empresa', ok: approved.map(String).includes(mod) });
    if (mod === '1') {
        // Con checkPending:false y sin contar esta solicitud: refleja lo que pasaría al aprobar
        const err = window.validateImportData({
            mod, company: imp.company, substance: imp.type, orderDate: imp.orderDate, arrivalDate: imp.arrivalDate,
            qty: parseFloat(imp.qty), excludeId: imp.id, checkPending: false
        });
        checks.push({ label: err ? `Cuota disponible: ${err}` : 'Cuota disponible suficiente', ok: !err });
    }
    if (mod === '3') {
        const err = window.checkUsedEquipmentRule({ condition: imp.condition, gasSubstanceId: imp.gasSubstanceId });
        checks.push({ label: err || 'Regla de equipos usados (sin gas sujeto a cuota)', ok: !err });
    }
    return checks;
};

// Cuota antes y después de aprobar (solo apartado 1); null en los demás.
window.quotaImpact = function(imp) {
    if (String(imp.module) !== '1') return null;
    const bal = window.getQuotaBalance(imp.company, imp.type, imp.fiscalYear, imp.id);
    const qty = parseFloat(imp.qty) || 0;
    return {
        before: { usedTM: bal.usedTM, remTM: bal.remTM },
        after: { usedTM: roundTM(bal.usedTM + qty), remTM: roundTM(bal.remTM - qty) }
    };
};

// En el sistema conectado el servidor no informa el acceso anterior: sin `since` solo cuentan las resoluciones
// de los últimos días, para no repetir en cada entrada los avisos de todo el historial.
const AVISOS_VENTANA_API_MS = 7 * 24 * 3600000;

// Avisos para la empresa al entrar: resoluciones posteriores a `since` (ISO), de la más reciente a la más antigua,
// con un tope de 3 y un resumen del resto. [{ msg, icon }]
window.loginNotices = function(user, since) {
    if (!user) return [];
    if (user.role === 'jefe') {
        const { porRevisar, revisadas } = window.pendingBySteps(user);
        const avisos = [];
        if (revisadas > 0) avisos.push({ msg: revisadas === 1 ? 'Tienes 1 solicitud lista para decidir' : `Tienes ${revisadas} solicitudes listas para decidir`, icon: 'info' });
        if (porRevisar > 0) avisos.push({ msg: porRevisar === 1 ? 'Hay 1 solicitud en revisión del encargado' : `Hay ${porRevisar} solicitudes en revisión de los encargados`, icon: 'info' });
        return avisos;
    }
    if (window.can(user, 'review')) {
        const n = window.pendingRequestsCount(user);
        return n > 0 ? [{ msg: n === 1 ? 'Tienes 1 solicitud por revisar' : `Tienes ${n} solicitudes por revisar`, icon: 'info' }] : [];
    }
    if (user.role !== 'empresa') return [];
    const found = companyResolutionNotices(user, since);
    const notices = found.slice(0, 3).map(({ msg, icon }) => ({ msg, icon }));
    if (found.length > 3) notices.push({ msg: `y ${found.length - 3} más`, icon: 'info' });
    return notices;
};

// Resoluciones de la empresa posteriores a `since` (o a la ventana del sistema conectado), más recientes primero.
function companyResolutionNotices(user, since) {
    const state = window.appState;
    let sinceMs = since ? Date.parse(since) : 0;
    if (!since && window.esModoApi && window.esModoApi()) sinceMs = Date.now() - AVISOS_VENTANA_API_MS;
    const found = [];
    const add = (what, folio, r) => {
        if (!r || r.migrated || !r.resolution || r.resolution.migrated || !(Date.parse(r.resolution.at) > (sinceMs || 0))) return;
        const ok = r.resolution.decision === 'aprobada';
        found.push({ at: Date.parse(r.resolution.at), msg: `${what} ${ok ? 'aprobada' : 'rechazada'} · ${folio || ''}`.trim(), icon: ok ? 'success' : 'error' });
    };
    (state.registrationRequests || []).filter(r => r.companyId === user.companyId).forEach(r => add('Solicitud de registro', r.folio, r));
    (state.imports || []).filter(i => i.companyId === user.companyId).forEach(i => add('Solicitud de importación', i.requestFolio, i));
    found.sort((a, b) => b.at - a.at);
    return found;
}

// Muestra los avisos al entrar. Los toasts de SweetAlert se reemplazan entre sí, así que se escalonan.
window.notifyOnLogin = function(user) {
    const since = user && window.previousLoginAt ? window.previousLoginAt[user.id] : null;
    const notices = window.loginNotices(user, since);
    // En el sistema conectado se recuerda (solo en memoria de esta pestaña) la resolución más reciente ya
    // avisada, para que al volver a entrar sin recargar solo aparezcan las nuevas.
    if (user && user.role === 'empresa' && window.esModoApi && window.esModoApi()) {
        const masReciente = companyResolutionNotices(user, since)[0];
        if (masReciente) {
            window.previousLoginAt = window.previousLoginAt || {};
            window.previousLoginAt[user.id] = new Date(masReciente.at).toISOString();
        }
    }
    notices.forEach((n, i) => {
        if (i === 0 || typeof window.setTimeout !== 'function') window.showToast(n.msg, n.icon);
        else window.setTimeout(() => window.showToast(n.msg, n.icon), i * 3300);
    });
    return notices;
};

// ------------------------------------------------------------------ vista

function reqBadge(status) {
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${REQ_STATUS_CLASS[status] || 'bg-gray-100 text-gray-700'}">${escapeHtml(REQ_STATUS_LABEL[status] || status)}</span>`;
}

function reviewBadge(x) {
    const s = reviewState(x);
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${REVIEW_CLASS[s] || 'bg-gray-100 text-gray-700'}">${escapeHtml(REVIEW_LABEL[s] || s)}</span>`;
}

function reqDate(iso) {
    if (!iso) return '—';
    return typeof window.formatDateTimeMX === 'function' ? window.formatDateTimeMX(iso) : String(iso);
}

function inboxFilter() {
    if (!window.appState.inboxFilter) window.appState.inboxFilter = { module: '', status: 'pendiente' };
    return window.appState.inboxFilter;
}

window.setInboxFilter = function(key, value) {
    inboxFilter()[key] = value;
    window.renderAll();
};

function renderInboxSection(title, items, kind, user) {
    const canDecide = window.can(user, 'decide');
    const rows = items.map(it => {
        const porAtender = (canDecide && it.status === 'pendiente') || canReview(user, it);
        const remaining = it.kind === 'registro' && it.status === 'pendiente'
            ? `<span class="${it.remainingMs < 86400000 ? 'text-red-600' : 'text-gray-700'} font-semibold">${escapeHtml(window.formatRemaining(it.remainingMs))}</span>` : '<span class="text-gray-300">—</span>';
        return `<tr class="hover:bg-gray-50">
            <td class="p-3 font-mono text-xs text-gray-600 whitespace-nowrap">${escapeHtml(it.folio)}</td>
            <td class="p-3 font-semibold text-gray-800">${escapeHtml(it.companyName)}</td>
            <td class="p-3 text-xs">${escapeHtml(window.moduleName(it.module))}</td>
            <td class="p-3 text-xs text-gray-500 whitespace-nowrap">${escapeHtml(reqDate(it.createdAt))}</td>
            ${kind === 'registro' ? `<td class="p-3 text-xs">${remaining}</td>` : ''}
            <td class="p-3 whitespace-nowrap">${reviewBadge(it)}</td>
            <td class="p-3">${reqBadge(it.status)}</td>
            <td class="p-3 text-right"><button data-accion="openRequestDetail" data-tipo="${escapeHtml(it.kind)}" data-id="${escapeHtml(it.id)}" class="px-3 py-1 rounded-lg text-xs font-bold ${porAtender ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50'}">${porAtender ? 'Revisar' : 'Ver detalle'}</button></td>
        </tr>`;
    }).join('');
    const cols = kind === 'registro' ? 8 : 7;
    return `
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-6">
            <div class="px-5 py-3 border-b border-gray-100 bg-gray-50 flex justify-between items-center">
                <h3 class="text-sm font-bold text-gray-800">${escapeHtml(title)}</h3>
                <span class="text-xs font-semibold text-gray-500">${items.length} solicitud(es)</span>
            </div>
            <div class="overflow-x-auto"><table class="w-full text-left border-collapse">
                <thead><tr class="bg-gray-50 border-b text-xs uppercase text-gray-500">
                    <th class="p-3">Folio</th><th class="p-3">Empresa</th><th class="p-3">Apartado</th><th class="p-3">Solicitada</th>
                    ${kind === 'registro' ? '<th class="p-3">Vence en</th>' : ''}<th class="p-3">Encargado</th><th class="p-3">Estado</th><th class="p-3"></th>
                </tr></thead>
                <tbody class="divide-y text-sm">${rows || `<tr><td colspan="${cols}" class="p-8 text-center text-gray-400">Sin solicitudes con estos filtros.</td></tr>`}</tbody>
            </table></div>
        </div>`;
}

window.renderRequests = function() {
    const user = window.currentUser();
    const f = inboxFilter();
    const modules = inboxScope(user) === null ? ['1', '2', '3'] : (inboxScope(user) ? [inboxScope(user)] : []);
    if (f.module && !modules.includes(f.module)) f.module = '';
    const canDecide = window.can(user, 'decide');
    const subtitulo = canDecide ? 'Revisa y resuelve las solicitudes de registro e importación. Primero las revisa el encargado de cada apartado; puedes decidir sin esperarlo.'
        : 'Revisa las solicitudes de tu apartado. Con tu revisión pasan al Jefe, que aprueba o rechaza.';
    const filt = { module: f.module, status: f.status };
    const regs = window.listInboxItems(user, { ...filt, kind: 'registro' });
    const imps = window.listInboxItems(user, { ...filt, kind: 'importacion' });
    const statuses = ['pendiente', 'aprobada', 'rechazada', 'vencida', 'cancelada', 'anulada'];
    return `
        <div class="mb-5 flex flex-wrap justify-between items-end gap-3">
            <div>
                <h2 class="text-2xl font-bold text-gray-800">Solicitudes</h2>
                <p class="text-sm text-gray-500">${escapeHtml(subtitulo)}</p>
            </div>
            <div class="flex flex-wrap gap-2 text-xs">
                <label class="font-semibold text-gray-600">Apartado
                    <select data-al-cambiar="setInboxFilter" data-campo="module" class="ml-1 p-1.5 border border-gray-300 rounded-lg bg-white">
                        <option value="">Todos</option>
                        ${modules.map(m => `<option value="${m}" ${f.module === m ? 'selected' : ''}>${escapeHtml(window.moduleName(m))}</option>`).join('')}
                    </select></label>
                <label class="font-semibold text-gray-600">Estado
                    <select data-al-cambiar="setInboxFilter" data-campo="status" class="ml-1 p-1.5 border border-gray-300 rounded-lg bg-white">
                        <option value="todas" ${f.status === 'todas' ? 'selected' : ''}>Todos</option>
                        ${statuses.map(s => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${escapeHtml(REQ_STATUS_LABEL[s])}</option>`).join('')}
                    </select></label>
            </div>
        </div>
        ${renderInboxSection('Registro de empresas', regs, 'registro', user)}
        ${renderInboxSection('Importaciones', imps, 'importacion', user)}`;
};

// ------------------------------------------------------------------ detalle y decisión

function detailRow(label, value) {
    return `<div><div class="text-[11px] uppercase font-bold text-gray-400">${escapeHtml(label)}</div><div class="text-sm text-gray-800 break-words">${escapeHtml(value === undefined || value === null || value === '' ? '—' : value)}</div></div>`;
}

function resolutionBlock(res) {
    if (!res) return '';
    // Datos migrados antes de esta corrección: sin decision ni firma, eran aprobadas
    const ok = res.decision ? res.decision === 'aprobada' : !res.signature;
    return `<div class="rounded-lg border ${ok ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'} p-3 text-sm">
        <div class="font-bold ${ok ? 'text-emerald-800' : 'text-red-800'} mb-1">Resolución: ${ok ? 'Aprobada' : 'Rechazada'}</div>
        <div class="text-xs text-gray-700">Motivo: ${escapeHtml(res.reason)}</div>
        <div class="text-xs text-gray-700">Por ${escapeHtml(res.by)} · ${escapeHtml(reqDate(res.at))}</div>
        ${res.migrated || !(res.signature || res.short)
            ? '<div class="text-xs text-gray-700">Registro migrado de la versión anterior (sin firma)</div>'
            : `<div class="text-xs font-mono text-gray-700">Firma ${escapeHtml(res.short)}</div>`}</div>`;
}

// Anulación de una importación aprobada: quién, cuándo y por qué.
function anulacionBlock(a) {
    if (!a) return '';
    return `<div class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm">
        <div class="font-bold text-red-800 mb-1">Anulada</div>
        <div class="text-xs text-gray-700">Motivo: ${escapeHtml(a.reason)}</div>
        <div class="text-xs text-gray-700">Por ${escapeHtml(a.by)} · ${escapeHtml(reqDate(a.at))}</div>
        ${a.short ? `<div class="text-xs font-mono text-gray-700">Firma ${escapeHtml(a.short)}</div>` : ''}</div>`;
}

// Revisión del encargado en el detalle. Sin ella, al jefe se le avisa que puede decidir de todos modos.
function reviewBlock(x) {
    const r = x.review;
    if (!r) {
        if (x.status !== 'pendiente' || !window.can(window.currentUser(), 'decide')) return '';
        return '<div class="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><b>En revisión del encargado.</b> Puedes decidir sin esperar; quedará anotado en la bitácora.</div>';
    }
    const ok = r.opinion === 'recomendada';
    return `<div class="rounded-lg border ${ok ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'} p-3 text-sm">
        <div class="font-bold ${ok ? 'text-emerald-800' : 'text-red-800'} mb-1">Encargado del apartado: ${ok ? 'Aprobada' : 'No recomendada'}</div>
        ${r.reason ? `<div class="text-xs text-gray-700 break-words">Motivo: ${escapeHtml(r.reason)}</div>` : ''}
        <div class="text-xs text-gray-700">Por ${escapeHtml(r.by)} · ${escapeHtml(reqDate(r.at))}</div></div>`;
}

function findRequest(kind, id) {
    const s = window.appState;
    return kind === 'registro' ? (s.registrationRequests || []).find(r => r.id === id) : (s.imports || []).find(i => i.id === id);
}

const DATOS_REGISTRO = [['nombre', 'Empresa'], ['rtn', 'RTN'], ['correo', 'Correo'], ['representante', 'Representante legal'], ['telefono', 'Teléfono'], ['direccion', 'Dirección']];

// Registro de una empresa que ya existe sin registro vigente: aprobarlo reemplaza sus datos y su acceso.
// La API manda los datos nuevos solo al jefe; el encargado recibe nada más el aviso.
function registroRepetidoHtml(r) {
    if (!r.reutiliza || r.status !== 'pendiente') return '';
    const aviso = t => `<div role="alert" class="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"><b>Esta empresa ya existe en el sistema.</b> ${t}</div>`;
    if (!r.anterior || !r.propuesta) return aviso('Pidió registrarse de nuevo y pudo cambiar sus datos; solo el Jefe ve los datos nuevos.');
    const valor = v => escapeHtml(v || '—');
    return `${aviso('Al aprobar se reemplazan sus datos por los nuevos y su contraseña por la que eligió quien hizo esta solicitud. Confirma con la empresa que la solicitud es suya.')}
        <div><table class="w-full table-fixed text-xs border border-gray-200 rounded">
            <thead><tr class="bg-gray-50 text-gray-500"><th class="p-2 text-left">Dato</th><th class="p-2 text-left">Actual</th><th class="p-2 text-left">Nuevo</th></tr></thead>
            <tbody>${DATOS_REGISTRO.map(([k, etiqueta]) => {
                const cambia = (r.anterior[k] || '') !== (r.propuesta[k] || '');
                return `<tr${cambia ? ` data-cambia="${k}" class="bg-amber-50"` : ''}><td class="p-2 font-semibold">${etiqueta}</td><td class="p-2 break-words">${valor(r.anterior[k])}</td><td class="p-2 break-words${cambia ? ' font-bold' : ''}">${valor(r.propuesta[k])}</td></tr>`;
            }).join('')}</tbody></table></div>`;
}

function registroDetailHtml(r) {
    const c = window.appState.companies.find(x => x.id === r.companyId) || {};
    const remaining = r.status === 'pendiente' ? window.formatRemaining(Date.parse(r.expiresAt) - Date.now()) : '';
    return `
        ${registroRepetidoHtml(r)}${reviewBlock(r)}
        <div class="grid grid-cols-2 gap-3">
            ${detailRow('Folio', r.folio)}${detailRow('Estado', REQ_STATUS_LABEL[r.status] || r.status)}
            ${detailRow('Apartado', window.moduleName(r.module))}${detailRow('Solicitada', reqDate(r.createdAt))}
            ${detailRow('Vence', reqDate(r.expiresAt) + (remaining ? ` (${remaining})` : ''))}
            ${detailRow('Empresa', c.name)}${detailRow('RTN', c.rtn)}${detailRow('Representante legal', c.legalRep)}
            ${detailRow('Correo', c.email)}${detailRow('Teléfono', c.phone)}${detailRow('Dirección', c.address)}
        </div>${resolutionBlock(r.resolution)}`;
}

function importacionDetailHtml(imp) {
    // Ya resuelta, "Después de aprobar" y las reglas de hoy no dicen nada de la decisión que se tomó.
    const pendiente = imp.status === 'pendiente';
    const checks = pendiente ? window.importRuleChecks(imp) : [];
    const impact = pendiente ? window.quotaImpact(imp) : null;
    const mod3 = String(imp.module) === '3';
    const impactHtml = impact ? `
        <div><div class="text-xs font-bold text-gray-700 mb-1">Impacto en la cuota (TM)</div>
        <table class="w-full text-xs border border-gray-200 rounded"><thead><tr class="bg-gray-50 text-gray-500"><th class="p-2 text-left"></th><th class="p-2 text-right">Importado</th><th class="p-2 text-right">Restante</th></tr></thead><tbody>
            <tr><td class="p-2 font-semibold">Antes</td><td class="p-2 text-right">${escapeHtml(fmtTM(impact.before.usedTM))}</td><td class="p-2 text-right">${escapeHtml(fmtTM(impact.before.remTM))}</td></tr>
            <tr><td class="p-2 font-semibold">Después de aprobar</td><td class="p-2 text-right">${escapeHtml(fmtTM(impact.after.usedTM))}</td><td class="p-2 text-right ${impact.after.remTM < 0 ? 'text-red-600 font-bold' : ''}">${escapeHtml(fmtTM(impact.after.remTM))}</td></tr>
        </tbody></table></div>` : '';
    const rules = checks.map(c => `<li class="flex items-start gap-2 text-xs ${c.ok ? 'text-emerald-700' : 'text-red-700'}"><span class="font-bold">${c.ok ? '✓' : '✗'}</span><span>${escapeHtml(c.label)}</span></li>`).join('');
    return `
        ${reviewBlock(imp)}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            ${detailRow('Folio', imp.requestFolio)}${detailRow('Estado', REQ_STATUS_LABEL[imp.status] || imp.status)}
            ${detailRow('Empresa', imp.company)}${detailRow('Apartado', window.moduleName(imp.module))}
            ${detailRow(mod3 ? 'Equipo' : 'Sustancia', imp.type)}${detailRow('Posición arancelaria', imp.tariff)}${detailRow(mod3 ? 'Unidades' : 'Cantidad (TM)', mod3 ? fmtNum(imp.qty, 0) : fmtTM(imp.qty))}
            ${detailRow('Fecha de orden', imp.orderDate)}${detailRow('Llegada prevista', imp.arrivalDate)}
            ${detailRow('Año fiscal', imp.fiscalYear)}${detailRow('Solicitada', reqDate(imp.requestedAt))}
            ${mod3 ? detailRow('Descripción', imp.productDescription) + detailRow('Estado del equipo', imp.condition) + detailRow('Tipo', imp.itemKind === 'parte' ? 'Parte o repuesto' : 'Equipo completo') + detailRow('Marca', imp.brand) + detailRow('Origen', imp.origin) + detailRow('Gas', window.gasDelEquipo(imp)) + detailRow('Carga de gas por unidad (kg)', imp.gasChargeKg) + detailRow('Clasificación', window.regulatedLabel(imp)) : ''}
        </div>
        ${window.renderAvisoDocumentos(imp)}
        ${window.renderFormularioDetalle(imp)}
        ${window.renderDocumentos(imp)}
        ${impactHtml}
        ${pendiente ? `<div><div class="text-xs font-bold text-gray-700 mb-1">Reglas</div><ul class="space-y-1">${rules}</ul></div>` : ''}
        ${resolutionBlock(imp.resolution)}
        ${anulacionBlock(imp.anulacion)}`;
}

window.openRequestDetail = function(kind, id) {
    const modal = document.getElementById('request-detail-modal');
    const item = findRequest(kind, id);
    if (!modal || !item) return;
    const user = window.currentUser();
    const titleEl = document.getElementById('request-detail-title');
    const bodyEl = document.getElementById('request-detail-body');
    const actions = document.getElementById('request-detail-actions');
    if (titleEl) titleEl.textContent = kind === 'registro' ? 'Solicitud de registro' : 'Solicitud de importación';
    if (bodyEl) bodyEl.innerHTML = kind === 'registro' ? registroDetailHtml(item) : importacionDetailHtml(item);
    const canDecide = item.status === 'pendiente' && window.can(user, 'decide', item.module);
    if (actions) {
        actions.innerHTML = canDecide ? `
            <button type="button" id="request-detail-reject" data-accion="decideRequest" data-tipo="${escapeHtml(kind)}" data-id="${escapeHtml(id)}" data-decision="rechazada" class="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700 shadow-sm disabled:opacity-50">Rechazar</button>
            <button type="button" id="request-detail-approve" data-accion="decideRequest" data-tipo="${escapeHtml(kind)}" data-id="${escapeHtml(id)}" data-decision="aprobada" class="px-4 py-2 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 shadow-sm disabled:opacity-50">Aprobar</button>` : '';
        if (canReview(user, item)) {
            actions.innerHTML = `
            <button type="button" id="request-detail-not-recommended" data-accion="sendReview" data-tipo="${escapeHtml(kind)}" data-id="${escapeHtml(id)}" data-opinion="no_recomendada" class="px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-lg text-xs font-bold hover:bg-gray-50 disabled:opacity-50">No recomendar</button>
            <button type="button" id="request-detail-recommend" data-accion="sendReview" data-tipo="${escapeHtml(kind)}" data-id="${escapeHtml(id)}" data-opinion="recomendada" class="px-4 py-2 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 shadow-sm disabled:opacity-50">Aprobar y enviar al Jefe</button>`;
        }
    }
    modal.classList.remove('hidden');
};

window.closeRequestDetail = function() {
    const modal = document.getElementById('request-detail-modal');
    if (modal) modal.classList.add('hidden');
};

let deciding = false;

function setDecisionButtons(busy, decision) {
    const a = document.getElementById('request-detail-approve');
    const r = document.getElementById('request-detail-reject');
    [a, r].forEach(b => { if (b) b.disabled = busy; });
    if (busy) {
        const b = decision === 'aprobada' ? a : r;
        if (b) b.textContent = 'Firmando…';
    } else {
        if (a) a.textContent = 'Aprobar';
        if (r) r.textContent = 'Rechazar';
    }
}

window.decideRequest = async function(kind, id, decision) {
    if (deciding) return;
    const item = findRequest(kind, id);
    if (!item) return;
    deciding = true;
    try {
        const approve = decision === 'aprobada';
        const art = kind === 'registro' ? 'Art. 8' : 'Art. 26';
        const reason = await window.askReason(
            `${approve ? 'Aprobar' : 'Rechazar'} ${kind === 'registro' ? 'registro' : 'importación'} ${(kind === 'registro' ? item.folio : item.requestFolio) || ''}`.trim(),
            { suggested: approve ? `Cumple requisitos del ${art} del Acuerdo 006-2012` : '', label: 'Motivo (obligatorio)', confirmText: approve ? 'Aprobar' : 'Rechazar' });
        if (reason === null || reason === undefined) return;
        setDecisionButtons(true, decision);
        const revisionVista = !!item.review;
        const res = kind === 'registro'
            ? await window.resolveRegistration(id, decision, reason, revisionVista)
            : await window.resolveImportRequest(id, decision, reason, revisionVista);
        if (!res.ok) {
            setDecisionButtons(false);
            const msg = res.error === 'sin_crypto' ? 'Este navegador no permite firmar en esta dirección. Abre el sistema desde localhost o HTTPS.' : res.error;
            await window.customAlert('No se pudo resolver', msg, 'error');
            // Lo que cambió mientras tanto (revisión, cuota, otra decisión) se dibuja en la lista y en el detalle.
            window.renderAll();
            const ahora = findRequest(kind, id);
            if (ahora && ahora.status === 'pendiente') window.openRequestDetail(kind, id);
            else window.closeRequestDetail();
            return;
        }
        const rec = kind === 'registro' ? res.request : res.imp;
        const corto = res.codigoCorto || (rec && rec.resolution && rec.resolution.short) || '';
        window.closeRequestDetail();
        window.showToast(`Solicitud ${approve ? 'aprobada' : 'rechazada'} · ${corto}`, approve ? 'success' : 'error');
        window.renderAll();
    } finally {
        deciding = false;
    }
};

// El encargado manda su revisión al jefe: su aprobación (solo se confirma) o "no recomendada" (con motivo).
window.sendReview = async function(kind, id, opinion) {
    if (deciding) return;
    const item = findRequest(kind, id);
    if (!item) return;
    deciding = true;
    const botones = ['request-detail-recommend', 'request-detail-not-recommended'].map(x => document.getElementById(x)).filter(Boolean);
    try {
        const folio = (kind === 'registro' ? item.folio : item.requestFolio) || '';
        const ok = opinion === 'recomendada';
        let reason = '';
        if (ok) {
            if (!await window.customConfirm(`Aprobar ${folio}`.trim(), 'Se envía al Jefe con tu aprobación. El Jefe toma la decisión final y tu revisión no se puede cambiar.', null, { confirmText: 'Aprobar y enviar', icon: 'question' })) return;
        } else {
            reason = await window.askReason(`No recomendar ${folio}`.trim(), { label: 'Motivo (lo verán el Jefe y el personal, no la empresa)', confirmText: 'Enviar al Jefe' });
            if (reason === null || reason === undefined) return;
        }
        botones.forEach(b => { b.disabled = true; });
        const res = await window.reviewRequest(kind, id, opinion, reason);
        if (!res.ok) {
            await window.customAlert('No se pudo enviar la revisión', res.error, 'error');
            // Si alguien se adelantó (otra revisión, el jefe o la propia empresa), los botones ya no aplican.
            const ahora = findRequest(kind, id);
            if (!ahora || !canReview(window.currentUser(), ahora)) window.closeRequestDetail();
            window.renderAll();
            return;
        }
        window.closeRequestDetail();
        window.showToast('Revisión enviada al Jefe');
        window.renderAll();
    } finally {
        botones.forEach(b => { b.disabled = false; });
        deciding = false;
    }
};

// Acciones de las plantillas de este archivo.
window.registrarAccion('sendReview', el => window.sendReview(el.dataset.tipo, el.dataset.id, el.dataset.opinion));
window.registrarAccion('openRequestDetail', el => window.openRequestDetail(el.dataset.tipo, el.dataset.id));
window.registrarAccion('setInboxFilter', el => window.setInboxFilter(el.dataset.campo, el.value));
window.registrarAccion('decideRequest', el => window.decideRequest(el.dataset.tipo, el.dataset.id, el.dataset.decision));
window.registrarAccion('closeRequestDetail', () => window.closeRequestDetail());
