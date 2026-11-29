/* Estado central de la aplicación. */

// Estado Central Reactivo (datos de demostración v2; si hay datos guardados los reemplazan)
window.appState = Object.assign({
    activeTab: 'quotas',
    selectedPortalCompany: 'FrioMax S.A.'
}, window.buildDemoStateV2());

// Hidratación: si hay v2 se usa; si no y hay v1 se migra y se guarda la v2 (la v1 no se toca); si no, demo v2.
(function hydrateFromStorage() {
    const saved = window.loadPersistedState();
    if (saved) {
        window.PERSISTED_KEYS.forEach(k => { window.appState[k] = saved[k]; });
        return;
    }
    let skipV1 = false;
    try { skipV1 = localStorage.getItem(window.DEMO_RESET_KEY) === '1'; } catch (err) { /* sin acceso */ }
    const legacy = skipV1 ? null : window.loadLegacyV1State();
    if (legacy) {
        try {
            const migrated = window.migrateV1toV2(legacy, {});
            window.PERSISTED_KEYS.forEach(k => { window.appState[k] = migrated[k]; });
            window.savePersistedState();
        } catch (err) {
            // Se queda la demo v2 en memoria, sin guardar nada; la v1 no se toca.
            console.warn('No se pudo migrar el estado v1; se conserva intacto:', err);
            const warn = () => {
                if (typeof customAlert === 'function') {
                    customAlert('No se pudieron migrar los datos anteriores', 'Los datos de la versión anterior se conservan intactos en este navegador. Mientras tanto se muestran los datos de demostración y no se guardará nada sobre ellos.');
                }
            };
            if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('DOMContentLoaded', warn);
        }
    }
})();

// Carga los PCG oficiales (js/data/pcg-honduras.js) en el catálogo, también sobre datos ya guardados.
// Solo llena factores vacíos: un factor capturado a mano distinto al oficial no se toca.
(function applyOfficialPcg() {
    const pcg = window.OFFICIAL_PCG || {};
    window.appState.substances.forEach(s => {
        const off = pcg[s.id];
        if (!off || String(s.module) !== '1') return;
        const empty = s.gwp === null || s.gwp === undefined || s.gwp === '';
        if (empty && off.gwp !== null) s.gwp = off.gwp;
        // Marca "por confirmar" solo si el valor actual es el oficial (o sigue vacío)
        const isOfficial = (s.gwp === null || s.gwp === undefined || s.gwp === '') ? off.gwp === null : Number(s.gwp) === off.gwp;
        if (isOfficial && s.gwpConfirmed !== true) {
            s.gwpPending = off.pending;
            s.gwpNote = off.note;
        }
    });
})();


const tabs = ['quotas', 'mod1', 'mod2', 'mod3', 'portal', 'companies', 'substances', 'years', 'audit', 'requests', 'history', 'tools'];
