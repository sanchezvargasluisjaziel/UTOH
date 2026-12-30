/* Modales de edición y funciones de eliminación. */

// =========================================================================
// 11. EDICIÓN Y ELIMINACIÓN (CUOTAS, EMPRESAS, SUSTANCIAS, IMPORTACIONES)
// =========================================================================
// Oculta los campos extra del modal de edición (se muestran solo donde aplican).
window.hideEditExtras = function() {
    ['edit-modal-limitco2-container', 'edit-modal-gwp-container', 'edit-modal-rtn-container', 'edit-modal-company-container'].forEach(id => document.getElementById(id).classList.add('hidden'));
};

window.openEditQuotaModal = function(quotaId) {
    hideEditExtras();
    const q = window.appState.quotas.find(x => x.id === quotaId);
    if (!q) return;
    document.getElementById('edit-modal-id').value = q.id;
    document.getElementById('edit-modal-type').value = 'quota';
    document.getElementById('edit-modal-title').innerText = `Editar Cuota: ${q.company} (${q.substance})`;
    document.getElementById('edit-modal-name-container').classList.add('hidden');
    document.getElementById('edit-modal-module-container').classList.add('hidden');
    document.getElementById('edit-modal-refrigerant-container').classList.add('hidden');
    document.getElementById('edit-modal-date-container').classList.add('hidden');

    document.getElementById('edit-modal-limit-container').classList.remove('hidden');
    document.getElementById('edit-modal-limit-label').innerText = `Límite Anual Autorizado en Toneladas (AF ${q.year})`;
    document.getElementById('edit-modal-limit').value = q.limit;
    document.getElementById('edit-modal-limitco2-container').classList.remove('hidden');
    document.getElementById('edit-modal-limitco2').value = (q.limitCO2 === null || q.limitCO2 === undefined) ? '' : q.limitCO2;

    document.getElementById('edit-modal').classList.remove('hidden');
};

window.openEditCompanyModal = function(compId) {
    if (!window.can(window.currentUser(), 'editCompanies')) {
        customAlert('Sin permiso', 'Solo la Jefatura puede editar empresas.', 'info');
        return;
    }
    hideEditExtras();
    const c = window.appState.companies.find(x => x.id === compId);
    if (!c) return;
    document.getElementById('edit-modal-id').value = c.id;
    document.getElementById('edit-modal-type').value = 'company';
    document.getElementById('edit-modal-title').innerText = `Editar Empresa: ${c.name}`;

    document.getElementById('edit-modal-name-container').classList.remove('hidden');
    document.getElementById('edit-modal-name-label').innerText = 'Nombre de la Empresa';
    document.getElementById('edit-modal-input').value = c.name;
    document.getElementById('edit-modal-rtn-container').classList.remove('hidden');
    document.getElementById('edit-modal-rtn').value = c.rtn || '';
    document.getElementById('edit-modal-company-container').classList.remove('hidden');
    document.getElementById('edit-modal-legalrep').value = c.legalRep || '';
    document.getElementById('edit-modal-email').value = c.email || '';
    document.getElementById('edit-modal-phone').value = c.phone || '';
    document.getElementById('edit-modal-address').value = c.address || '';

    document.getElementById('edit-modal-module-container').classList.add('hidden');
    document.getElementById('edit-modal-refrigerant-container').classList.add('hidden');
    document.getElementById('edit-modal-limit-container').classList.add('hidden');
    document.getElementById('edit-modal-date-container').classList.add('hidden');

    document.getElementById('edit-modal').classList.remove('hidden');
};

