/* Vista: Catálogo de Empresas */

// =========================================================================
// 6. CATÁLOGO DE EMPRESAS (EDICIÓN Y BAJA; EL ALTA ES POR REGISTRO EN EL LOGIN)
// =========================================================================
const COMPANY_STATUS_BADGES = {
    pendiente: ['Pendiente', 'bg-amber-100 text-amber-800'],
    activa: ['Activa', 'bg-emerald-100 text-emerald-800'],
    sin_registro: ['Sin registro', 'bg-gray-200 text-gray-700'],
    baja: ['Baja', 'bg-red-100 text-red-700']
};

function companyStatusBadge(c) {
    const known = COMPANY_STATUS_BADGES[c.status];
    const label = known ? known[0] : String(c.status || '');
    const cls = known ? known[1] : 'bg-gray-100 text-gray-600';
    const reason = c.status === 'baja' && c.baja && c.baja.reason ? ` title="${escapeHtml(c.baja.reason)}"` : '';
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${cls}"${reason}>${escapeHtml(label)}</span>`;
}

function companyRtnCell(c) {
    const bad = c.rtnInvalid || !c.rtn || !window.formatRTN(c.rtn);
    const warn = '<span class="block text-[10px] font-sans font-semibold text-amber-700">RTN por corregir</span>';
    return `<span class="font-mono text-xs text-gray-600 whitespace-nowrap">${c.rtn ? escapeHtml(c.rtn) : '—'}</span>${bad ? warn : ''}`;
}

window.openCompanyHistoryFallback = function(id) {
    if (typeof window.openCompanyHistory === 'function') window.openCompanyHistory(id);
    else customAlert('Historial', 'Disponible en la siguiente versión', 'info');
};

function renderCompanies() {
    const canEdit = window.can(window.currentUser(), 'editCompanies');
    const all = window.appState.companies;
    const companies = visibleByBaja(all, 'companies');
    const nBajas = all.filter(c => !isActive(c)).length;
    let html = `
        <div class="mb-6">
            <span class="text-xs font-bold uppercase tracking-wider text-indigo-600">Configuración de Padrón</span>
            <h2 class="text-2xl font-bold text-gray-800">Catálogo de Empresas Importadoras</h2>
            <p class="text-sm text-gray-500">Las empresas se registran solas desde el inicio de sesión y la Jefatura aprueba sus apartados. Aquí se editan sus datos y se dan de baja o se reactivan. Las cuotas y sustancias se asignan en Asignación de Cuota.</p>
        </div>

        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div class="px-5 py-3.5 border-b border-gray-100 flex flex-wrap gap-3 justify-between items-center bg-gray-50">
                <h3 class="font-bold text-gray-800 text-sm">Empresas Registradas (${companies.length})</h3>
                ${renderBajasToggle('companies')}
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse">
                    <thead>
                        <tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                            <th class="p-3.5 font-semibold">Empresa</th>
                            <th class="p-3.5 font-semibold">RTN</th>
                            <th class="p-3.5 font-semibold">Estado</th>
                            <th class="p-3.5 font-semibold">Apartados aprobados</th>
                            <th class="p-3.5 font-semibold text-right">Acciones</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100 text-sm">
    `;

    if (companies.length === 0) {
        html += `<tr><td colspan="5" class="p-8 text-center text-gray-400">No hay empresas registradas${nBajas && !showBajas('companies') ? ` (hay ${nBajas} dada(s) de baja: use "Mostrar bajas")` : ''}.</td></tr>`;
    } else {
        companies.forEach(c => {
            const mods = (window.approvedModules ? window.approvedModules(c.id) : []);
            const modsHtml = mods.length
                ? mods.map(m => `<span class="inline-block mr-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[11px] font-bold" title="${escapeHtml(moduleName(m))}">Apartado ${escapeHtml(m)}</span>`).join('')
                : '<span class="text-xs text-gray-400">Ninguno</span>';
            const toggleBtn = isActive(c)
                ? `<button data-accion="deactivateCompany" data-id="${escapeHtml(c.id)}" class="px-2.5 py-1 bg-red-50 text-red-600 hover:bg-red-100 rounded font-bold text-xs mr-1.5">Dar de baja</button>`
                : `<button data-accion="reactivateCompany" data-id="${escapeHtml(c.id)}" class="px-2.5 py-1 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded font-bold text-xs mr-1.5">Reactivar</button>`;
            html += `
                <tr class="${bajaRowClass(c)}">
                    <td class="p-3.5 font-bold text-gray-900">${escapeHtml(c.name)}</td>
                    <td class="p-3.5">${companyRtnCell(c)}</td>
                    <td class="p-3.5">${companyStatusBadge(c)}</td>
                    <td class="p-3.5">${modsHtml}</td>
                    <td class="p-3.5 text-right whitespace-nowrap">
                        ${canEdit ? `<button data-accion="openEditCompanyModal" data-id="${escapeHtml(c.id)}" class="px-2.5 py-1 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded font-bold text-xs mr-1.5">Editar</button>${toggleBtn}` : ''}
                        <button data-accion="openCompanyHistoryFallback" data-id="${escapeHtml(c.id)}" class="px-2.5 py-1 bg-gray-100 text-gray-700 hover:bg-gray-200 rounded font-bold text-xs">Historial</button>
                    </td>
                </tr>
            `;
        });
    }

    html += `</tbody></table></div></div>`;
    return html;
}

// Acciones de las plantillas de este archivo.
window.registrarAccion('deactivateCompany', el => window.deactivateCompany(el.dataset.id));
window.registrarAccion('reactivateCompany', el => window.reactivateCompany(el.dataset.id));
window.registrarAccion('openEditCompanyModal', el => window.openEditCompanyModal(el.dataset.id));
window.registrarAccion('openCompanyHistoryFallback', el => window.openCompanyHistoryFallback(el.dataset.id));
