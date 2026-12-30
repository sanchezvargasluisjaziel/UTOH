/* Roles y permisos (sin DOM). Tabla de la spec §5 y pestañas de §6.9. */

window.ROLE_LABELS = {
    jefe: 'Jefe UTOH',
    admin1: 'Admin · Sujetas a cuota',
    admin2: 'Admin · Sin cuota',
    admin3: 'Admin · Equipos',
    ing: 'Ing. en Sistemas',
    empresa: 'Empresa'
};
window.ROLE_MODULE = { admin1: '1', admin2: '2', admin3: '3' };

// Apartados aprobados de una empresa (según sus solicitudes de registro), ordenados.
function approvedModulesOfCompany(companyId) {
    const set = new Set();
    ((window.appState && window.appState.registrationRequests) || []).forEach(r => {
        if (r.companyId === companyId && r.status === 'aprobada') set.add(String(r.module));
    });
    return [...set].sort();
}

window.userModules = function(user) {
    if (!user) return [];
    if (user.role === 'jefe' || user.role === 'ing') return ['1', '2', '3'];
    if (window.ROLE_MODULE[user.role]) return [window.ROLE_MODULE[user.role]];
    if (user.role === 'empresa') return approvedModulesOfCompany(user.companyId);
    return [];
};

const JEFE_DENIED = new Set(['review', 'techTools', 'requestImport']);
const ADMIN_MODULE_CAPS = new Set(['viewRequests', 'review', 'viewModule', 'editCatalog', 'editQuotas', 'viewAudit', 'export']);
const ADMIN_ANY_SCOPE_CAPS = new Set(['viewRequests', 'review', 'viewAudit', 'export']);
const ALL_CAPS = ['decide', 'review', 'viewRequests', 'viewModule', 'editCatalog', 'editQuotas', 'editCompanies', 'editYears', 'viewAudit', 'export', 'techTools', 'requestImport', 'annul'];

window.can = function(user, capability, module) {
    if (!user || ALL_CAPS.indexOf(capability) === -1) return false;
    const role = user.role;
    if (role === 'jefe') return !JEFE_DENIED.has(capability);
    if (window.ROLE_MODULE[role]) {
        if (!ADMIN_MODULE_CAPS.has(capability)) return false;
        if (module === undefined || module === null) return ADMIN_ANY_SCOPE_CAPS.has(capability);
        return String(module) === window.ROLE_MODULE[role];
    }
    if (role === 'ing') return ['viewModule', 'viewAudit', 'export', 'techTools'].indexOf(capability) !== -1;
    if (role === 'empresa') {
        if (capability !== 'viewModule' && capability !== 'requestImport') return false;
        if (module === undefined || module === null) return false;
        return approvedModulesOfCompany(user.companyId).indexOf(String(module)) !== -1;
    }
    return false;
};

// Restablecer el acceso (contraseña o segundo factor) de otra persona: el Ing. en Sistemas y el Jefe
// (decisión 2.3 B). A quién puede restablecer cada uno lo decide el servidor (matriz de
// backend/src/modulos/herramientas/servicio.ts): la lista de la pantalla ya viene filtrada.
window.canResetAccess = function(user) {
    return !!user && (user.role === 'jefe' || user.role === 'ing');
};

window.visibleTabs = function(user) {
    if (!user) return [];
    switch (user.role) {
        // 'history' va al final: se abre desde el botón Historial del catálogo y no tiene botón en la barra lateral
        // El jefe entra a Herramientas solo para restablecer accesos (renderTools le muestra esa sección), y solo
        // en el sistema conectado: la demostración no tiene cuentas en el servidor que restablecer.
        case 'jefe': return ['requests', 'quotas', 'mod1', 'mod2', 'mod3', 'companies', 'substances', 'years', 'audit',
            ...(window.esModoApi && window.esModoApi() ? ['tools'] : []), 'history'];
        case 'admin1': return ['requests', 'mod1', 'quotas', 'companies', 'substances', 'audit', 'history'];
        case 'admin2': return ['requests', 'mod2', 'quotas', 'companies', 'substances', 'audit', 'history'];
        case 'admin3': return ['requests', 'mod3', 'quotas', 'companies', 'substances', 'audit', 'history'];
        case 'ing': return ['quotas', 'mod1', 'mod2', 'mod3', 'companies', 'substances', 'years', 'audit', 'tools', 'history'];
        case 'empresa': return ['portal', 'history'];
        default: return [];
    }
};