window.openEditSubstanceModal = function(subId) {
    hideEditExtras();
    const s = window.appState.substances.find(x => x.id === subId);
    if (!s) return;
    document.getElementById('edit-modal-id').value = s.id;
    document.getElementById('edit-modal-type').value = 'substance';
    document.getElementById('edit-modal-title').innerText = 'Editar Sustancia / Equipo';

    document.getElementById('edit-modal-name-container').classList.remove('hidden');
    document.getElementById('edit-modal-name-label').innerText = 'Nombre de Sustancia / Equipo';
    document.getElementById('edit-modal-input').value = s.name;

    document.getElementById('edit-modal-module-container').classList.remove('hidden');
    document.getElementById('edit-modal-module').value = String(s.module);
    document.getElementById('edit-modal-tariff').value = s.tariff || '';

    document.getElementById('edit-modal-refrigerant').value = s.refrigerant || '';
    document.getElementById('edit-modal-gwp').value = (s.gwp === null || s.gwp === undefined) ? '' : s.gwp;
    // PCG por confirmar con Honduras: muestra la nota y la casilla para confirmarlo aunque el valor no cambie
    document.getElementById('edit-modal-gwp-pending').classList.toggle('hidden', !s.gwpPending);
    const nota = s.gwpNote || 'Valor por confirmar con Honduras.';
    const casilla = document.getElementById('edit-modal-gwp-confirmed');
    casilla.checked = false;
    // El valor actual lo confirma solo el Jefe con el botón "Confirmar PCG" del catálogo (en los dos
    // modos): sin casilla aquí, con una pista.
    casilla.parentElement.classList.add('hidden');
    document.getElementById('edit-modal-gwp-note').innerText = `${nota} El Jefe confirma el valor actual con "Confirmar PCG" en el catálogo; ${window.can(window.currentUser(), 'decide') ? 'capturar un factor distinto también lo confirma' : 'si capturas otro factor, queda por confirmar'}.`;
    toggleEditRefrigerantField();

    document.getElementById('edit-modal-limit-container').classList.add('hidden');
    document.getElementById('edit-modal-date-container').classList.add('hidden');
    document.getElementById('edit-modal').classList.remove('hidden');
};

window.toggleEditRefrigerantField = function() {
    const mod = document.getElementById('edit-modal-module').value;
    document.getElementById('edit-modal-refrigerant-container').classList.toggle('hidden', mod !== '3');
    document.getElementById('edit-modal-gwp-container').classList.toggle('hidden', mod === '3');
};

window.openEditYearModal = function(yearId) {
    // La API no tiene ruta para editar un año fiscal.
    if (window.esModoApi()) return;
    hideEditExtras();
    const y = window.appState.fiscalYears.find(x => x.id === yearId);
    if (!y) return;
    document.getElementById('edit-modal-id').value = y.id;
    document.getElementById('edit-modal-type').value = 'year';
    document.getElementById('edit-modal-title').innerText = 'Editar Año Fiscal';

    document.getElementById('edit-modal-name-container').classList.remove('hidden');
    document.getElementById('edit-modal-name-label').innerText = 'Año Fiscal';
    document.getElementById('edit-modal-input').value = y.year;

    document.getElementById('edit-modal-module-container').classList.add('hidden');
    document.getElementById('edit-modal-refrigerant-container').classList.add('hidden');
    document.getElementById('edit-modal-limit-container').classList.add('hidden');
    document.getElementById('edit-modal-date-container').classList.add('hidden');
    document.getElementById('edit-modal').classList.remove('hidden');
};

window.closeEditModal = function() {
    document.getElementById('edit-modal').classList.add('hidden');
};

// Permiso para guardar una edición. Las importaciones no se editan (spec §6.4): se anulan y se solicitan de nuevo.
// Una sustancia que cambia de clasificación exige permiso también sobre la nueva.
window.canSaveEdit = function(type, id, newModule) {
    const user = window.currentUser();
    if (type === 'company') return window.can(user, 'editCompanies');
    if (type === 'quota') return window.can(user, 'editQuotas', '1');
    if (type === 'year') return window.can(user, 'editYears');
    if (type === 'substance') {
        const sub = window.appState.substances.find(x => x.id === id);
        if (!sub || !window.can(user, 'editCatalog', sub.module)) return false;
        return newModule === undefined || window.can(user, 'editCatalog', newModule);
    }
    return false;
};

let guardandoEdicion = false;
window.saveEdit = async function() {
    if (guardandoEdicion) return;
    guardandoEdicion = true;
    try {
        await guardarEdicion();
    } finally {
        guardandoEdicion = false;
    }
};

