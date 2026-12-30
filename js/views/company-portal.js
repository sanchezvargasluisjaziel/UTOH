/* Vista: Mi Portal (solo empresa). Apartados con estado, cuotas y solicitudes propias. */

// Estado del apartado para la empresa según sus solicitudes de registro.
// Devuelve { state: 'aprobado'|'pendiente'|'rechazado'|'vencido'|'cancelado'|'sin_solicitud', req }
window.portalModuleState = function(companyId, mod) {
    const reqs = (window.appState.registrationRequests || [])
        .filter(r => r.companyId === companyId && String(r.module) === String(mod))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const approved = reqs.find(r => r.status === 'aprobada');
    if (approved) return { state: 'aprobado', req: approved };
    if (!reqs.length) return { state: 'sin_solicitud', req: null };
    const map = { pendiente: 'pendiente', rechazada: 'rechazado', vencida: 'vencido', cancelada: 'cancelado' };
    return { state: map[reqs[0].status] || 'sin_solicitud', req: reqs[0] };
};

const PORTAL_STATE_BADGE = {
    aprobado: ['Aprobado', 'bg-emerald-100 text-emerald-800'],
    pendiente: ['Pendiente', 'bg-amber-100 text-amber-800'],
    rechazado: ['Rechazado', 'bg-red-100 text-red-800'],
    vencido: ['Vencido', 'bg-gray-200 text-gray-700'],
    cancelado: ['Cancelado', 'bg-gray-200 text-gray-700'],
    sin_solicitud: ['No solicitado', 'bg-gray-100 text-gray-600']
};

// Una operación de registro a la vez: evita doble envío mientras la petición está en vuelo.
let portalRegistroEnVuelo = false;

window.portalRequestModule = async function(companyId, mod) {
    if (portalRegistroEnVuelo) return;
    portalRegistroEnVuelo = true;
    document.querySelectorAll('[data-accion="portalRequestModule"]').forEach(b => { b.disabled = true; });
    try {
        const res = await window.requestAdditionalModule(companyId, mod);
        if (res.ok) showToast('Solicitud enviada. La Jefatura la revisará en un plazo de 5 días.');
        else customAlert('No se pudo solicitar', res.error, 'error');
    } finally {
        portalRegistroEnVuelo = false;
        window.renderAll();
    }
};

window.portalCancelRegistration = function(requestId) {
    customConfirm('Cancelar solicitud', '¿Desea cancelar esta solicitud de apartado?', async () => {
        if (portalRegistroEnVuelo) return;
        portalRegistroEnVuelo = true;
        try {
            const res = await window.cancelRegistrationRequest(requestId);
            if (res.ok) showToast('Solicitud cancelada.', 'info');
            else customAlert('No se pudo cancelar', res.error, 'error');
        } finally {
            portalRegistroEnVuelo = false;
            window.renderAll();
        }
    }, { danger: true, confirmText: 'Cancelar solicitud' });
};

let portalCancelacionEnVuelo = false;
window.portalCancelImport = function(impId) {
    customConfirm('Cancelar solicitud de importación', '¿Desea cancelar esta solicitud pendiente?', async () => {
        if (portalCancelacionEnVuelo) return;
        portalCancelacionEnVuelo = true;
        try {
            const res = await window.cancelImportRequest(impId);
            if (res.ok) showToast('Solicitud cancelada.', 'info');
            else customAlert('No se pudo cancelar', res.error, 'error');
        } finally {
            portalCancelacionEnVuelo = false;
            window.renderAll();
        }
    }, { danger: true, confirmText: 'Cancelar solicitud' });
};

