/* Cargar respaldo (JSON): acepta un respaldo v2 o uno v1 (que se migra). Solo Ing. en Sistemas. */

window.MAX_DB_FILE_BYTES = 2 * 1024 * 1024;
window.MAX_DB_RECORDS = 50000;

window.openImportDBModal = function() {
    document.getElementById('import-db-modal').classList.remove('hidden');
};

window.closeImportDBModal = function() {
    document.getElementById('import-db-modal').classList.add('hidden');
};

// Fusiona el catálogo oficial: agrega las sustancias oficiales que falten (por id) y no toca las existentes
// (se conservan bajas, nombres editados y PCG confirmados). Después aplica los PCG oficiales.
window.restoreUTOHCatalog = async function() {
    if (!window.can(window.currentUser(), 'techTools')) {
        customAlert('Sin permiso', 'Solo Ing. en Sistemas puede restaurar el catálogo.', 'warning');
        return;
    }
    const ok = await window.customConfirm('Restaurar catálogo oficial', 'Se agregarán las sustancias y equipos oficiales que falten en el catálogo. Las existentes no se modifican: se conservan sus bajas y los PCG confirmados. ¿Continuar?', null, { danger: true, confirmText: 'Restaurar' });
    if (!ok || !window.can(window.currentUser(), 'techTools')) return;
    const subs = window.appState.substances;
    const ids = new Set(subs.map(s => s && s.id));
    const missing = (window.OFFICIAL_UTOH_SUBSTANCES || []).filter(s => !ids.has(s.id));
    missing.forEach(s => subs.push(JSON.parse(JSON.stringify(s))));
    window.applyOfficialPcg(subs);
    window.logAudit(`Restauró el catálogo oficial UTOH (${missing.length} agregadas)`, 'Sistema', { kind: 'respaldo' });
    window.savePersistedState();
    window.renderAll();
    closeImportDBModal();
    showToast(missing.length ? `Catálogo oficial restaurado: ${missing.length} agregadas` : 'El catálogo ya tenía todas las sustancias oficiales');
};

