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


window.verifySignatureChainUI = async function() {
    if (!window.can(window.currentUser(), 'techTools')) return;
    const state = window.appState;
    let res;
    try {
        res = await window.verifySignatureChain();
    } catch (e) {
        if (e && e.message === 'sin_crypto') {
            await window.customAlert('No se puede verificar', 'Este navegador no ofrece las funciones de cifrado (crypto.subtle). Abre la página desde localhost, HTTPS o un archivo local.', 'warning');
            return;
        }
        await window.customAlert('No se pudo verificar', 'Ocurrió un error al verificar la cadena de firmas.', 'error');
        return;
    }
    const records = res.registros;
    const signed = records.filter(r => r && !r.migrated && r.signature);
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

// Delegadores: la lógica vive en la capa de datos del modo elegido (js/datos/).
window.retryLegacyMigration = (...a) => window.datos.retryLegacyMigration(...a);
window.verifySignatureChain = (...a) => window.datos.verifySignatureChain(...a);
