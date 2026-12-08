/* Persistencia en localStorage (temporal, hasta tener backend). */

window.STORAGE_KEY = 'utoh_state_v2';
// Clave de la versión anterior: solo se lee para migrar; nunca se modifica ni se borra.
window.LEGACY_STORAGE_KEY = 'utoh_state_v1';
// Marca para que Restaurar datos de demostración no vuelva a migrar la v1 (se borra al guardar la v2).
window.DEMO_RESET_KEY = 'utoh_demo_reset';
window.PERSISTED_KEYS = ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'users', 'registrationRequests', 'counters', 'signatureChain'];
window.PERSISTED_OBJECT_KEYS = ['counters', 'signatureChain'];

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

// Lee el estado guardado. Devuelve null si no existe, está dañado o no tiene la forma esperada.
window.loadPersistedState = function() {
    try {
        const raw = localStorage.getItem(window.STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return null;
        for (const k of window.PERSISTED_KEYS) {
            if (window.PERSISTED_OBJECT_KEYS.includes(k) ? !isPlainObject(data[k]) : !Array.isArray(data[k])) return null;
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

// Borra lo guardado y recarga con los datos de demostración.
window.resetToDemoData = function() {
    if (typeof window.can === 'function' && !window.can(window.currentUser(), 'techTools')) {
        customAlert('Sin permiso', 'Solo Ing. en Sistemas puede restaurar los datos de demostración.', 'warning');
        return;
    }
    customConfirm('Restaurar datos de demostración', 'Se perderán todos los datos actuales y se cargarán de nuevo los datos de ejemplo. ¿Continuar?', () => {
        // Solo se borra la v2 (la v1 queda de respaldo); la marca evita volver a migrarla.
        try {
            localStorage.removeItem(window.STORAGE_KEY);
            localStorage.setItem(window.DEMO_RESET_KEY, '1');
        } catch (err) { /* sin acceso a localStorage */ }
        location.reload();
    }, { danger: true, confirmText: 'Restaurar' });
};

// Acción de index.html y de Herramientas.
window.registrarAccionesSimples(['resetToDemoData']);
