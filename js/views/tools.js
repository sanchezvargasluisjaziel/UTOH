/* Herramientas de Ing. en Sistemas (spec §6.6, §6.11): respaldo, exportación, restaurar demo y verificar firmas.
   El Jefe también entra, pero solo ve la sección para restablecer el acceso del personal (decisión 2.3 B). */

window.renderTools = function() {
    const user = window.currentUser();
    if (!window.can(user, 'techTools')) {
        if (window.canResetAccess(user)) return renderToolsJefe();
        return '<div class="bg-white p-10 rounded-xl border text-center text-gray-500">Esta pantalla es solo para Ing. en Sistemas y el Jefe.</div>';
    }
    const card = (title, text, btn, accion, danger) => `
        <div class="bg-white rounded-xl border border-gray-200 shadow-sm p-5 flex flex-col gap-3">
            <div>
                <h3 class="text-sm font-bold text-slate-800">${escapeHtml(title)}</h3>
                <p class="text-xs text-gray-600 mt-1">${escapeHtml(text)}</p>
            </div>
            <button type="button" data-accion="${accion}" class="mt-auto self-start px-4 py-2 rounded-lg text-xs font-bold ${danger ? 'bg-white text-red-600 border border-red-200 hover:bg-red-50' : 'bg-indigo-600 text-white hover:bg-indigo-700'}">${escapeHtml(btn)}</button>
        </div>`;
    if (window.esModoApi && window.esModoApi()) return renderToolsApi(card);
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

const ROLES_ACCESO = { jefe: 'Jefe', admin1: 'Admin. apartado 1', admin2: 'Admin. apartado 2', admin3: 'Admin. apartado 3', ing: 'Ing. en Sistemas', empresa: 'Empresa' };
let usuariosEnCurso = false;

// El Jefe: solo restablecer acceso. En modo API, la lista del servidor (administradores e Ing. en
// Sistemas); en la demo no hay cuentas en el servidor ni segundo factor que restablecer.
function renderToolsJefe() {
    const encabezado = `
            <div>
                <h2 class="text-lg font-bold text-slate-800">Herramientas</h2>
                <p class="text-xs text-gray-500">Restablece el acceso del personal cuando alguien olvida su contraseña o pierde su celular.</p>
            </div>`;
    if (window.esModoApi && window.esModoApi()) return `<div class="space-y-4">${encabezado}${renderRestablecerAcceso()}</div>`;
    return `
        <div class="space-y-4">${encabezado}
            <div class="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
                <h3 class="text-sm font-bold text-slate-800">Restablecer acceso</h3>
                <p class="text-xs text-gray-600 mt-1">En el sistema conectado, aquí generas una contraseña temporal o borras el segundo factor de un administrador o del Ing. en Sistemas; se cierran sus sesiones y se te pide tu código. La demostración no tiene cuentas en el servidor ni segundo factor, así que aquí no hay accesos que restablecer.</p>
            </div>
        </div>`;
}

// Sección "Restablecer acceso" del modo API (Ing. en Sistemas y Jefe): la lista la filtra el servidor.
function renderRestablecerAcceso() {
    const s = window.appState;
    if (!usuariosEnCurso && (s.usuariosHerramientas === null || s.usuariosHerramientas === undefined) && !s.usuariosHerramientasError) {
        usuariosEnCurso = true;
        window.datos.cargarUsuarios().catch(() => ({ ok: false })).then(() => {
            usuariosEnCurso = false;
            if (typeof window.renderAll === 'function') window.renderAll();
        });
    }
    const usuarios = s.usuariosHerramientas;
    let acceso;
    if (s.usuariosHerramientasError) {
        acceso = `<div class="p-4 text-xs text-red-600 font-semibold">${escapeHtml(s.usuariosHerramientasError)}
            <button type="button" data-accion="recargarUsuariosHerramientas" class="ml-2 px-2.5 py-1 bg-white border border-gray-300 rounded text-[11px] font-bold text-gray-700 hover:bg-gray-50">Reintentar</button></div>`;
    } else if (!usuarios) {
        acceso = '<div class="p-4 text-xs text-gray-400">Cargando…</div>';
    } else if (usuarios.length === 0) {
        acceso = '<div class="p-4 text-xs text-gray-400">No hay usuarios para restablecer.</div>';
    } else {
        acceso = `<div class="overflow-x-auto"><table class="w-full text-left border-collapse">
            <thead><tr class="bg-gray-50 border-b text-xs uppercase text-gray-500"><th class="p-3">Usuario</th><th class="p-3">Rol</th><th class="p-3">Empresa</th><th class="p-3">Acciones</th></tr></thead>
            <tbody class="divide-y text-sm">${usuarios.map(u => `
                <tr><td class="p-3 font-bold text-indigo-700">${escapeHtml(u.usuario)}${u.activo ? '' : ' <span class="text-xs font-semibold text-gray-400">(inactivo)</span>'}</td>
                <td class="p-3 text-xs">${escapeHtml(ROLES_ACCESO[u.rol] || u.rol)}</td>
                <td class="p-3 text-xs">${u.empresaNombre ? escapeHtml(u.empresaNombre) : '<span class="text-gray-400">—</span>'}</td>
                <td class="p-3 whitespace-nowrap">
                    <button type="button" data-accion="restablecerContrasenaUI" data-id="${escapeHtml(u.id)}" class="px-2.5 py-1 bg-white border border-gray-300 rounded text-[11px] font-bold text-gray-700 hover:bg-gray-50">Restablecer contraseña</button>
                    <button type="button" data-accion="restablecerTotpUI" data-id="${escapeHtml(u.id)}" class="ml-1 px-2.5 py-1 bg-white border border-gray-300 rounded text-[11px] font-bold text-gray-700 hover:bg-gray-50">Restablecer segundo factor</button></td></tr>`).join('')}
            </tbody></table></div>`;
    }
    return `
            <div class="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div class="px-5 py-3 border-b border-gray-100 bg-gray-50">
                    <h3 class="text-sm font-bold text-slate-800">Restablecer acceso</h3>
                    <p class="text-xs text-gray-600 mt-1">Genera una contraseña temporal o borra el segundo factor de un usuario. Se cierran sus sesiones y se te pedirá tu código.</p>
                </div>
                ${acceso}
            </div>`;
}

// Modo API (Ing. en Sistemas): respaldo del servidor, verificación de cadenas y restablecer acceso. Sin las herramientas de la demo.
function renderToolsApi(card) {
    return `
        <div class="space-y-4">
            <div>
                <h2 class="text-lg font-bold text-slate-800">Herramientas</h2>
                <p class="text-xs text-gray-500">Utilidades técnicas del sistema.</p>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                ${card('Exportar a Excel', 'Descarga el respaldo en un archivo .xlsx con lo que tu rol puede ver (sin contraseñas).', 'Exportar a Excel', 'exportToExcel')}
                ${card('Verificar cadena de firmas', 'Recalcula en el servidor las cadenas de la bitácora, las resoluciones y las bajas, y comprueba que no se hayan alterado.', 'Verificar firmas', 'verifySignatureChainUI')}
            </div>
            ${renderRestablecerAcceso()}
        </div>`;
}

// ¿Hay datos de la versión anterior (utoh_state_v1) en este navegador?
function hasLegacyV1() {
    if (window.esModoApi && window.esModoApi()) return false; // en modo API no se lee el almacenamiento
    try { return !!localStorage.getItem(window.LEGACY_STORAGE_KEY); } catch (e) { return false; }
}


window.verifySignatureChainUI = async function() {
    if (!window.can(window.currentUser(), 'techTools')) return;
    const state = window.appState;
    let res;
    if (window.esModoApi && window.esModoApi()) {
        res = await window.verifySignatureChain();
        if (res.error) {
            await window.customAlert('No se pudo verificar', res.error, 'error');
        } else if (res.problemas.length === 0) {
            await window.customAlert('Sin problemas', 'Las cadenas de la bitácora, las resoluciones y las bajas están íntegras.', 'success');
        } else {
            const TIPO = { cabeza: 'la cabeza de la cadena no coincide', hash_anterior: 'no enlaza con el registro anterior', contenido: 'el contenido fue alterado' };
            const lineas = res.problemas.slice(0, 20).map(p => `${p.tabla}${p.n === null ? '' : ' n.º ' + p.n}: ${TIPO[p.problema] || p.problema}`);
            if (res.problemas.length > 20) lineas.push(`… y ${res.problemas.length - 20} más`);
            await window.customAlert('Se encontraron problemas', lineas.join('\n'), 'error');
        }
        return;
    }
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

window.restablecerContrasenaUI = async function(id) {
    if (!window.canResetAccess(window.currentUser())) return;
    const fila = (window.appState.usuariosHerramientas || []).find(u => u.id === id);
    if (!fila) return;
    const ok = await window.customConfirm('Restablecer contraseña', `Se generará una contraseña temporal para ${fila.usuario} y se cerrarán sus sesiones.`, null, { confirmText: 'Restablecer', danger: true });
    if (!ok) return;
    const r = await window.datos.restablecerContrasena(id);
    if (!r.ok) await window.customAlert('No se pudo restablecer', r.error, 'error');
};

window.restablecerTotpUI = async function(id) {
    if (!window.canResetAccess(window.currentUser())) return;
    const fila = (window.appState.usuariosHerramientas || []).find(u => u.id === id);
    if (!fila) return;
    const ok = await window.customConfirm('Restablecer segundo factor', `Se borrará el segundo factor de ${fila.usuario}, deberá inscribirlo de nuevo al entrar y se cerrarán sus sesiones.`, null, { confirmText: 'Restablecer', danger: true });
    if (!ok) return;
    const r = await window.datos.restablecerTotp(id);
    if (!r.ok) await window.customAlert('No se pudo restablecer', r.error, 'error');
    else window.showToast(`Segundo factor de ${fila.usuario} restablecido`);
};

window.recargarUsuariosHerramientas = function() {
    window.appState.usuariosHerramientasError = null;
    window.renderAll();
};

// Acciones de las plantillas de este archivo.
window.registrarAccionesSimples(['openImportDBModal', 'verifySignatureChainUI', 'retryLegacyMigration', 'recargarUsuariosHerramientas']);
window.registrarAccion('restablecerContrasenaUI', el => window.restablecerContrasenaUI(el.dataset.id));
window.registrarAccion('restablecerTotpUI', el => window.restablecerTotpUI(el.dataset.id));

// Delegadores: la lógica vive en la capa de datos del modo elegido (js/datos/).
window.retryLegacyMigration = (...a) => window.datos.retryLegacyMigration(...a);
window.verifySignatureChain = (...a) => window.datos.verifySignatureChain(...a);
