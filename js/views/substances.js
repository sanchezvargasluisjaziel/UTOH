/* Vista: Catálogo de Sustancias y Equipos */

// =========================================================================
// 7. CATÁLOGO DE SUSTANCIAS Y EQUIPOS (MÓDULOS 1, 2 Y 3)
// =========================================================================
function renderSubstances() {
    const user = window.currentUser();
    // Solo las clasificaciones que el rol puede editar; los campos visibles van con la primera, que queda elegida.
    const editables = [['1', 'Sustancia regulada sujeta a cuota'], ['2', 'Sustancia regulada sin cuota'], ['3', 'Equipo o aparato regulado']].filter(([m]) => window.can(user, 'editCatalog', m));
    const canAdd = editables.length > 0;
    const soloEquipos = canAdd && editables[0][0] === '3';
    const subs = visibleByBaja(window.appState.substances, 'substances');
    let html = `
        <div class="mb-6">
            <span class="text-xs font-bold uppercase tracking-wider text-indigo-600">Arancel Centroamericano UTOH (Sin CFC)</span>
            <h2 class="text-2xl font-bold text-gray-800">Catálogo de Sustancias y Equipos (${subs.length})</h2>
            <p class="text-sm text-gray-500">PCG (Potencial de Calentamiento Global, 100 años) de las sustancias sujetas a cuota según la lista de Honduras (IPCC AR4).</p>
        </div>
        ${pendingGwpNotice(subs)}

        <!-- Formulario Agregar Sustancia o Equipo (solo quien puede editar el catálogo) -->
        ${canAdd ? `<div class="bg-white rounded-xl shadow-sm border border-gray-200 p-5 mb-6">
            <form data-al-enviar="handleAddSubstance" class="grid grid-cols-1 sm:grid-cols-6 gap-3 items-end">
                <div>
                    <label class="block text-xs font-bold text-gray-700 mb-1">Nombre de Sustancia / Equipo</label>
                    <input type="text" id="sub_name" required class="w-full p-2 border border-gray-300 rounded-lg text-sm" placeholder="Ej. R-410A o Split System">
                </div>
                <div>
                    <label class="block text-xs font-bold text-gray-700 mb-1">Fracción Arancelaria</label>
                    <input type="text" id="sub_tariff" required class="w-full p-2 border border-gray-300 rounded-lg text-sm font-mono" placeholder="3827.63.00.00">
                </div>
                <div>
                    <label class="block text-xs font-bold text-gray-700 mb-1">Clasificación</label>
                    <select id="sub_module" data-al-cambiar="alternarCamposSustancia" class="w-full p-2 border border-gray-300 rounded-lg text-sm bg-white">
                        ${editables.map(([m, texto]) => `<option value="${m}">${texto}</option>`).join('')}
                    </select>
                </div>
                <div id="sub_gwp_wrap" class="${soloEquipos ? 'hidden' : ''}">
                    <label class="block text-xs font-bold text-gray-700 mb-1">PCG (TCO₂eq por TM)</label>
                    <input type="number" step="any" min="0" id="sub_gwp" class="w-full p-2 border border-gray-300 rounded-lg text-sm" placeholder="Ej. 1810">
                </div>
                <div id="sub_ref_wrap" class="${soloEquipos ? '' : 'hidden'}">
                    <label class="block text-xs font-bold text-gray-700 mb-1">Gas que usa el Equipo</label>
                    <input type="text" id="sub_refrigerant" class="w-full p-2 border border-gray-300 rounded-lg text-sm" placeholder="Ej. R-410A">
                </div>
                <div>
                    <button type="submit" class="w-full py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg text-sm">
                        + Agregar al Catálogo
                    </button>
                </div>
            </form>
        </div>` : ''}

        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div class="px-5 py-3 border-b border-gray-100 bg-gray-50 flex justify-end">${renderBajasToggle('substances')}</div>
            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse">
                    <thead>
                        <tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                            <th class="p-3.5 font-semibold">Nombre / Descripción</th>
                            <th class="p-3.5 font-semibold">Fracción Arancelaria</th>
                            <th class="p-3.5 font-semibold">Clasificación</th>
                            <th class="p-3.5 font-semibold text-right">PCG (TCO₂eq / TM)</th>
                            <th class="p-3.5 font-semibold text-right">Acciones</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100 text-sm">
                        ${subs.map(s => `
                            <tr class="${bajaRowClass(s)}">
                                <td class="p-3.5 font-bold text-gray-900">
                                    ${escapeHtml(s.name)} ${isActive(s) ? '' : bajaBadge(s)}
                                    ${s.module === '3' && s.refrigerant ? `<span class="block text-xs text-purple-600 font-normal">Refrigerante: ${escapeHtml(s.refrigerant)}</span>` : ''}
                                </td>
                                <td class="p-3.5 font-mono text-xs text-gray-700">${escapeHtml(s.tariff)}</td>
                                <td class="p-3.5 text-xs font-bold">${moduleName(s.module)}</td>
                                <td class="p-3.5 text-right text-xs">${renderGwpCell(s)}</td>
                                <td class="p-3.5 text-right whitespace-nowrap">
                                    ${puedeConfirmarPcg(user, s) ? `<button data-accion="confirmarPcg" data-id="${escapeHtml(s.id)}" class="text-amber-700 hover:underline font-bold text-xs mr-3">Confirmar PCG</button>` : ''}
                                    ${window.can(user, 'editCatalog', s.module) ? `
                                        ${isActive(s) ? `<button data-accion="openEditSubstanceModal" data-id="${escapeHtml(s.id)}" class="text-indigo-600 hover:underline font-bold text-xs mr-3">Editar</button>
                                        <button data-accion="deactivateSubstance" data-id="${escapeHtml(s.id)}" class="text-red-500 hover:underline font-bold text-xs">Dar de baja</button>`
                                        : `<button data-accion="reactivateSubstance" data-id="${escapeHtml(s.id)}" class="text-emerald-700 hover:underline font-bold text-xs">Reactivar</button>`}` : ''}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        </div>
    `;
    return html;
}

let sustanciaEnVuelo = false;
async function handleAddSubstance(e) {
    e.preventDefault();
    if (sustanciaEnVuelo) return;
    sustanciaEnVuelo = true;
    try {
        await agregarSustancia();
    } finally {
        sustanciaEnVuelo = false;
    }
}

async function agregarSustancia() {
    if (!window.can(window.currentUser(), 'editCatalog', document.getElementById('sub_module').value)) {
        customAlert('Sin permiso', 'Tu rol no puede agregar elementos en esa clasificación.', 'info');
        return;
    }
    const name = document.getElementById('sub_name').value.trim();
    const tariff = document.getElementById('sub_tariff').value.trim();
    const module = document.getElementById('sub_module').value;
    const refrigerant = document.getElementById('sub_refrigerant')?.value.trim() || '';
    const gwpRaw = document.getElementById('sub_gwp')?.value || '';
    const gwp = (module === '3' || gwpRaw === '') ? null : parseFloat(gwpRaw);
    const r = await window.addSubstance({ name, tariff, module, refrigerant, gwp });
    if (!r.ok) {
        customAlert(r.titulo || 'No se pudo agregar al catálogo', r.error);
        return;
    }
    showToast(`Sustancia agregada a "${moduleName(module)}"`);
    window.renderAll();
}

// Celda del PCG: valor, "Sin factor" o la marca "Por confirmar" (celdas en amarillo de la lista de Honduras).
function renderGwpCell(s) {
    if (String(s.module) === '3') return '<span class="text-gray-400">No aplica</span>';
    const g = getGwp(s.name);
    const value = g !== null ? `<b>${fmtNum(g)}</b>` : '<span class="px-2 py-0.5 rounded bg-amber-50 text-amber-700 font-semibold">Sin factor</span>';
    if (!s.gwpPending) return value;
    const note = s.gwpNote ? escapeHtml(s.gwpNote) : 'Por confirmar con Honduras';
    return `${value}<span class="block mt-1 text-[10px] font-bold text-amber-700" title="${note}">⚠ Por confirmar</span><span class="block text-[10px] text-gray-500">${note}</span>`;
}

// El Jefe (decide) confirma el PCG que ya tiene una sustancia activa marcada "por confirmar".
function puedeConfirmarPcg(user, s) {
    return window.can(user, 'decide') && isActive(s) && String(s.module) !== '3' && !!s.gwpPending && getGwp(s.name) !== null;
}

// Pide confirmación y confirma el PCG; en modo API el servidor pide además el código del segundo factor.
async function confirmarPcg(subId) {
    const s = window.appState.substances.find(x => x.id === subId);
    if (!s) return;
    const ok = await window.customConfirm('Confirmar PCG', `Se confirmará el PCG ${fmtNum(getGwp(s.name))} de "${s.name}" como valor oficial, sin cambiarlo. Quedará en la bitácora.`, null, { confirmText: 'Confirmar PCG', icon: 'question' });
    if (!ok) return;
    const r = await window.confirmSubstancePcg(subId);
    if (!r.ok) {
        customAlert('No se pudo confirmar el PCG', r.error, 'error');
        window.renderAll();
        return;
    }
    showToast('PCG confirmado');
    window.renderAll();
}

// Aviso con cuántas sustancias tienen el PCG pendiente de confirmar.
function pendingGwpNotice(subs) {
    const pending = subs.filter(s => s.gwpPending);
    if (pending.length === 0) return '';
    const sinValor = pending.filter(s => getGwp(s.name) === null).length;
    return `
        <div class="mb-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 text-xs">
            <b>${pending.length} sustancia(s) con PCG por confirmar con Honduras</b> (${sinValor} sin valor todavía).
            El Jefe confirma el valor actual con "Confirmar PCG"${window.can(window.currentUser(), 'decide') ? '; capturar un valor distinto con "Editar" también quita la marca' : ''}.
        </div>
    `;
}

// Acciones de las plantillas de este archivo.
window.registrarAccion('handleAddSubstance', (el, e) => handleAddSubstance(e));
window.registrarAccion('alternarCamposSustancia', el => {
    document.getElementById('sub_ref_wrap').classList.toggle('hidden', el.value !== '3');
    document.getElementById('sub_gwp_wrap').classList.toggle('hidden', el.value === '3');
});
window.registrarAccion('openEditSubstanceModal', el => window.openEditSubstanceModal(el.dataset.id));
window.registrarAccion('confirmarPcg', el => confirmarPcg(el.dataset.id));
window.registrarAccion('deactivateSubstance', el => window.deactivateSubstance(el.dataset.id));
window.registrarAccion('reactivateSubstance', el => window.reactivateSubstance(el.dataset.id));