function portalModuleCard(company, mod) {
    const { state, req } = window.portalModuleState(company.id, mod);
    const [label, cls] = PORTAL_STATE_BADGE[state];
    const blocked = company.status === 'baja';
    let body = '';
    if (state === 'aprobado') {
        body = `<button data-accion="openModuleImportModal" data-id="${escapeHtml(mod)}" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold">Solicitar importación</button>`;
    } else if (state === 'pendiente') {
        const left = typeof window.formatRemaining === 'function' ? window.formatRemaining(Date.parse(req.expiresAt) - Date.now()) : '';
        body = `<div class="text-xs text-gray-600 mb-2">Vence en <span class="font-semibold">${escapeHtml(left)}</span> · ${escapeHtml(req.folio)}</div>
            <button data-accion="portalCancelRegistration" data-id="${escapeHtml(req.id)}" class="px-3 py-1.5 bg-red-50 text-red-600 hover:bg-red-100 rounded-lg text-xs font-bold">Cancelar solicitud</button>`;
    } else if (!blocked) {
        body = `<button data-accion="portalRequestModule" data-id="${escapeHtml(company.id)}" data-modulo="${escapeHtml(mod)}" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold">Solicitar este apartado</button>`;
    }
    return `
        <div class="p-4 rounded-xl border border-gray-200 bg-white shadow-sm">
            <div class="flex items-start justify-between gap-2 mb-3">
                <div class="font-bold text-gray-800 text-sm">Apartado ${escapeHtml(mod)}<span class="block text-xs font-semibold text-gray-500">${escapeHtml(moduleName(mod))}</span></div>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${cls}">${escapeHtml(label)}</span>
            </div>
            ${body}
        </div>`;
}

function portalQuotasHtml(company, fy) {
    const quotas = window.appState.quotas.filter(q => q.company === company.name && Number(q.year) === fy && isActive(q));
    return `
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 p-5 mb-6">
            <h3 class="font-bold text-gray-800 text-sm mb-3">Mis cuotas autorizadas (AF ${escapeHtml(fy)})</h3>
            ${quotas.length === 0 ? '<p class="text-xs text-gray-400">No tiene cuotas asignadas para este año fiscal.</p>' : `
            <div class="overflow-x-auto"><table class="w-full text-left text-sm">
                <thead><tr class="text-xs uppercase text-gray-500 border-b">
                    <th class="py-2 pr-3">Sustancia</th><th class="py-2 px-3 text-right">Cuota (TM)</th><th class="py-2 px-3 text-right">Usado (TM)</th>
                    <th class="py-2 px-3 text-right">Comprometido (TM)</th><th class="py-2 pl-3 text-right">Disponible (TM)</th></tr></thead>
                <tbody class="divide-y">
                ${quotas.map(q => {
                    const b = getQuotaBalance(q.company, q.substance, fy);
                    return `<tr><td class="py-2 pr-3 font-bold text-indigo-700">${escapeHtml(q.substance)}</td>
                        <td class="py-2 px-3 text-right">${fmtTM(b.limitTM)}</td>
                        <td class="py-2 px-3 text-right">${fmtTM(b.usedTM)}</td>
                        <td class="py-2 px-3 text-right text-sky-700">${fmtTM(b.pendingTM)}</td>
                        <td class="py-2 pl-3 text-right font-extrabold ${b.availTM < 0 ? 'text-red-600' : 'text-emerald-700'}">${fmtTM(b.availTM)}</td></tr>`;
                }).join('')}
                </tbody></table></div>`}
        </div>`;
}