async function guardarEdicion() {
    const id = document.getElementById('edit-modal-id').value;
    const type = document.getElementById('edit-modal-type').value;

    // Quién puede editar qué (spec §5)
    const newModule = type === 'substance' ? document.getElementById('edit-modal-module').value : undefined;
    if (!window.canSaveEdit(type, id, newModule)) {
        customAlert('Sin permiso', 'Tu rol no puede modificar este registro.', 'info');
        return;
    }

    if (type === 'quota') {
        const limit = parseFloat(document.getElementById('edit-modal-limit').value);
        const co2Raw = document.getElementById('edit-modal-limitco2').value;
        const limitCO2 = co2Raw === '' ? null : parseFloat(co2Raw);
        const r = await window.editQuota(id, limit, limitCO2);
        if (!r.ok) {
            customAlert(r.titulo || 'No se pudo guardar la cuota', r.error);
            return;
        }
        if (!r.sinCambio) showToast('Cuota actualizada correctamente');
    } else if (type === 'company') {
        const r = await window.updateCompany(id, {
            name: document.getElementById('edit-modal-input').value,
            rtn: document.getElementById('edit-modal-rtn').value,
            legalRep: document.getElementById('edit-modal-legalrep').value,
            email: document.getElementById('edit-modal-email').value,
            phone: document.getElementById('edit-modal-phone').value,
            address: document.getElementById('edit-modal-address').value
        });
        if (!r.ok) {
            customAlert('No se pudo guardar la empresa', r.error);
            return;
        }
        if (!r.sinCambio) showToast('Empresa actualizada');
    } else if (type === 'substance') {
        const newName = document.getElementById('edit-modal-input').value.trim();
        const gwpRaw = document.getElementById('edit-modal-gwp').value;
        const r = await window.editSubstance(id, {
            name: newName,
            module: newModule,
            tariff: document.getElementById('edit-modal-tariff').value.trim(),
            refrigerant: document.getElementById('edit-modal-refrigerant').value.trim(),
            gwp: (newModule === '3' || gwpRaw === '') ? null : parseFloat(gwpRaw),
            confirmed: document.getElementById('edit-modal-gwp-confirmed').checked
        });
        if (!r.ok) {
            customAlert(r.titulo || 'No se pudo guardar la sustancia', r.error);
            return;
        }
        if (!r.sinCambio) showToast('Sustancia actualizada');
    } else if (type === 'year') {
        const newYear = parseInt(document.getElementById('edit-modal-input').value, 10);
        const r = await window.editFiscalYear(id, newYear);
        if (!r.ok) {
            customAlert(r.titulo || 'No se pudo guardar el año fiscal', r.error);
            return;
        }
        if (!r.sinCambio) showToast('Año fiscal actualizado');
    }

    closeEditModal();
    window.renderAll();
}

// ---- Bajas lógicas (spec §6.6): solo piden el motivo; la lógica vive en services/db.js ----
const COMPANY_BAJA_REASONS = ['Suspensión 6 meses (Art. 79 d)', 'Cancelación definitiva (Art. 79 f)', 'A solicitud de la empresa'];

// Pide el motivo y ejecuta la baja o la reactivación; avisa el resultado y vuelve a dibujar.
let bajaEnVuelo = false;
async function runBaja(kind, id, reactivate, title, opts, doneMsg) {
    // Mientras una baja o reactivación está en vuelo no se acepta otra (evita doble envío desde los botones).
    if (bajaEnVuelo) return;
    if (!reactivate) {
        const blocker = window.deactivationBlocker(kind, id);
        if (blocker) {
            customAlert('No se puede dar de baja', blocker);
            return;
        }
    }
    bajaEnVuelo = true;
    let r;
    try {
        const reason = await window.askReason(title, opts);
        if (!reason) return;
        r = reactivate ? await window.reactivateEntity(kind, id, reason) : await window.deactivateEntity(kind, id, reason);
    } finally {
        bajaEnVuelo = false;
    }
    if (!r.ok) {
        customAlert(reactivate ? 'No se pudo reactivar' : 'No se pudo dar de baja', r.error === 'sin_crypto' ? 'Este navegador no permite firmar en una página sin conexión segura (HTTPS o localhost).' : r.error, 'error');
        return;
    }
    window.renderAll();
    showToast(doneMsg);
}

