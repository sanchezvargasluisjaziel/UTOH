/* Herramientas de Ing. en Sistemas (spec §6.6, §6.11): respaldo, exportación, restaurar demo y verificar firmas. */

window.renderTools = function() {
    const user = window.currentUser();
    if (!window.can(user, 'techTools')) return '<div class="bg-white p-10 rounded-xl border text-center text-gray-500">Esta pantalla es solo para Ing. en Sistemas.</div>';
    const card = (title, text, btn, accion, danger) => `
        <div class="bg-white rounded-xl border border-gray-200 shadow-sm p-5 flex flex-col gap-3">
            <div>
                <h3 class="text-sm font-bold text-slate-800">${escapeHtml(title)}</h3>
                <p class="text-xs text-gray-600 mt-1">${escapeHtml(text)}</p>
            </div>
            <button type="button" data-accion="${accion}" class="mt-auto self-start px-4 py-2 rounded-lg text-xs font-bold ${danger ? 'bg-white text-red-600 border border-red-200 hover:bg-red-50' : 'bg-indigo-600 text-white hover:bg-indigo-700'}">${escapeHtml(btn)}</button>
        </div>`;
    return `
        <div class="space-y-4">
            <div>
                <h2 class="text-lg font-bold text-slate-800">Herramientas</h2>
                <p class="text-xs text-gray-500">Utilidades técnicas del sistema de demostración.</p>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                ${card('Cargar respaldo (JSON)', 'Reemplaza los datos actuales con un respaldo en formato JSON (versión actual o anterior) o restaura el catálogo oficial.', 'Cargar respaldo', 'openImportDBModal')}
                ${card('Exportar a Excel', 'Descarga un archivo .xlsx con empresas, solicitudes, cuotas, importaciones, usuarios (sin contraseñas) e historial.', 'Exportar a Excel', 'exportToExcel')}
                ${card('Verificar cadena de firmas', 'Recalcula las firmas de todas las resoluciones y comprueba que la cadena no se haya alterado.', 'Verificar firmas', 'verifySignatureChainUI')}
                ${card('Restaurar datos de demostración', 'Borra los datos actuales y vuelve a cargar los datos de ejemplo.', 'Restaurar demostración', 'resetToDemoData', true)}
                ${hasLegacyV1() ? card('Reintentar migración desde la versión anterior', 'Vuelve a convertir los datos de la versión anterior guardados en este navegador y reemplaza los datos actuales. Se guarda una copia de los datos actuales antes de reemplazarlos.', 'Reintentar migración', 'retryLegacyMigration', true) : ''}
            </div>
        </div>`;
};

// ¿Hay datos de la versión anterior (utoh_state_v1) en este navegador?
function hasLegacyV1() {
    try { return !!localStorage.getItem(window.LEGACY_STORAGE_KEY); } catch (e) { return false; }
}

// Vuelve a migrar la v1 (que nunca se toca) y la guarda como v2, con copia previa del estado actual.
window.retryLegacyMigration = async function() {
    if (!window.can(window.currentUser(), 'techTools')) return;
    const legacy = window.loadLegacyV1State();
    if (!legacy) {
        await window.customAlert('Sin datos anteriores', 'No hay datos válidos de la versión anterior en este navegador.', 'info');
        return;
    }
    const ok = await window.customConfirm('Reintentar migración', 'Los datos actuales se reemplazarán por los de la versión anterior convertidos al formato nuevo. Se guardará una copia de los datos actuales en este navegador. ¿Continuar?', null, { danger: true, confirmText: 'Migrar' });
    if (!ok || !window.can(window.currentUser(), 'techTools')) return;
    let migrated;
    try {
        migrated = window.migrateV1toV2(legacy, {});
    } catch (err) {
        console.warn('No se pudo migrar el estado v1:', err);
        await window.customAlert('No se pudo migrar', 'La migración volvió a fallar. Los datos de la versión anterior siguen intactos y no se guardó nada.', 'error');
        return;
    }
    try {
        const prev = {};
        window.PERSISTED_KEYS.forEach(k => { prev[k] = window.appState[k]; });
        localStorage.setItem('utoh_state_v2_before_restore', JSON.stringify(prev));
    } catch (e) { /* sin acceso a localStorage */ }
    window.PERSISTED_KEYS.forEach(k => { window.appState[k] = migrated[k]; });
    window.applyOfficialPcg(window.appState.substances);
    window._migrationFailed = false;
    window.logAudit('Reintentó la migración desde la versión anterior', 'Sistema', { kind: 'respaldo' });
    window.savePersistedState();
    if (!window.currentUser() && typeof window.logout === 'function') window.logout();
    if (typeof window.renderAll === 'function') window.renderAll();
    if (typeof window.showToast === 'function') window.showToast('Datos de la versión anterior migrados');
};

window.verifySignatureChainUI = async function() {
    if (!window.can(window.currentUser(), 'techTools')) return;
    const state = window.appState;
    const records = window.collectSignedRecords(state);
    const signed = records.filter(r => r && !r.migrated && r.signature);
    let res;
    try {
        res = await window.verifyChain(records);
    } catch (e) {
        if (e && e.message === 'sin_crypto') {
            await window.customAlert('No se puede verificar', 'Este navegador no ofrece las funciones de cifrado (crypto.subtle). Abre la página desde localhost, HTTPS o un archivo local.', 'warning');
            return;
        }
        await window.customAlert('No se pudo verificar', 'Ocurrió un error al verificar la cadena de firmas.', 'error');
        return;
    }
    if (!res.ok) {
        await window.customAlert('Cadena de firmas rota', `La cadena se rompe en el folio ${res.brokenAt}. Algún registro firmado fue alterado.`, 'error');
        return;
    }
    const chain = state.signatureChain || { last: null, count: 0 };
    // La última firma es la que ningún otro registro usa como prev
    const prevs = new Set(signed.map(r => r.prev));
    const last = signed.filter(r => !prevs.has(r.signature)).map(r => r.signature)[0] || null;
    // Registros migrados sin firma: se cuentan por el registro dueño (solicitud o importación)
    const isMigrated = o => !!o && (o.migrated === true || !!(o.resolution && o.resolution.migrated));
    const migratedCount = (state.registrationRequests || []).filter(isMigrated).length + (state.imports || []).filter(isMigrated).length;
    if (signed.length !== (Number(chain.count) || 0) || (signed.length > 0 && last !== chain.last)) {
        await window.customAlert('La cadena no coincide', `Las firmas son válidas, pero no coinciden con el contador guardado (registros firmados: ${signed.length}, contador: ${Number(chain.count) || 0}). Puede faltar o sobrar algún registro.`, 'warning');
        return;
    }
    await window.customAlert('Cadena de firmas íntegra', `Se verificaron ${signed.length} firmas encadenadas${migratedCount ? ` (${migratedCount} registros migrados sin firma no se incluyen)` : ''}. Todo coincide.`, 'success');
};

// Acciones de las plantillas de este archivo.
window.registrarAccionesSimples(['openImportDBModal', 'verifySignatureChainUI', 'retryLegacyMigration']);