function portalRequestsHtml(company) {
    const imps = window.appState.imports
        .filter(i => i.companyId === company.id || (!i.companyId && i.company === company.name))
        .slice()
        .sort((a, b) => String(b.requestedAt || b.orderDate || '').localeCompare(String(a.requestedAt || a.orderDate || '')));
    return `
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div class="px-5 py-3.5 border-b border-gray-100 bg-gray-50 flex justify-between items-center">
                <h3 class="font-bold text-gray-800 text-sm">Mis solicitudes</h3>
                <span class="text-xs font-semibold text-gray-500">${imps.length} solicitud(es)</span>
            </div>
            <div class="overflow-x-auto"><table class="w-full text-left border-collapse">
                <thead><tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                    <th class="p-3.5">Folio</th><th class="p-3.5">Apartado</th><th class="p-3.5">Sustancia / Equipo</th>
                    <th class="p-3.5 text-right">Cantidad</th><th class="p-3.5">Estado</th><th class="p-3.5">Fecha</th><th class="p-3.5 text-right">Acciones</th></tr></thead>
                <tbody class="divide-y divide-gray-100 text-sm">
                ${imps.length === 0 ? '<tr><td colspan="7" class="p-6 text-center text-gray-400">Aún no tiene solicitudes de importación.</td></tr>' : imps.map(imp => {
                    const st = importStatus(imp);
                    const canReceipt = ['aprobada', 'anulada', 'rechazada'].includes(st);
                    return `<tr class="hover:bg-gray-50">
                        <td class="p-3.5 font-mono text-xs font-bold text-indigo-700">${escapeHtml(imp.requestFolio || imp.trackingNumber || '')}</td>
                        <td class="p-3.5 text-xs font-semibold">${escapeHtml(moduleName(imp.module))}</td>
                        <td class="p-3.5 font-semibold">${escapeHtml(imp.type)}</td>
                        <td class="p-3.5 text-right font-bold">${imp.module === '3' ? fmtNum(imp.qty, 0) : fmtTM(imp.qty)} <span class="text-xs font-normal text-gray-500">${imp.module === '3' ? 'Unid.' : 'TM'}</span></td>
                        <td class="p-3.5">${statusBadge(st, imp)}</td>
                        <td class="p-3.5 text-xs">${escapeHtml(imp.orderDate)}</td>
                        <td class="p-3.5 text-right whitespace-nowrap space-x-1">
                            ${canReceipt ? `<button data-accion="openReceiptById" data-id="${escapeHtml(imp.id)}" data-modo="company" class="px-3 py-1 bg-indigo-600 text-white rounded text-xs font-bold hover:bg-indigo-700">Ver comprobante</button>` : ''}
                            ${window.botonDocumentos(imp)}
                            ${st === 'pendiente' ? `<button data-accion="portalCancelImport" data-id="${escapeHtml(imp.id)}" class="px-3 py-1 bg-red-50 text-red-600 hover:bg-red-100 rounded text-xs font-bold">Cancelar</button>` : ''}
                        </td></tr>`;
                }).join('')}
                </tbody></table></div>
        </div>`;
}

function renderCompanyPortal() {
    const user = window.currentUser();
    const company = user && user.role === 'empresa' ? window.appState.companies.find(c => c.id === user.companyId) : null;
    if (!company) {
        return `<div class="bg-white p-8 rounded-xl border text-center text-gray-500">Este portal es solo para empresas con sesión iniciada.</div>`;
    }
    const fy = getActiveFiscalYear();
    return `
        <div class="mb-6 bg-slate-900 text-white p-5 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
                <span class="text-[11px] font-bold uppercase tracking-wider text-indigo-300">Mi Portal</span>
                <h2 class="text-xl font-bold mt-0.5">${escapeHtml(company.name)}</h2>
                <div class="flex flex-wrap items-center gap-2 mt-2 text-xs text-slate-300">
                    <span>RTN <span class="font-mono">${company.rtn ? escapeHtml(company.rtn) : '—'}</span></span>
                    ${companyStatusBadge(company)}
                </div>
            </div>
            <button data-accion="switchTab" data-tab="history" class="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-lg text-xs font-bold">Mi historial</button>
        </div>

        <h3 class="font-bold text-gray-800 text-sm mb-3">Mis apartados</h3>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            ${['1', '2', '3'].map(m => portalModuleCard(company, m)).join('')}
        </div>

        ${portalQuotasHtml(company, fy)}
        ${portalRequestsHtml(company)}
    `;
}

// Acciones de las plantillas de este archivo.
window.registrarAccion('openModuleImportModal', el => window.openModuleImportModal(el.dataset.id));
window.registrarAccion('portalCancelRegistration', el => window.portalCancelRegistration(el.dataset.id));
window.registrarAccion('portalCancelImport', el => window.portalCancelImport(el.dataset.id));
window.registrarAccion('portalRequestModule', el => window.portalRequestModule(el.dataset.id, el.dataset.modulo));
