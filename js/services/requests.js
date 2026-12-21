/* Solicitudes de registro de empresa por apartado (spec §6.1 y §6.3). Sin DOM. */








// Si la empresa no tiene apartados aprobados ni pendientes pasa a sin_registro (usuario inactivo);
// con al menos uno aprobado queda activa. Una empresa en baja no se toca.
window.refreshCompanyRegistrationStatus = function(companyId) {
    const state = window.appState;
    const company = state.companies.find(c => c.id === companyId);
    if (!company || company.status === 'baja') return;
    const user = state.users.find(u => u.role === 'empresa' && u.companyId === companyId);
    const reqs = state.registrationRequests.filter(r => r.companyId === companyId);
    if (reqs.some(r => r.status === 'aprobada')) {
        company.status = 'activa';
        if (user) user.active = true;
    } else if (!reqs.some(r => r.status === 'pendiente')) {
        company.status = 'sin_registro';
        if (user) user.active = false;
    }
};

window.approvedModules = function(companyId) {
    const set = new Set();
    window.appState.registrationRequests.forEach(r => {
        if (r.companyId === companyId && r.status === 'aprobada') set.add(String(r.module));
    });
    return [...set].sort();
};






// Solicitudes pendientes que le toca atender al usuario (registro + importaciones del apartado).
window.pendingRequestsCount = function(user) {
    if (!user) return 0;
    const state = window.appState;
    let scope = null;
    if (user.role === 'jefe') scope = null;
    else if (window.ROLE_MODULE && window.ROLE_MODULE[user.role]) scope = window.ROLE_MODULE[user.role];
    else return 0;
    const inScope = x => scope === null || String(x.module) === scope;
    const regs = state.registrationRequests.filter(r => r.status === 'pendiente' && inScope(r)).length;
    const imps = (state.imports || []).filter(i => i.status === 'pendiente' && inScope(i)).length;
    return regs + imps;
};

// =========================================================================
// Solicitudes de importación (spec §6.4)
// =========================================================================

// Vigencia informativa (Art. 26 c): llegada (o fecha de orden) + 30 días; en el apartado 1 no pasa del 31/12 del AF.
window.authorizationValidity = function(imp) {
    const base = String(imp.arrivalDate || imp.orderDate || '');
    const t = Date.parse(base + 'T00:00:00Z');
    if (isNaN(t)) return '';
    let out = new Date(t + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (String(imp.module) === '1') {
        const cap = `${Number(imp.fiscalYear) || window.calculateFiscalYear(imp.orderDate)}-12-31`;
        if (out > cap) out = cap;
    }
    return out;
};

// Delegadores: la lógica vive en la capa de datos del modo elegido (js/datos/).
window.submitRegistration = (...a) => window.datos.submitRegistration(...a);
window.requestAdditionalModule = (...a) => window.datos.requestAdditionalModule(...a);
window.cancelRegistrationRequest = (...a) => window.datos.cancelRegistrationRequest(...a);
window.resolveRegistration = (...a) => window.datos.resolveRegistration(...a);
window.expireRegistrationRequests = (...a) => window.datos.expireRegistrationRequests(...a);
window.submitImportRequest = (...a) => window.datos.submitImportRequest(...a);
window.addImportDocuments = (...a) => window.datos.addImportDocuments(...a);
window.downloadImportDocument = (...a) => window.datos.downloadImportDocument(...a);
window.cancelImportRequest = (...a) => window.datos.cancelImportRequest(...a);
window.resolveImportRequest = (...a) => window.datos.resolveImportRequest(...a);
window.annulImport = (...a) => window.datos.annulImport(...a);
