/* Estado central de la aplicación. */

// Estado Central Reactivo (datos de demostración v2; si hay datos guardados los reemplazan)
window.appState = Object.assign({
    activeTab: null, // renderAll pone la pestaña inicial del rol
    selectedPortalCompany: 'FrioMax S.A.'
}, window.buildDemoStateV2());

// Hidratación (solo modo demo; la llama datosDemo.iniciar al arrancar): si hay v2 se usa; si no y hay v1 se migra y se guarda la v2 (la v1 no se toca); si no, demo v2.
// Muestra un aviso de la hidratación cuando la página ya está lista (corre dentro de DOMContentLoaded).
function avisarAlCargar(titulo, texto) {
    const warn = () => { if (typeof customAlert === 'function') customAlert(titulo, texto, 'warning'); };
    if (typeof document !== 'undefined' && document.readyState && document.readyState !== 'loading') setTimeout(warn, 0);
    else if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('DOMContentLoaded', warn);
}

window.hydrateFromStorage = function hydrateFromStorage() {
    const saved = window.loadPersistedState();
    if (window._estadoDanado) avisarAlCargar('Los datos guardados no se pudieron leer', 'Se empezó de nuevo con los datos de demostración. Lo que había quedó guardado aparte en este navegador; avisa a Ing. en Sistemas si lo necesitas.');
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
            // Se queda la demo v2 en memoria y no se guarda nada mientras dure la marca; la v1 no se toca.
            window._migrationFailed = true;
            console.warn('No se pudo migrar el estado v1; se conserva intacto:', err);
            avisarAlCargar('No se pudieron migrar los datos anteriores', 'Tus datos anteriores siguen intactos en este navegador. Por ahora se muestran los datos de demostración y ningún cambio se guardará. Ing. en Sistemas puede reintentar la migración desde Herramientas.');
        }
    }
};

// Carga los PCG oficiales (js/data/pcg-honduras.js) en el catálogo, también sobre datos ya guardados.
// Solo llena factores vacíos: un factor capturado a mano distinto al oficial no se toca.
window.applyOfficialPcg = function(substances) {
    const pcg = window.OFFICIAL_PCG || {};
    (substances || window.appState.substances || []).forEach(s => {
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
};
window.applyOfficialPcg();


const tabs = ['quotas', 'mod1', 'mod2', 'mod3', 'portal', 'companies', 'substances', 'years', 'audit', 'requests', 'history', 'tools'];
