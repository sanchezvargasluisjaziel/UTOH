/* Lecturas y ayudantes de cuotas, asignaciones y bajas lógicas. Lo que escribe el estado vive en la capa de datos (js/datos/);
   aquí quedan los delegadores y lo que solo lee. */

// Cuántas cuotas e importaciones usan una sustancia o equipo (también como gas de un equipo).
window.countSubstanceUsage = function(name, module) {
    const sub = window.appState.substances.find(s => s.name === name && String(s.module) === String(module));
    return {
        quotas: String(module) === '1' ? window.appState.quotas.filter(q => q.substance === name).length : 0,
        imports: window.appState.imports.filter(i => (i.type === name && String(i.module) === String(module)) || (!!sub && i.gasSubstanceId === sub.id)).length,
        assignments: window.appState.companies.reduce((n, c) => n + (c.assignments || []).filter(a => a.substance === name && a.module === String(module)).length, 0)
    };
};

// =========================================================================
// BAJAS LÓGICAS (spec §6.6): nada se borra; sin DOM
// =========================================================================
// Clave de una asignación: empresa|apartado|sustancia.
window.assignmentKey = function(company, assignment) {
    return `${company.id}|${assignment.module}|${assignment.substance}`;
};

function bajaText(v) {
    return String(v === undefined || v === null ? '' : v).trim();
}

// Resuelve el objeto a dar de baja o reactivar: { obj, company?, module?, label }.
function bajaTarget(kind, id) {
    const state = window.appState;
    if (kind === 'company') {
        const obj = state.companies.find(c => c.id === id);
        return obj ? { obj, company: obj, label: `la empresa "${obj.name}"` } : null;
    }
    if (kind === 'substance') {
        const obj = state.substances.find(s => s.id === id);
        return obj ? { obj, module: String(obj.module), label: `"${obj.name}" (${window.moduleName(obj.module)})` } : null;
    }
    if (kind === 'quota') {
        const obj = state.quotas.find(q => q.id === id);
        if (!obj) return null;
        const company = state.companies.find(c => c.name === obj.company);
        return { obj, company, module: '1', label: `la cuota de ${obj.company} (${obj.substance}, AF ${obj.year})` };
    }
    if (kind === 'assignment') {
        const [companyId, module, ...rest] = String(id).split('|');
        const substance = rest.join('|');
        const company = state.companies.find(c => c.id === companyId);
        const obj = company && (company.assignments || []).find(a => String(a.module) === module && a.substance === substance);
        return obj ? { obj, company, module, label: `la asignación de ${company.name} (${substance}, ${window.moduleName(module)})` } : null;
    }
    return null;
}

function bajaCapability(kind, t) {
    const user = window.currentUser();
    if (kind === 'company') return window.can(user, 'editCompanies');
    if (kind === 'substance') return window.can(user, 'editCatalog', t.module);
    return window.can(user, 'editQuotas', t.module);
}

// Motivo por el que no se puede dar de baja (null si se puede). Sirve para avisar antes de pedir el motivo.
window.deactivationBlocker = function(kind, id) {
    const state = window.appState;
    const t = bajaTarget(kind, id);
    if (!t) return 'No se encontró el registro.';
    if (kind === 'quota') {
        const bal = window.getQuotaBalance(t.obj.company, t.obj.substance, t.obj.year);
        if (bal.usedTM > 0) return `${t.obj.company} ya importó ${window.fmtTM(bal.usedTM)} TM de ${t.obj.substance} en el AF ${t.obj.year}. Anule primero esas importaciones.`;
        if (bal.pendingTM > 0) return `${t.obj.company} tiene ${window.fmtTM(bal.pendingTM)} TM de ${t.obj.substance} en solicitudes pendientes en el AF ${t.obj.year}. Deben resolverse primero.`;
    }
    if (kind === 'substance') {
        const n = state.imports.filter(i => i.status === 'pendiente' && i.type === t.obj.name && String(i.module) === t.module).length;
        if (n > 0) return `"${t.obj.name}" tiene ${n} solicitud(es) de importación pendientes. Deben resolverse primero.`;
    }
    if (kind === 'company') {
        const busy = state.registrationRequests.some(r => r.companyId === t.obj.id && r._resolving) ||
            state.imports.some(i => i._resolving && (i.companyId === t.obj.id || i.company === t.obj.name));
        if (busy) return 'Hay una solicitud de la empresa resolviéndose en este momento. Intente de nuevo.';
    }
    return null;
};

// Delegadores: la lógica vive en la capa de datos del modo elegido (js/datos/).
window.saveQuotaToDB = (...a) => window.datos.saveQuotaToDB(...a);
window.saveAssignmentToDB = (...a) => window.datos.saveAssignmentToDB(...a);
window.deactivateEntity = (...a) => window.datos.deactivateEntity(...a);
window.reactivateEntity = (...a) => window.datos.reactivateEntity(...a);
window.updateCompany = (...a) => window.datos.updateCompany(...a);
window.editQuota = (...a) => window.datos.editQuota(...a);
window.addSubstance = (...a) => window.datos.addSubstance(...a);
window.editSubstance = (...a) => window.datos.editSubstance(...a);
window.confirmSubstancePcg = (...a) => window.datos.confirmSubstancePcg(...a);
window.addFiscalYear = (...a) => window.datos.addFiscalYear(...a);
window.editFiscalYear = (...a) => window.datos.editFiscalYear(...a);