window.deactivateQuota = function(id) {
    const q = window.appState.quotas.find(x => x.id === id);
    if (!q) return;
    return runBaja('quota', id, false, `Dar de baja la cuota de ${q.company} (${q.substance})`, { label: 'Motivo de la baja', confirmText: 'Dar de baja' }, 'Cuota dada de baja');
};
window.reactivateQuota = function(id) {
    return runBaja('quota', id, true, 'Reactivar cuota', { label: 'Motivo de la reactivación', confirmText: 'Reactivar' }, 'Cuota reactivada');
};

window.deactivateCompany = function(id) {
    const c = window.appState.companies.find(x => x.id === id);
    if (!c) return;
    return runBaja('company', id, false, `Dar de baja a "${c.name}"`, { label: 'Motivo de la baja', confirmText: 'Dar de baja', options: COMPANY_BAJA_REASONS }, 'Empresa dada de baja');
};
window.reactivateCompany = function(id) {
    const c = window.appState.companies.find(x => x.id === id);
    if (!c) return;
    return runBaja('company', id, true, `Reactivar a "${c.name}"`, { label: 'Motivo de la reactivación', confirmText: 'Reactivar' }, 'Empresa reactivada');
};

window.deactivateSubstance = function(id) {
    const s = window.appState.substances.find(x => x.id === id);
    if (!s) return;
    return runBaja('substance', id, false, `Dar de baja "${s.name}"`, { label: 'Motivo de la baja', confirmText: 'Dar de baja' }, 'Sustancia dada de baja');
};
window.reactivateSubstance = function(id) {
    return runBaja('substance', id, true, 'Reactivar sustancia o equipo', { label: 'Motivo de la reactivación', confirmText: 'Reactivar' }, 'Sustancia reactivada');
};

window.deactivateAssignment = function(companyId, module, substance) {
    const c = window.appState.companies.find(x => x.id === companyId);
    if (!c) return;
    return runBaja('assignment', `${companyId}|${module}|${substance}`, false, `Dar de baja la asignación de ${c.name} (${substance})`, { label: 'Motivo de la baja', confirmText: 'Dar de baja' }, 'Asignación dada de baja');
};
window.reactivateAssignment = function(companyId, module, substance) {
    return runBaja('assignment', `${companyId}|${module}|${substance}`, true, 'Reactivar asignación', { label: 'Motivo de la reactivación', confirmText: 'Reactivar' }, 'Asignación reactivada');
};

// El Jefe anula una importación aprobada con motivo (reemplaza al borrado físico).
let anulandoImportacion = false;
window.annulImportPrompt = async function(impId) {
    if (anulandoImportacion) return;
    // La guarda se pone antes del diálogo del motivo: un segundo clic no abre otro diálogo.
    anulandoImportacion = true;
    try {
        const imp = window.appState.imports.find(i => i.id === impId);
        if (!imp) return;
        const reason = await window.askReason(`Anular la importación ${imp.trackingNumber || imp.requestFolio || ''}`.trim(), { label: 'Motivo de la anulación', confirmText: 'Anular' });
        if (!reason) return;
        const r = await window.annulImport(impId, reason);
        if (!r.ok) {
            customAlert('No se pudo anular', r.error === 'sin_crypto' ? 'Este navegador no permite firmar en una página sin conexión segura (HTTPS o localhost).' : r.error, 'error');
            window.renderAll();
            return;
        }
        window.renderAll();
        showToast('Importación anulada');
    } finally {
        anulandoImportacion = false;
    }
};

// Acciones de index.html (modal de edición).
window.registrarAccionesSimples(['closeEditModal', 'saveEdit', 'toggleEditRefrigerantField']);
