/* Modal de solicitud de importación por apartado (lo usa la empresa; el Jefe resuelve). */

// =========================================================================
// 10. MODAL DE REGISTRO DE IMPORTACIÓN ESPECÍFICO POR MÓDULO
// =========================================================================
// Empresa en sesión y sus apartados aprobados (null si no es empresa).
function importModalCompany() {
    const user = window.currentUser();
    if (!user || user.role !== 'empresa') return null;
    const company = window.appState.companies.find(c => c.id === user.companyId);
    return company ? { user, company, modules: window.approvedModules(company.id) } : null;
}

window.openContextImportModal = function() {
    const ctx = importModalCompany();
    if (!ctx || ctx.modules.length === 0) {
        customAlert('Sin apartados aprobados', 'Solo las empresas con un apartado aprobado pueden solicitar importaciones.', 'info');
        return;
    }
    const m = /^mod([123])$/.exec(window.appState.activeTab || '');
    openModuleImportModal(m && ctx.modules.includes(m[1]) ? m[1] : ctx.modules[0]);
};

window.openModuleImportModal = function(modNum) {
    const mod = String(modNum);
    const ctx = importModalCompany();
    if (!ctx || !ctx.modules.includes(mod)) {
        customAlert('No disponible', 'Tu empresa no tiene aprobado este apartado.', 'error');
        return;
    }
    document.getElementById('modal_current_module').value = mod;
    document.getElementById('fields-mod1').classList.toggle('hidden', mod !== '1');
    document.getElementById('fields-mod2').classList.toggle('hidden', mod !== '2');
    document.getElementById('fields-mod3').classList.toggle('hidden', mod !== '3');

    const titleEl = document.getElementById('modal-module-title');
    const qtyLabel = document.getElementById('modal_qty_label');
    const qtyInput = document.getElementById('modal_qty');

    if (mod === '1') {
        titleEl.innerText = `Solicitar importación — ${moduleName('1')}`;
        qtyLabel.innerHTML = 'Cantidad a Importar (Toneladas) <span class="text-red-500">*</span>';
        qtyInput.step = '0.01';
        qtyInput.min = '0.01';
    } else if (mod === '2') {
        titleEl.innerText = `Solicitar importación — ${moduleName('2')}`;
        qtyLabel.innerHTML = 'Cantidad a Importar (Toneladas) <span class="text-red-500">*</span>';
        qtyInput.step = '0.01';
        qtyInput.min = '0.01';
    } else {
        titleEl.innerText = `Solicitar importación — ${moduleName('3')}`;
        qtyLabel.innerHTML = 'Cantidad de Aparatos (Unidades) <span class="text-red-500">*</span>';
        qtyInput.step = '1';
        qtyInput.min = '1'; // con min 0.01 y paso 1 el navegador rechaza los enteros
    }

    // Fecha de orden = hoy (hora local); llegada estimada = hoy + 15 días
    const isoLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = new Date();
    const arrival = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 15);
    document.getElementById('modal_order_date').value = isoLocal(today);
    document.getElementById('modal_arrival_date').value = isoLocal(arrival);
    document.getElementById('modal_qty').value = '';
    document.getElementById('modal_qty_co2_text').innerText = '';
    if (mod === '3') resetEquipmentFields();

    // Empresa fija: la de la sesión
    const compSel = document.getElementById('modal_company');
    compSel.innerHTML = `<option value="${escapeHtml(ctx.company.name)}" selected>${escapeHtml(ctx.company.name)}</option>`;
    compSel.disabled = true;

    onOrderDateOrCompanyChange();
    document.getElementById('import-modal').classList.remove('hidden');
};

// Reinicia los campos del apartado 3 y llena la lista de gases.
function resetEquipmentFields() {
    document.getElementById('modal_condition').value = 'nuevo';
    document.getElementById('modal_brand').value = '';
    document.getElementById('modal_origin').value = '';
    document.getElementById('modal_product_desc').value = '';
    document.getElementById('modal_gas_charge').value = '';
    document.getElementById('modal_gas_other').value = '';
    document.getElementById('modal_gas_select').innerHTML = window.gasOptions()
        .map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
    onEquipmentGasChange();
}

window.onEquipmentConditionChange = function() { onEquipmentGasChange(); };

// Muestra el campo de texto libre si el gas es "Otro" y avisa si un usado trae gas sujeto a cuota.
window.onEquipmentGasChange = function() {
    const gasId = document.getElementById('modal_gas_select').value;
    document.getElementById('modal_gas_other_wrap').classList.toggle('hidden', gasId !== 'otro');
    const rule = window.checkUsedEquipmentRule({ condition: document.getElementById('modal_condition').value, gasSubstanceId: gasId });
    const hint = document.getElementById('modal_equipment_hint');
    hint.className = 'text-xs font-semibold ' + (rule ? 'text-red-600' : 'text-purple-700');
    hint.innerText = rule || (gasId ? window.regulatedLabel({ gasSubstanceId: gasId }) : '');
};

window.closeModal = function() {
    document.getElementById('import-modal').classList.add('hidden');
};

