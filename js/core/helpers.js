/* Utilidades: año fiscal, folios, bitácora y filtros activos. */

// Regla Fiscal: Del 2 de Enero al 31 de Diciembre según FECHA DE ORDEN
window.calculateFiscalYear = function(orderDateString) {
    if (!orderDateString) return 2026;
    const parts = orderDateString.split('-');
    if (parts.length < 3) return 2026;
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const day = parseInt(parts[2], 10);
    if (month === 1 && day === 1) return year - 1;
    return year;
};

// Nombres oficiales de los tres apartados (antes "Módulo 1/2/3"). El número sigue siendo la clave interna.
window.MODULE_NAMES = {
    '1': 'Sustancias reguladas sujetas a cuota',
    '2': 'Sustancias reguladas sin cuota',
    '3': 'Equipos y aparatos regulados'
};
window.moduleName = function(mod) {
    return window.MODULE_NAMES[String(mod)] || 'Sistema';
};

// Apartados en los que participa una empresa en un año fiscal: con cuota si tiene cuotas asignadas,
// los asignados en Asignación de Cuota (sin cuota / equipos) y cualquiera donde haya registrado importaciones.
window.companyModules = function(companyName, fy) {
    const mods = new Set();
    if (window.appState.quotas.some(q => q.company === companyName && Number(q.year) === Number(fy))) mods.add('1');
    const comp = window.appState.companies.find(c => c.name === companyName);
    ((comp && comp.assignments) || []).forEach(a => mods.add(String(a.module)));
    window.appState.imports
        .filter(i => i.company === companyName && Number(i.fiscalYear) === Number(fy))
        .forEach(i => mods.add(String(i.module)));
    return ['1', '2', '3'].filter(m => mods.has(m));
};

// Empresas de un apartado sin cuota / equipos: las asignadas más las que tienen importaciones en la lista dada.
// Respeta la vista filtrada por empresa (selector de usuario).
window.companiesInModule = function(mod, importsList) {
    const monitored = getMonitoredCompanyFilter();
    const names = new Set(importsList.map(i => i.company));
    window.appState.companies.forEach(c => {
        if ((c.assignments || []).some(a => a.module === String(mod))) names.add(c.name);
    });
    return [...names].filter(n => !monitored || n === monitored).sort((a, b) => a.localeCompare(b));
};

// Sustancias o equipos de una empresa en un apartado: asignados más los que importó en la lista dada.
window.substancesOfCompanyInModule = function(companyName, mod, compImports) {
    const comp = window.appState.companies.find(c => c.name === companyName);
    const names = new Set(((comp && comp.assignments) || []).filter(a => a.module === String(mod)).map(a => a.substance));
    compImports.forEach(i => names.add(i.type));
    return [...names];
};

window.generateTrackingFolio = function(fy, mod) {
    const randomDigits = Math.floor(100000 + Math.random() * 900000);
    return `UTOH-${fy}-M${mod}-${randomDigits}`;
};

window.generateAuthHash = function() {
    const s4 = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).substring(1).toUpperCase();
    return `${s4()}-${s4()}-${s4()}-UTOH-${s4()}`;
};

window.logAudit = function(actionText, moduleName = 'Sistema', meta = {}) {
    meta = meta || {};
    const u = typeof window.currentUser === 'function' ? window.currentUser() : null;
    const user = u ? `${window.ROLE_LABELS[u.role] || u.role} (${u.username})` : 'Sistema';
    const now = new Date();
    const ts = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    const entry = {
        id: 'aud_' + Date.now() + Math.random(),
        timestamp: ts,
        user,
        module: moduleName,
        action: actionText,
        kind: meta.kind || 'general'
    };
    if (meta.companyId) entry.companyId = meta.companyId;
    if (meta.module) entry.moduleId = String(meta.module);
    window.appState.auditLogs.unshift(entry);
};

function getActiveFiscalYear() {
    const sel = document.getElementById('global-fiscal-year');
    if (sel && sel.value) return Number(sel.value);
    return 2026;
}

function getMonitoredCompanyFilter() {
    const u = typeof window.currentUser === 'function' ? window.currentUser() : null;
    if (u && u.role === 'empresa') {
        const c = window.appState.companies.find(x => x.id === u.companyId);
        return c ? c.name : null;
    }
    return null;
}
