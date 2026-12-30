/* Persistencia en localStorage (temporal, hasta tener backend). */

window.STORAGE_KEY = 'utoh_state_v2';
// Clave de la versión anterior: solo se lee para migrar; nunca se modifica ni se borra.
window.LEGACY_STORAGE_KEY = 'utoh_state_v1';
// Marca para que Restaurar datos de demostración no vuelva a migrar la v1 (se borra al guardar la v2).
window.DEMO_RESET_KEY = 'utoh_demo_reset';
window.PERSISTED_KEYS = ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'users', 'registrationRequests', 'counters', 'signatureChain'];
window.PERSISTED_OBJECT_KEYS = ['counters', 'signatureChain'];

// Copia de lo guardado cuando no se puede leer: la demostración vuelve a empezar y guarda encima.
window.DAMAGED_STORAGE_KEY = 'utoh_state_v2_danado';

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

// El estado guardado si se puede leer y tiene la forma esperada; si no, null.
function estadoLegible(raw) {
    let data;
    try { data = JSON.parse(raw); } catch (err) { return null; }
    const completo = isPlainObject(data) &&
        window.PERSISTED_KEYS.every(k => (window.PERSISTED_OBJECT_KEYS.includes(k) ? isPlainObject(data[k]) : Array.isArray(data[k])));
    return completo ? data : null;
}

// Lee el estado guardado. Devuelve null si no existe, está dañado o no tiene la forma esperada.
window.loadPersistedState = function() {
    if (window.esModoApi && window.esModoApi()) return null; // en modo API no se lee nada del navegador
    try {
        const raw = localStorage.getItem(window.STORAGE_KEY);
        if (!raw) return null;
        const data = estadoLegible(raw);
        if (!data) {
            window._estadoDanado = true;
            localStorage.setItem(window.DAMAGED_STORAGE_KEY, raw);
        }
        return data;
    } catch (err) {
        console.warn('No se pudo leer el estado guardado:', err);
        return null;
    }
};

// Lee el estado v1 (solo lectura) para migrarlo. Devuelve null si no existe o no tiene la forma v1.
window.loadLegacyV1State = function() {
    try {
        const raw = localStorage.getItem(window.LEGACY_STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return null;
        for (const k of ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs']) {
            if (!Array.isArray(data[k])) return null;
        }
        return data;
    } catch (err) {
        console.warn('No se pudo leer el estado v1:', err);
        return null;
    }
};

// Guarda solo los datos (no la pestaña activa ni estado de la interfaz).
// Si la migración de la v1 falló no se guarda nada: así la demo en memoria no queda encima de los datos anteriores.
window.savePersistedState = function() {
    if (window.esModoApi && window.esModoApi()) return false; // en modo API no se guarda nada en el navegador
    if (window._migrationFailed) return false;
    try {
        const out = {};
        window.PERSISTED_KEYS.forEach(k => { out[k] = window.appState[k]; });
        localStorage.setItem(window.STORAGE_KEY, JSON.stringify(out));
        try { localStorage.removeItem(window.DEMO_RESET_KEY); } catch (e) { /* sin acceso */ }
        return true;
    } catch (err) {
        console.warn('No se pudo guardar el estado:', err);
        if (!window._storageWarned && typeof showToast === 'function') {
            window._storageWarned = true;
            showToast('⚠ No se pudo guardar en este navegador; los cambios se perderán al recargar');
        }
        return false;
    }
};


// Otra pestaña de la demostración guardó cambios: se toman aquí. Cada pestaña guarda todo su estado al
// dibujar, así que con una copia vieja borraría lo que hizo la otra. Si alguien está escribiendo o dejó un
// formulario a medias no se redibuja, para no borrarle lo capturado.
function hayCaptura() {
    return Array.from(document.querySelectorAll('#main-content form input, #main-content form textarea, #main-content form select')).some(c => {
        if (c.tagName !== 'SELECT') return c.value !== c.defaultValue || c.checked !== c.defaultChecked;
        const inicial = Math.max(0, Array.from(c.options).findIndex(o => o.defaultSelected));
        return c.options.length > 0 && c.selectedIndex !== inicial;
    });
}
window.addEventListener('storage', e => {
    if (e.key !== window.STORAGE_KEY || !window.datos || window.datos !== window.datosDemo) return;
    const guardado = window.loadPersistedState();
    if (!guardado) return;
    window.PERSISTED_KEYS.forEach(k => { window.appState[k] = guardado[k]; });
    const foco = document.activeElement;
    const escribiendo = foco && ['INPUT', 'SELECT', 'TEXTAREA'].includes(foco.tagName);
    if (!escribiendo && !hayCaptura()) window.renderAll();
});

// Acción de index.html y de Herramientas.
window.registrarAccionesSimples(['resetToDemoData']);

// Delegadores: la lógica vive en la capa de datos del modo elegido (js/datos/).
window.resetToDemoData = (...a) => window.datos.resetToDemoData(...a);