window.onOrderDateOrCompanyChange = function() {
    const mod = document.getElementById('modal_current_module').value;
    const orderDate = document.getElementById('modal_order_date').value;
    const compName = document.getElementById('modal_company').value;
    const computedFY = calculateFiscalYear(orderDate);

    const badge = document.getElementById('modal_computed_fy_badge');
    if (badge) badge.innerText = `Contabiliza en AF ${computedFY}`;


    if (mod === '1') {
        const sel1 = document.getElementById('modal_type_select_mod1');
        const quotas = window.appState.quotas.filter(q => q.company === compName && Number(q.year) === computedFY && isActive(q) &&
            isActive(window.appState.substances.find(s => s.name === q.substance && String(s.module) === '1')));
        if (quotas.length === 0) {
            sel1.innerHTML = `<option value="" disabled selected>Sin cuota asignada en AF ${computedFY}</option>`;
            document.getElementById('modal_tariff').value = '';
            document.getElementById('mod1_quota_available_text').innerText = 'Asigne primero una cuota a esta empresa en Asignación de Cuota o en el Balance de cuotas.';
        } else {
            sel1.innerHTML = quotas.map(q => `<option value="${escapeHtml(q.substance)}">${escapeHtml(q.substance)} (Cuota: ${q.limit} Ton)</option>`).join('');
            autoFillTariffAndDetails('1');
        }
    } else if (mod === '2') {
        const sel2 = document.getElementById('modal_type_select_mod2');
        const subs2 = window.appState.substances.filter(s => String(s.module) === '2' && isActive(s));
        sel2.innerHTML = subs2.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)}</option>`).join('');
        autoFillTariffAndDetails('2');
    } else if (mod === '3') {
        const sel3 = document.getElementById('modal_type_select_mod3');
        const subs3 = window.appState.substances.filter(s => String(s.module) === '3' && isActive(s));
        sel3.innerHTML = subs3.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)}</option>`).join('');
        autoFillTariffAndDetails('3');
    }
};

window.autoFillTariffAndDetails = function(mod) {
    const selectEl = document.getElementById(`modal_type_select_mod${mod}`);
    if (!selectEl || !selectEl.value) return;
    const subObj = window.appState.substances.find(s => s.name === selectEl.value && String(s.module) === String(mod));
    document.getElementById('modal_tariff').value = subObj ? subObj.tariff : '';

    if (mod === '1') {
        const compName = document.getElementById('modal_company').value;
        const fy = calculateFiscalYear(document.getElementById('modal_order_date').value);
        const bal = getQuotaBalance(compName, selectEl.value, fy);
        document.getElementById('mod1_quota_available_text').innerText =
            `Cuota disponible (descontando solicitudes pendientes): ${fmtNum(bal.availTM)} Ton (${fmtCO2(bal.availCO2)})`;
    } else if (mod === '3' && subObj && subObj.kind) {
        // Tipo sugerido por el catálogo; la empresa puede cambiarlo
        document.getElementById('modal_item_kind').value = subObj.kind;
    }
    updateQtyCO2Preview();
};

// Muestra el equivalente en TCO2eq de la cantidad escrita (Módulos 1 y 2).
window.updateQtyCO2Preview = function() {
    const mod = document.getElementById('modal_current_module').value;
    const el = document.getElementById('modal_qty_co2_text');
    if (!el) return;
    const sel = document.getElementById(`modal_type_select_mod${mod}`);
    const qty = parseFloat(document.getElementById('modal_qty').value);
    if (mod === '3' || !sel || !sel.value || isNaN(qty)) { el.innerText = ''; return; }
    const co2 = calcCO2(qty, sel.value);
    el.innerText = co2 === null
        ? 'Esta sustancia no tiene factor TCO₂eq (se captura en el Catálogo de Sustancias).'
        : `Equivale a ${fmtCO2(co2)}`;
};

let importEnVuelo = false;

window.handleImportSubmit = async function(e) {
    e.preventDefault();
    if (importEnVuelo) return;
    const mod = document.getElementById('modal_current_module').value;
    const orderDate = document.getElementById('modal_order_date').value;
    const selectEl = document.getElementById(`modal_type_select_mod${mod}`);
    const data = {
        module: mod,
        substance: selectEl ? selectEl.value : '',
        tariff: document.getElementById('modal_tariff').value,
        qty: parseFloat(document.getElementById('modal_qty').value),
        orderDate,
        arrivalDate: document.getElementById('modal_arrival_date').value
    };
    if (mod === '3') {
        data.productDescription = document.getElementById('modal_product_desc').value;
        data.condition = document.getElementById('modal_condition').value;
        data.itemKind = document.getElementById('modal_item_kind').value;
        data.brand = document.getElementById('modal_brand').value;
        data.origin = document.getElementById('modal_origin').value;
        const gasId = document.getElementById('modal_gas_select').value;
        const gasOpt = window.gasOptions().find(o => o.value === gasId);
        data.gasSubstanceId = gasId;
        data.gasLabel = gasId === 'otro' ? document.getElementById('modal_gas_other').value : (gasOpt ? gasOpt.label.replace(' · sujeta a cuota', '') : '');
        data.gasChargeKg = document.getElementById('modal_gas_charge').value;
    }
    const boton = document.getElementById('modal_submit');
    importEnVuelo = true;
    if (boton) boton.disabled = true;
    let res;
    try {
        res = await window.submitImportRequest(data);
    } finally {
        importEnVuelo = false;
        if (boton) boton.disabled = false;
    }
    // Si falla, el modal sigue abierto y los campos conservan lo escrito.
    if (!res.ok) {
        customAlert('No se pudo enviar la solicitud', res.error, 'error');
        return;
    }
    closeModal();
    document.getElementById('global-fiscal-year').value = res.imp.fiscalYear;
    window.renderAll();
    showToast(`Solicitud ${res.imp.requestFolio} enviada. El Jefe UTOH la revisará.`);
};

// Acciones de index.html (modal de importación).
window.registrarAccion('handleImportSubmit', (el, e) => window.handleImportSubmit(e));
window.registrarAccion('autoFillTariffAndDetails', el => window.autoFillTariffAndDetails(el.dataset.modulo));
window.registrarAccionesSimples(['openContextImportModal', 'closeModal', 'onOrderDateOrCompanyChange', 'onEquipmentConditionChange', 'onEquipmentGasChange', 'updateQtyCO2Preview']);