// Revisa la forma de cada registro del archivo antes de tocar el estado. Devuelve un mensaje o null.
window.validateDatabasePayload = function(data, opts) {
    opts = opts || {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'El archivo debe contener un objeto JSON con "companies", "quotas" y/o "imports".';
    const keys = ['companies', 'quotas', 'imports'].filter(k => data[k] !== undefined);
    if (keys.length === 0) return 'El archivo no contiene "companies", "quotas" ni "imports".';
    for (const k of keys) {
        if (!Array.isArray(data[k])) return `"${k}" debe ser una lista.`;
        if (data[k].length > window.MAX_DB_RECORDS) return `"${k}" excede el máximo de ${window.MAX_DB_RECORDS} registros.`;
    }
    const isStr = v => typeof v === 'string' && v.trim().length > 0;
    const isNum = v => typeof v === 'number' && isFinite(v);

    const companies = data.companies !== undefined ? data.companies : window.appState.companies;
    const ids = new Set();
    const names = new Set();
    for (const [i, c] of (data.companies || []).entries()) {
        const at = `companies[${i}]`;
        if (!c || typeof c !== 'object') return `${at} no es un objeto.`;
        if (!isStr(c.id) || ids.has(c.id)) return `${at}: "id" faltante o repetido.`;
        ids.add(c.id);
        if (!isStr(c.name) || c.name.trim().length > 120) return `${at}: "name" faltante o demasiado largo.`;
        if (names.has(c.name.trim().toLowerCase())) return `${at}: la empresa "${c.name}" está repetida.`;
        names.add(c.name.trim().toLowerCase());
        if (c.rtn !== undefined && c.rtn !== null && typeof c.rtn !== 'string') return `${at}: "rtn" no es válido.`;
        if (c.assignments !== undefined && (!Array.isArray(c.assignments) || c.assignments.some(x => !x || !['2', '3'].includes(String(x.module)) || typeof x.substance !== 'string' || x.substance.length > 200))) return `${at}: "assignments" debe ser una lista de {module: "2"|"3", substance}.`;
    }
    const companyNames = new Set(companies.map(c => c.name));

    for (const [i, q] of (data.quotas || []).entries()) {
        const at = `quotas[${i}]`;
        if (!q || typeof q !== 'object') return `${at} no es un objeto.`;
        if (!isStr(q.id) || !isStr(q.company) || !isStr(q.substance)) return `${at}: faltan "id", "company" o "substance".`;
        if (!companyNames.has(q.company)) return `${at}: la empresa "${q.company}" no existe.`;
        if (!isNum(q.limit) || q.limit < 0) return `${at}: "limit" debe ser un número mayor o igual a cero.`;
        if (!Number.isInteger(q.year) || q.year < 2000 || q.year > 2100) return `${at}: "year" no es válido.`;
        if (q.limitCO2 !== undefined && q.limitCO2 !== null && (!isNum(q.limitCO2) || q.limitCO2 < 0)) return `${at}: "limitCO2" no es válido.`;
    }

    for (const [i, m] of (data.imports || []).entries()) {
        const at = `imports[${i}]`;
        if (!m || typeof m !== 'object') return `${at} no es un objeto.`;
        if (!isStr(m.id) || !isStr(m.company) || !isStr(m.type)) return `${at}: faltan "id", "company" o "type".`;
        if (!companyNames.has(m.company)) return `${at}: la empresa "${m.company}" no existe.`;
        if (!['1', '2', '3'].includes(String(m.module))) return `${at}: "module" debe ser 1, 2 o 3.`;
        if (!isNum(m.qty) || m.qty <= 0) return `${at}: "qty" debe ser un número mayor a cero.`;
        if (!isValidISODate(m.orderDate)) return `${at}: "orderDate" debe tener el formato AAAA-MM-DD.`;
        if (!Number.isInteger(m.fiscalYear)) return `${at}: "fiscalYear" no es válido.`;
        if (!opts.v2 && !isStr(m.trackingNumber)) return `${at}: falta "trackingNumber".`;
    }
    return null;
};

// ¿El archivo tiene la forma del estado v2 (guardado actual)?
window.isV2BackupPayload = function(data) {
    return !!data && typeof data === 'object' && !Array.isArray(data) &&
        ['users', 'registrationRequests', 'counters', 'signatureChain'].some(k => data[k] !== undefined);
};

// Valida un respaldo v2: arreglos y objetos como en PERSISTED_KEYS y los mismos límites. Devuelve mensaje o null.
window.validateV2Backup = function(data) {
    for (const k of window.PERSISTED_KEYS) {
        if (data[k] === undefined) return `Falta "${k}" en el respaldo.`;
        if (window.PERSISTED_OBJECT_KEYS.includes(k)) {
            if (!data[k] || typeof data[k] !== 'object' || Array.isArray(data[k])) return `"${k}" debe ser un objeto.`;
        } else {
            if (!Array.isArray(data[k])) return `"${k}" debe ser una lista.`;
            if (data[k].length > window.MAX_DB_RECORDS) return `"${k}" excede el máximo de ${window.MAX_DB_RECORDS} registros.`;
            if (data[k].some(x => !x || typeof x !== 'object' || Array.isArray(x))) return `"${k}" contiene un registro que no es un objeto.`;
        }
    }
    return null;
};

// Usuarios del respaldo: id, usuario y rol válidos; al menos un ing y un jefe activos.
function validateBackupUsers(users) {
    const ids = new Set();
    for (const [i, u] of users.entries()) {
        if (typeof u.id !== 'string' || !u.id || ids.has(u.id)) return `users[${i}]: "id" faltante o repetido.`;
        ids.add(u.id);
        if (typeof u.username !== 'string' || !u.username.trim()) return `users[${i}]: falta "username".`;
        if (typeof u.role !== 'string' || !Object.prototype.hasOwnProperty.call(window.ROLE_LABELS, u.role)) return `users[${i}]: "role" no es válido.`;
    }
    for (const role of ['ing', 'jefe']) {
        if (!users.some(u => u.role === role && u.active !== false)) return `El respaldo debe incluir al menos un usuario activo con rol "${role}".`;
    }
    return null;
}

// Marca las empresas con RTN inválido (no rechaza el archivo) y asegura los años fiscales usados.
function prepareBackupState(st) {
    st.companies.forEach(c => {
        const f = c.rtn ? window.formatRTN(c.rtn) : null;
        if (f) { c.rtn = f; delete c.rtnInvalid; } else c.rtnInvalid = true;
    });
    [...st.quotas.map(q => q.year), ...st.imports.map(i => i.fiscalYear)].forEach(y => {
        if (y !== undefined && y !== null && !st.fiscalYears.some(fy => Number(fy.year) === Number(y))) {
            st.fiscalYears.push({ id: 'fy_' + y, year: Number(y) });
        }
    });
    return st;
}

// Convierte el contenido del archivo en un estado listo para aplicar: { error } o { state, version }.
window.buildStateFromBackup = function(data) {
    if (window.isV2BackupPayload(data)) {
        const error = window.validateV2Backup(data);
        if (error) return { error };
        const dbError = window.validateDatabasePayload({ companies: data.companies, quotas: data.quotas, imports: data.imports }, { v2: true });
        if (dbError) return { error: dbError };
        const userError = validateBackupUsers(data.users);
        if (userError) return { error: userError };
        const st = {};
        window.PERSISTED_KEYS.forEach(k => { st[k] = JSON.parse(JSON.stringify(data[k])); });
        return { state: prepareBackupState(st), version: 2 };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !['companies', 'quotas', 'imports'].every(k => Array.isArray(data[k]))) {
        return { error: 'El respaldo está incompleto: debe incluir las listas "companies", "quotas" e "imports".' };
    }
    const error = window.validateDatabasePayload(data);
    if (error) return { error };
    const cur = window.appState;
    const copy = v => JSON.parse(JSON.stringify(v));
    const v1 = {
        companies: copy(data.companies),
        substances: Array.isArray(data.substances) ? copy(data.substances) : copy(cur.substances),
        fiscalYears: Array.isArray(data.fiscalYears) ? copy(data.fiscalYears) : copy(cur.fiscalYears),
        quotas: copy(data.quotas),
        imports: copy(data.imports),
        auditLogs: Array.isArray(data.auditLogs) ? copy(data.auditLogs) : []
    };
    const migrated = window.migrateV1toV2(v1);
    const st = {};
    window.PERSISTED_KEYS.forEach(k => { st[k] = migrated[k]; });
    return { state: prepareBackupState(st), version: 1 };
};

// Reemplaza el estado, guarda y deja constancia en la bitácora.
window.applyBackupState = function(st, version) {
    // Copia del estado actual por si el respaldo no era el correcto (nunca se toca utoh_state_v1)
    try {
        const prev = {};
        window.PERSISTED_KEYS.forEach(k => { prev[k] = window.appState[k]; });
        localStorage.setItem('utoh_state_v2_before_restore', JSON.stringify(prev));
    } catch (e) { /* sin acceso a localStorage */ }
    window.PERSISTED_KEYS.forEach(k => { window.appState[k] = st[k]; });
    // Cargar un respaldo es un reemplazo explícito: ya se puede guardar aunque la migración automática haya fallado
    window._migrationFailed = false;
    window.logAudit(`Cargó un respaldo JSON (versión ${version === 2 ? 'actual' : 'anterior, migrado'})`, 'Sistema', { kind: 'respaldo' });
    window.savePersistedState();
    // Si la sesión ya no existe en el respaldo, se vuelve a la pantalla de inicio de sesión
    if (!window.currentUser() && typeof window.logout === 'function') window.logout();
    window.renderAll();
};

window.processRealDatabaseUpload = function() {
    if (!window.can(window.currentUser(), 'techTools')) {
        customAlert('Sin permiso', 'Solo Ing. en Sistemas puede cargar un respaldo.', 'warning');
        return;
    }
    const fileInput = document.getElementById('db_file_input');
    if (!fileInput.files || fileInput.files.length === 0) {
        customAlert('Atención', 'Seleccione un archivo .json primero.');
        return;
    }
    const file = fileInput.files[0];
    if (!file.name.toLowerCase().endsWith('.json')) {
        customAlert('Formato no soportado', 'Por ahora solo se pueden cargar archivos .json.');
        return;
    }
    if (file.size > window.MAX_DB_FILE_BYTES) {
        customAlert('Archivo demasiado grande', `El archivo excede el máximo de ${Math.round(window.MAX_DB_FILE_BYTES / 1024 / 1024)} MB.`);
        return;
    }
    const reader = new FileReader();
    reader.onerror = function() {
        customAlert('Error de lectura', 'No se pudo leer el archivo.');
    };
    reader.onload = function(evt) {
        let data;
        try {
            data = JSON.parse(evt.target.result);
        } catch (err) {
            customAlert('Error de formato', 'El archivo no es un JSON válido.');
            return;
        }
        const built = window.buildStateFromBackup(data);
        if (built.error) {
            customAlert('Archivo no válido', built.error);
            return;
        }
        customConfirm('Reemplazar datos', 'Los datos actuales serán reemplazados por los del respaldo. Se guardará una copia del estado actual en este navegador. ¿Continuar?', () => {
            if (!window.can(window.currentUser(), 'techTools')) return;
            window.applyBackupState(built.state, built.version);
            closeImportDBModal();
            fileInput.value = '';
            showToast('Respaldo cargado con éxito');
        }, { danger: true, confirmText: 'Reemplazar' });
    };
    reader.readAsText(file);
};

// Acciones de index.html (modal de carga de respaldo).
window.registrarAccionesSimples(['closeImportDBModal', 'restoreUTOHCatalog', 'processRealDatabaseUpload']);
