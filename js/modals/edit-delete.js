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
    document.getElementById('edit-modal-gwp-note').innerText = s.gwpNote || 'Valor por confirmar con Honduras.';
    document.getElementById('edit-modal-gwp-confirmed').checked = false;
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

window.saveEdit = function() {
    const id = document.getElementById('edit-modal-id').value;
    const type = document.getElementById('edit-modal-type').value;

    // Quién puede editar qué (spec §5)
    const newModule = type === 'substance' ? document.getElementById('edit-modal-module').value : undefined;
    if (!window.canSaveEdit(type, id, newModule)) {
        customAlert('Sin permiso', 'Tu rol no puede modificar este registro.', 'info');
        return;
    }

    if (type === 'quota') {
        const q = window.appState.quotas.find(x => x.id === id);
        if (q) {
            const limit = parseFloat(document.getElementById('edit-modal-limit').value);
            const co2Raw = document.getElementById('edit-modal-limitco2').value;
            const limitCO2 = co2Raw === '' ? null : parseFloat(co2Raw);
            const error = validateQuotaData({ company: q.company, substance: q.substance, year: q.year, limit, limitCO2 });
            if (error) {
                customAlert('No se pudo guardar la cuota', error);
                return;
            }
            q.limit = limit;
            q.limitCO2 = limitCO2;
            const qComp = window.appState.companies.find(c => c.name === q.company);
            logAudit(`Modificó cuota de ${q.company} (${q.substance}) a ${q.limit} Ton`, 'Asignación de Cuota', { companyId: qComp ? qComp.id : undefined, module: '1', kind: 'cuota' });
            showToast('Cuota actualizada correctamente');
        }
    } else if (type === 'company') {
        const r = window.updateCompany(id, {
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
        showToast('Empresa actualizada');
    } else if (type === 'substance') {
        const s = window.appState.substances.find(x => x.id === id);
        if (s) {
            const oldName = s.name;
            const newName = document.getElementById('edit-modal-input').value.trim();
            const newModule = document.getElementById('edit-modal-module').value;
            const newTariff = document.getElementById('edit-modal-tariff').value.trim();
            const newRefrigerant = document.getElementById('edit-modal-refrigerant').value.trim();
            const gwpRaw = document.getElementById('edit-modal-gwp').value;
            const newGwp = (newModule === '3' || gwpRaw === '') ? null : parseFloat(gwpRaw);
            const error = validateSubstanceData({ name: newName, tariff: newTariff, module: newModule, gwp: newGwp, refrigerant: newRefrigerant, excludeId: s.id });
            if (error) {
                customAlert('No se pudo guardar la sustancia', error);
                return;
            }
            const usedBy = countSubstanceUsage(oldName, s.module);
            if (newModule !== String(s.module) && (usedBy.quotas > 0 || usedBy.imports > 0 || usedBy.assignments > 0)) {
                customAlert('No se puede cambiar la clasificación', `"${oldName}" ya tiene ${usedBy.quotas} cuota(s), ${usedBy.assignments} asignación(es) y ${usedBy.imports} importación(es) registradas.`);
                return;
            }
            // Si cambia el nombre, se actualiza en cuotas, importaciones y empresas para no perder la relación
            if (newName !== oldName) {
                window.appState.quotas.forEach(q => { if (q.substance === oldName && String(s.module) === '1') q.substance = newName; });
                window.appState.imports.forEach(i => { if (i.type === oldName && String(i.module) === String(s.module)) i.type = newName; });
                window.appState.companies.forEach(c => (c.assignments || []).forEach(a => {
                    if (a.substance === oldName && a.module === String(s.module)) a.substance = newName;
                }));
            }
            // Capturar a mano un factor distinto confirma el PCG (quita la marca "por confirmar")
            const oldGwp = (s.gwp === null || s.gwp === undefined || s.gwp === '') ? null : Number(s.gwp);
            const confirmedNow = document.getElementById('edit-modal-gwp-confirmed').checked;
            if (newGwp !== oldGwp || (confirmedNow && newGwp !== null)) {
                s.gwpConfirmed = true;
                s.gwpPending = false;
                s.gwpNote = '';
            }
            s.name = newName;
            s.module = newModule;
            s.tariff = newTariff;
            s.refrigerant = newRefrigerant;
            s.gwp = newGwp;
            const pcgText = s.gwpConfirmed && newGwp !== null ? ` (PCG ${newGwp} confirmado)` : '';
            logAudit(`Editó sustancia/equipo "${s.name}"${pcgText}`, 'Catálogo', { kind: 'edicion' });
            showToast('Sustancia actualizada');
        }
    } else if (type === 'year') {
        const y = window.appState.fiscalYears.find(x => x.id === id);
        if (y) {
            const newYear = parseInt(document.getElementById('edit-modal-input').value, 10);
            const error = validateYear(newYear, y.id);
            if (error) {
                customAlert('No se pudo guardar el año fiscal', error);
                return;
            }
            const inUse = window.appState.quotas.some(q => Number(q.year) === Number(y.year)) ||
                          window.appState.imports.some(i => Number(i.fiscalYear) === Number(y.year));
            if (inUse && newYear !== Number(y.year)) {
                customAlert('No se puede cambiar el año', `El AF ${y.year} ya tiene cuotas o importaciones registradas.`);
                return;
            }
            y.year = newYear;
            logAudit(`Editó Año Fiscal a ${newYear}`, 'Años Fiscales', { kind: 'edicion' });
            showToast('Año fiscal actualizado');
        }
    }

    closeEditModal();
    window.renderAll();
};

// Cuántas cuotas e importaciones usan una sustancia o equipo.
window.countSubstanceUsage = function(name, module) {
    return {
        quotas: String(module) === '1' ? window.appState.quotas.filter(q => q.substance === name).length : 0,
        imports: window.appState.imports.filter(i => i.type === name && String(i.module) === String(module)).length,
        assignments: window.appState.companies.reduce((n, c) => n + (c.assignments || []).filter(a => a.substance === name && a.module === String(module)).length, 0)
    };
};

// ---- Bajas lógicas (spec §6.6): solo piden el motivo; la lógica vive en services/db.js ----
const COMPANY_BAJA_REASONS = ['Suspensión 6 meses (Art. 79 d)', 'Cancelación definitiva (Art. 79 f)', 'A solicitud de la empresa'];

// Pide el motivo y ejecuta la baja o la reactivación; avisa el resultado y vuelve a dibujar.
async function runBaja(kind, id, reactivate, title, opts, doneMsg) {
    if (!reactivate) {
        const blocker = window.deactivationBlocker(kind, id);
        if (blocker) {
            customAlert('No se puede dar de baja', blocker);
            return;
        }
    }
    const reason = await window.askReason(title, opts);
    if (!reason) return;
    const r = reactivate ? await window.reactivateEntity(kind, id, reason) : await window.deactivateEntity(kind, id, reason);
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
window.annulImportPrompt = async function(impId) {
    const imp = window.appState.imports.find(i => i.id === impId);
    if (!imp) return;
    const reason = await window.askReason(`Anular la importación ${imp.trackingNumber || imp.requestFolio || ''}`.trim(), { label: 'Motivo de la anulación', confirmText: 'Anular' });
    if (!reason) return;
    const r = await window.annulImport(impId, reason);
    if (!r.ok) {
        customAlert('No se pudo anular', r.error === 'sin_crypto' ? 'Este navegador no permite firmar en una página sin conexión segura (HTTPS o localhost).' : r.error, 'error');
        return;
    }
    window.renderAll();
    showToast('Importación anulada');
};

// Acciones de index.html (modal de edición).
window.registrarAccionesSimples(['closeEditModal', 'saveEdit', 'toggleEditRefrigerantField']);
