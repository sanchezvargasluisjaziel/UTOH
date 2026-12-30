/* Vista: Asignación de Cuota (apartado, sustancia y, solo en "sujetas a cuota", la cuota anual) */

// Apartado elegido por última vez en el formulario (se conserva entre re-renderizados).
window.assignFormModule = window.assignFormModule || '1';

// Celdas de las tablas de cuotas (también las usa el apartado 1): TM y, debajo, TCO₂eq. Juntas para que
// "Disponible" y las acciones quepan en una laptop.
function celdaTmCo2(tm, co2, clase, claseCo2) {
    return `<td class="px-2.5 py-3.5 text-right whitespace-nowrap"><span class="${clase}">${fmtTM(tm)} TM</span><span class="block text-xs ${claseCo2 || 'text-gray-500'}">${fmtCO2Num(co2)} TCO₂eq</span></td>`;
}
function celdaTm(tm, clase) {
    return `<td class="px-2.5 py-3.5 text-right whitespace-nowrap ${clase}">${fmtTM(tm)} TM</td>`;
}

// =========================================================================
// 1. PESTAÑA INICIAL: ASIGNACIÓN DE CUOTA
// =========================================================================
function renderQuotas() {
    const currentFY = getActiveFiscalYear();
    const monitored = getMonitoredCompanyFilter();
    const companies = window.appState.companies.filter(isActive);
    const user = window.currentUser();
    const canQuota = ['1', '2', '3'].some(m => window.can(user, 'editQuotas', m));
    // Un admin solo ve su apartado: admin1 las cuotas; admin2/admin3 las asignaciones del suyo
    const adminMod = user ? window.ROLE_MODULE[user.role] : undefined;
    const formMods = adminMod ? [adminMod] : ['1', '2', '3'];
    if (!formMods.includes(window.assignFormModule)) window.assignFormModule = formMods[0];
    const formMod = window.assignFormModule;
    const showQuotaTable = !adminMod || adminMod === '1';
    const showAssignTable = !adminMod || adminMod !== '1';

    let quotasList = visibleByBaja(window.appState.quotas.filter(q => Number(q.year) === currentFY), 'quotas');
    if (monitored) quotasList = quotasList.filter(q => q.company === monitored);
    if (!showQuotaTable) quotasList = [];

    // Asignaciones permanentes de los apartados sin cuota y de equipos (solo registran que la empresa importa ahí)
    let assignRows = [];
    window.appState.companies.forEach(c => visibleByBaja(c.assignments || [], 'quotas').forEach(a => assignRows.push({ company: c.name, companyId: c.id, module: a.module, substance: a.substance, obj: a })));
    if (monitored) assignRows = assignRows.filter(r => r.company === monitored);
    if (adminMod) assignRows = assignRows.filter(r => String(r.module) === adminMod);
    assignRows.sort((a, b) => a.company.localeCompare(b.company) || a.module.localeCompare(b.module) || a.substance.localeCompare(b.substance));

    let html = `
        <div class="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
                <span class="text-xs font-bold uppercase tracking-wider text-indigo-600">Control Anual • Protocolo de Montreal</span>
                <h2 class="text-2xl font-bold text-gray-800">Asignación de Cuota (AF ${currentFY})</h2>
                <p class="text-sm text-gray-500 mt-0.5">Indique a qué apartado va cada empresa y con qué sustancia o equipo. Solo las sustancias sujetas a cuota llevan cuota anual (TM y TCO₂eq).</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${renderBajasToggle('quotas')}
                ${showQuotaTable ? `<button data-accion="switchTab" data-tab="mod1" class="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shadow-sm whitespace-nowrap">
                    Ver Balance de Cuotas →
                </button>` : ''}
            </div>
        </div>

        ${renderGwpNotice(quotasList.map(q => q.substance))}

        <!-- Formulario de asignación (una fila): solo quien puede editar cuotas -->
        ${canQuota ? `<div class="bg-white rounded-xl shadow-sm border border-gray-200 p-5 mb-6">
            <form data-al-enviar="handleQuotaSubmit" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                <div>
                    <label class="block text-xs font-semibold text-gray-700 mb-1">Empresa Importadora</label>
                    <select id="quota_company" required class="w-full p-2.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                        <option value="" disabled selected>Seleccione empresa...</option>
                        ${companies.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="block text-xs font-semibold text-gray-700 mb-1">Apartado</label>
                    <select id="quota_module" data-al-cambiar="onAssignModuleChange" class="w-full p-2.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                        ${formMods.map(m => `<option value="${m}" ${m === formMod ? 'selected' : ''}>${moduleName(m)}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="block text-xs font-semibold text-gray-700 mb-1" id="quota_substance_label">${formMod === '3' ? 'Equipo / Aparato' : 'Sustancia'}</label>
                    <select id="quota_substance" required class="w-full p-2.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                        ${assignSubstanceOptions(formMod)}
                    </select>
                </div>
                <div class="quota-only ${formMod === '1' ? '' : 'hidden'}">
                    <label class="block text-xs font-semibold text-gray-700 mb-1">Cuota Anual (TM)</label>
                    <input type="number" step="0.01" min="0" id="quota_limit" ${formMod === '1' ? 'required' : ''} class="w-full p-2.5 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Ej. 500.00">
                </div>
                <div class="quota-only ${formMod === '1' ? '' : 'hidden'}">
                    <label class="block text-xs font-semibold text-gray-700 mb-1">Cuota Anual (TCO₂eq, opcional)</label>
                    <input type="number" step="0.01" min="0" id="quota_limit_co2" class="w-full p-2.5 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-indigo-500" placeholder="Auto con el factor">
                </div>
                <div class="${formMod === '1' ? '' : 'lg:col-span-3'}" id="quota_submit_cell">
                    <button type="submit" id="quota_submit_btn" class="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg text-sm shadow-sm">
                        ${formMod === '1' ? '+ Guardar Cuota' : '+ Asignar a la Empresa'}
                    </button>
                </div>
            </form>
            <p id="quota_form_hint" class="text-[11px] text-gray-500 mt-2 ${formMod === '1' ? 'hidden' : ''}">Este apartado no lleva cuota: solo se registra que la empresa importa esta sustancia o equipo.</p>
        </div>` : ''}

    `;

    // Tabla de cuotas (sujetas a cuota, por año fiscal)
    let quotaHtml = `
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-6">
            <div class="px-5 py-3.5 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                <h3 class="font-bold text-gray-800 text-sm">Cuotas Activas — ${moduleName('1')} (AF ${currentFY})</h3>
                <span class="text-xs font-semibold text-gray-500">${quotasList.length} cuotas</span>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse">
                    <thead>
                        <tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                            <th class="px-2.5 py-3.5 font-semibold">Empresa</th>
                            <th class="px-2.5 py-3.5 font-semibold">Sustancia / Fracción</th>
                            <th class="px-2.5 py-3.5 font-semibold text-right">Cuota</th>
                            <th class="px-2.5 py-3.5 font-semibold text-right">Importado</th>
                            <th class="px-2.5 py-3.5 font-semibold text-right">Comprometido (pendiente)</th>
                            <th class="px-2.5 py-3.5 font-semibold text-right">Restante</th>
                            <th class="px-2.5 py-3.5 font-semibold text-right">Disponible</th>
                            <th class="px-2.5 py-3.5 font-semibold text-right">Acciones</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100 text-sm">
    `;

    if (quotasList.length === 0) {
        quotaHtml += `<tr><td colspan="8" class="p-8 text-center text-gray-400">Sin cuotas registradas en el AF ${currentFY}.</td></tr>`;
    } else {
        quotasList.forEach(q => {
            const subObj = window.appState.substances.find(s => s.name === q.substance && String(s.module) === '1');
            const tariff = subObj ? subObj.tariff : 'S/N';
            const bal = getQuotaBalance(q.company, q.substance, currentFY);
            const remClass = bal.remTM < 0 ? 'text-red-600 font-extrabold' : 'text-emerald-700 font-extrabold';
            const remCO2Class = bal.remCO2 !== null && bal.remCO2 < 0 ? 'text-red-600 font-extrabold' : 'text-emerald-700 font-extrabold';

            quotaHtml += `
                <tr class="${bajaRowClass(q)}">
                    <td class="px-2.5 py-3.5 font-bold text-gray-900">${escapeHtml(q.company)} ${isActive(q) ? '' : bajaBadge(q)}</td>
                    <td class="px-2.5 py-3.5 font-semibold text-indigo-700">${escapeHtml(q.substance)}<span class="block font-mono font-normal text-xs text-gray-600">${escapeHtml(tariff)}</span></td>
                    ${celdaTmCo2(bal.limitTM, bal.limitCO2, 'font-bold')}
                    ${celdaTmCo2(bal.usedTM, bal.usedCO2, 'text-gray-700')}
                    ${celdaTm(bal.pendingTM, 'text-sky-700 font-bold')}
                    ${celdaTmCo2(bal.remTM, bal.remCO2, remClass, remCO2Class)}
                    ${celdaTm(bal.availTM, bal.availTM < 0 ? 'text-red-600 font-bold' : 'text-emerald-700 font-bold')}
                    <td class="px-2.5 py-3.5 text-right whitespace-nowrap">
                        ${window.can(user, 'editQuotas', '1') ? (isActive(q)
                            ? `<button data-accion="openEditQuotaModal" data-id="${escapeHtml(q.id)}" class="px-2.5 py-1 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded font-bold text-xs mr-1.5">Editar</button>
                        <button data-accion="deactivateQuota" data-id="${escapeHtml(q.id)}" class="px-2.5 py-1 bg-red-50 text-red-600 hover:bg-red-100 rounded font-bold text-xs">Dar de baja</button>`
                            : `<button data-accion="reactivateQuota" data-id="${escapeHtml(q.id)}" class="px-2.5 py-1 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded font-bold text-xs">Reactivar</button>`) : ''}
                    </td>
                </tr>
            `;
        });
    }

    quotaHtml += `
                    </tbody>
                </table>
            </div>
        </div>
    `;
    if (showQuotaTable) html += quotaHtml;

    // Tabla de asignaciones sin cuota y de equipos (permanentes, sin límite)
    let assignHtml = `
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div class="px-5 py-3.5 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                <h3 class="font-bold text-gray-800 text-sm">Empresas en ${adminMod ? moduleName(adminMod) : `${moduleName('2')} y ${moduleName('3')}`}</h3>
                <span class="text-xs font-semibold text-gray-500">${assignRows.length} asignaciones</span>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse">
                    <thead>
                        <tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                            <th class="p-3.5 font-semibold">Empresa</th>
                            <th class="p-3.5 font-semibold">Apartado</th>
                            <th class="p-3.5 font-semibold">Sustancia / Equipo</th>
                            <th class="p-3.5 font-semibold">Fracción Arancelaria</th>
                            <th class="p-3.5 font-semibold text-right">Acciones</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100 text-sm">
    `;

    if (assignRows.length === 0) {
        assignHtml += `<tr><td colspan="5" class="p-8 text-center text-gray-400">Ninguna empresa asignada todavía a estos apartados.</td></tr>`;
    } else {
        assignRows.forEach(r => {
            const subObj = window.appState.substances.find(s => s.name === r.substance && String(s.module) === r.module);
            assignHtml += `
                <tr class="${bajaRowClass(r.obj)}">
                    <td class="p-3.5 font-bold text-gray-900">${escapeHtml(r.company)} ${isActive(r.obj) ? '' : bajaBadge(r.obj)}</td>
                    <td class="p-3.5 text-xs font-semibold ${r.module === '2' ? 'text-emerald-700' : 'text-purple-700'}">${moduleName(r.module)}</td>
                    <td class="p-3.5 font-semibold text-gray-800">${escapeHtml(r.substance)}</td>
                    <td class="p-3.5 font-mono text-xs text-gray-600">${escapeHtml(subObj ? subObj.tariff : 'S/N')}</td>
                    <td class="p-3.5 text-right whitespace-nowrap">
                        ${window.can(user, 'editQuotas', r.module) ? (isActive(r.obj)
                            ? `<button data-accion="deactivateAssignment" data-empresa="${escapeHtml(r.companyId)}" data-modulo="${escapeHtml(r.module)}" data-sustancia="${escapeHtml(r.substance)}" class="px-2.5 py-1 bg-red-50 text-red-600 hover:bg-red-100 rounded font-bold text-xs">Dar de baja</button>`
                            : `<button data-accion="reactivateAssignment" data-empresa="${escapeHtml(r.companyId)}" data-modulo="${escapeHtml(r.module)}" data-sustancia="${escapeHtml(r.substance)}" class="px-2.5 py-1 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded font-bold text-xs">Reactivar</button>`) : ''}
                    </td>
                </tr>
            `;
        });
    }

    assignHtml += `</tbody></table></div></div>`;
    if (showAssignTable) html += assignHtml;
    return html;
}

// Opciones del selector de sustancia según el apartado elegido.
function assignSubstanceOptions(mod) {
    const subs = window.appState.substances.filter(s => String(s.module) === String(mod) && isActive(s));
    const placeholder = mod === '3' ? 'Seleccione equipo...' : 'Seleccione sustancia...';
    return `<option value="" disabled selected>${placeholder}</option>` +
        subs.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${escapeHtml(s.tariff)})</option>`).join('');
}

// Cambia la lista de sustancias y muestra u oculta los campos de cuota sin perder la empresa elegida.
function onAssignModuleChange() {
    const mod = document.getElementById('quota_module').value;
    window.assignFormModule = mod;
    const isQuota = mod === '1';
    document.getElementById('quota_substance').innerHTML = assignSubstanceOptions(mod);
    document.getElementById('quota_substance_label').innerText = mod === '3' ? 'Equipo / Aparato' : 'Sustancia';
    document.querySelectorAll('.quota-only').forEach(el => el.classList.toggle('hidden', !isQuota));
    document.getElementById('quota_limit').required = isQuota;
    document.getElementById('quota_submit_cell').className = isQuota ? '' : 'lg:col-span-3';
    document.getElementById('quota_submit_btn').innerText = isQuota ? '+ Guardar Cuota' : '+ Asignar a la Empresa';
    document.getElementById('quota_form_hint').classList.toggle('hidden', isQuota);
}

let cuotaEnVuelo = false;
async function handleQuotaSubmit(e) {
    e.preventDefault();
    if (cuotaEnVuelo) return;
    cuotaEnVuelo = true;
    try {
        await guardarAsignacion();
    } finally {
        cuotaEnVuelo = false;
    }
}

async function guardarAsignacion() {
    const company = document.getElementById('quota_company').value;
    const mod = document.getElementById('quota_module').value;
    const substance = document.getElementById('quota_substance').value;
    if (!window.can(window.currentUser(), 'editQuotas', mod)) {
        customAlert('Sin permiso', 'Tu rol no puede asignar en ese apartado.', 'info');
        return;
    }
    if (mod !== '1') {
        await window.saveAssignmentToDB(company, mod, substance);
        return;
    }
    const limit = parseFloat(document.getElementById('quota_limit').value);
    const co2Raw = document.getElementById('quota_limit_co2').value;
    const limitCO2 = co2Raw === '' ? null : parseFloat(co2Raw);
    const year = getActiveFiscalYear();
    await window.saveQuotaToDB(company, substance, limit, year, limitCO2);
}

// Acciones de las plantillas de este archivo (también las usa el apartado 1).
window.registrarAccion('handleQuotaSubmit', (el, e) => handleQuotaSubmit(e));
window.registrarAccion('onAssignModuleChange', () => onAssignModuleChange());
window.registrarAccion('openEditQuotaModal', el => window.openEditQuotaModal(el.dataset.id));
window.registrarAccion('deactivateQuota', el => window.deactivateQuota(el.dataset.id));
window.registrarAccion('reactivateQuota', el => window.reactivateQuota(el.dataset.id));
window.registrarAccion('deactivateAssignment', el => window.deactivateAssignment(el.dataset.empresa, el.dataset.modulo, el.dataset.sustancia));
window.registrarAccion('reactivateAssignment', el => window.reactivateAssignment(el.dataset.empresa, el.dataset.modulo, el.dataset.sustancia));
