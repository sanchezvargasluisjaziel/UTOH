/* Guardado de cuotas y asignaciones, y bajas lógicas (sincronización con el estado). */

// =========================================================================
// 9. GUARDADO DE CUOTAS Y ASIGNACIONES
// =========================================================================
// Las empresas ya no se dan de alta aquí: se registran solas desde el login (solicitud de registro).
window.saveQuotaToDB = function(company, substance, limit, year, limitCO2 = null) {
    if (!window.can(window.currentUser(), 'editQuotas', '1')) {
        customAlert('Sin permiso', 'Tu rol no puede asignar cuotas.', 'warning');
        return false;
    }
    const error = validateQuotaData({ company, substance, year, limit, limitCO2 });
    if (error) {
        customAlert('No se pudo guardar la cuota', error);
        return false;
    }
    const compObj = window.appState.companies.find(c => c.name === company);
    const subObj = window.appState.substances.find(x => x.name === substance && String(x.module) === '1');
    if (!window.isActive(compObj) || !window.isActive(subObj)) {
        customAlert('No se pudo guardar la cuota', 'La empresa o la sustancia están dadas de baja. Reactívelas primero.');
        return false;
    }
    const existing = window.appState.quotas.find(q => q.company === company && q.substance === substance && Number(q.year) === Number(year));
    if (existing && !window.isActive(existing)) {
        customAlert('No se pudo guardar la cuota', 'Ya existe una cuota dada de baja para esa empresa, sustancia y año. Reactívela en lugar de crear otra.');
        return false;
    }
    if (existing) {
        existing.limit = Number(limit);
        existing.limitCO2 = limitCO2;
        logAudit(`Actualizó cuota de ${company} (${substance}) a ${limit} Ton en AF ${year}`, 'Asignación de Cuota', { companyId: compObj.id, module: '1', kind: 'cuota' });
    } else {
        window.appState.quotas.push({
            id: 'q_' + Date.now(),
            company,
            substance,
            limit: Number(limit),
            limitCO2: limitCO2,
            year: Number(year)
        });
        logAudit(`Asignó nueva cuota a ${company}: ${limit} Ton de ${substance} (AF ${year})`, 'Asignación de Cuota', { companyId: compObj.id, module: '1', kind: 'cuota' });
    }
    showToast(`Cuota guardada para ${company}`);
    window.renderAll();
    return true;
};

// Asigna una empresa a un apartado sin cuota o de equipos con una sustancia/equipo.
// Es permanente y solo informativa: no limita las importaciones de ese apartado.
window.saveAssignmentToDB = function(company, module, substance) {
    if (!window.can(window.currentUser(), 'editQuotas', String(module))) {
        customAlert('Sin permiso', 'Tu rol no puede asignar en ese apartado.', 'warning');
        return false;
    }
    const error = validateAssignmentData({ company, module, substance });
    if (error) {
        customAlert('No se pudo asignar', error);
        return false;
    }
    const comp = window.appState.companies.find(c => c.name === company);
    if (!Array.isArray(comp.assignments)) comp.assignments = [];
    comp.assignments.push({ module: String(module), substance });
    logAudit(`Asignó a ${company} en "${moduleName(module)}": ${substance}`, 'Asignación de Cuota', { companyId: comp.id, module: String(module), kind: 'asignacion' });
    showToast(`${company} asignada a "${moduleName(module)}"`);
    window.renderAll();
    return true;
};

// =========================================================================
// BAJAS LÓGICAS (spec §6.6): nada se borra; sin DOM
// =========================================================================
const BAJA_KINDS = ['company', 'substance', 'quota', 'assignment'];

// Clave de una asignación: empresa|apartado|sustancia.
window.assignmentKey = function(company, assignment) {
    return `${company.id}|${assignment.module}|${assignment.substance}`;
};

function dbPersist() {
    window.savePersistedState();
}

function bajaText(v) {
    return String(v === undefined || v === null ? '' : v).trim();
}

// Resuelve el objeto a dar de baja o reactivar: { obj, company?, module?, label }.
function bajaTarget(kind, id) {
    const state = window.appState;
    if (kind === 'company') {
        const obj = state.companies.find(c => c.id === id);
        return obj ? { obj, company: obj, label: `la empresa "${obj.name}"` } : null;
    }
    if (kind === 'substance') {
        const obj = state.substances.find(s => s.id === id);
        return obj ? { obj, module: String(obj.module), label: `"${obj.name}" (${window.moduleName(obj.module)})` } : null;
    }
    if (kind === 'quota') {
        const obj = state.quotas.find(q => q.id === id);
        if (!obj) return null;
        const company = state.companies.find(c => c.name === obj.company);
        return { obj, company, module: '1', label: `la cuota de ${obj.company} (${obj.substance}, AF ${obj.year})` };
    }
    if (kind === 'assignment') {
        const [companyId, module, ...rest] = String(id).split('|');
        const substance = rest.join('|');
        const company = state.companies.find(c => c.id === companyId);
        const obj = company && (company.assignments || []).find(a => String(a.module) === module && a.substance === substance);
        return obj ? { obj, company, module, label: `la asignación de ${company.name} (${substance}, ${window.moduleName(module)})` } : null;
    }
    return null;
}

function bajaCapability(kind, t) {
    const user = window.currentUser();
    if (kind === 'company') return window.can(user, 'editCompanies');
    if (kind === 'substance') return window.can(user, 'editCatalog', t.module);
    return window.can(user, 'editQuotas', t.module);
}

// Motivo por el que no se puede dar de baja (null si se puede). Sirve para avisar antes de pedir el motivo.
window.deactivationBlocker = function(kind, id) {
    const state = window.appState;
    const t = bajaTarget(kind, id);
    if (!t) return 'No se encontró el registro.';
    if (kind === 'quota') {
        const bal = window.getQuotaBalance(t.obj.company, t.obj.substance, t.obj.year);
        if (bal.usedTM > 0) return `${t.obj.company} ya importó ${window.fmtNum(bal.usedTM)} TM de ${t.obj.substance} en el AF ${t.obj.year}. Anule primero esas importaciones.`;
        if (bal.pendingTM > 0) return `${t.obj.company} tiene ${window.fmtNum(bal.pendingTM)} TM de ${t.obj.substance} en solicitudes pendientes en el AF ${t.obj.year}. Deben resolverse primero.`;
    }
    if (kind === 'substance') {
        const n = state.imports.filter(i => i.status === 'pendiente' && i.type === t.obj.name && String(i.module) === t.module).length;
        if (n > 0) return `"${t.obj.name}" tiene ${n} solicitud(es) de importación pendientes. Deben resolverse primero.`;
    }
    if (kind === 'company') {
        const busy = state.registrationRequests.some(r => r.companyId === t.obj.id && r._resolving) ||
            state.imports.some(i => i._resolving && (i.companyId === t.obj.id || i.company === t.obj.name));
        if (busy) return 'Hay una solicitud de la empresa resolviéndose en este momento. Intente de nuevo.';
    }
    return null;
};

function bajaAudit(verb, t, kind, reason, extra = '') {
    const meta = { kind: verb === 'Dio de baja' ? 'baja' : 'reactivacion' };
    if (t.company) meta.companyId = t.company.id;
    if (t.module) meta.module = t.module;
    const area = kind === 'company' ? 'Empresas' : kind === 'substance' ? 'Catálogo' : 'Asignación de Cuota';
    window.logAudit(`${verb} ${t.label}. Motivo: ${reason}${extra}`, area, meta);
}

// Da de baja de forma lógica. Empresa: firmada y asíncrona; el resto responde de inmediato.
window.deactivateEntity = async function(kind, id, reason) {
    if (!BAJA_KINDS.includes(kind)) return { ok: false, error: 'Tipo no válido.' };
    const t = bajaTarget(kind, id);
    if (!t) return { ok: false, error: 'No se encontró el registro.' };
    const user = window.currentUser();
    if (!user || !bajaCapability(kind, t)) return { ok: false, error: 'No tienes permiso para esta acción.' };
    const clean = bajaText(reason);
    if (!clean) return { ok: false, error: 'El motivo es obligatorio.' };
    if (!window.isActive(t.obj)) return { ok: false, error: 'Ya está dado de baja.' };
    const blocker = window.deactivationBlocker(kind, id);
    if (blocker) return { ok: false, error: blocker };
    const at = new Date().toISOString();

    if (kind !== 'company') {
        t.obj.active = false;
        t.obj.baja = { at, by: user.username, reason: clean };
        bajaAudit('Dio de baja', t, kind, clean);
        dbPersist();
        return { ok: true };
    }

    const company = t.obj;
    if (company._baja) return { ok: false, error: 'La empresa ya se está procesando.' };
    Object.defineProperty(company, '_baja', { value: true, configurable: true, enumerable: false, writable: true });
    try {
        let sig;
        try {
            // Revalidación dentro del trabajo de firma: si ya no procede, la cadena no avanza
            sig = await window.signRecord({ folio: company.rtn || company.id, requestId: company.id, decision: 'baja', reason: clean, username: user.username, timestamp: at }, () => {
                if (company.status === 'baja') return 'Ya está dado de baja.';
                return window.deactivationBlocker('company', id) || null;
            });
        } catch (e) {
            if (e && e.precheck) return { ok: false, error: e.message };
            return { ok: false, error: e && e.message === 'sin_crypto' ? 'sin_crypto' : 'No se pudo firmar la baja.' };
        }
        // Sin más await: todo el cambio y el guardado en el mismo tramo síncrono
        const state = window.appState;
        if (!Array.isArray(company.bajaHistory)) company.bajaHistory = [];
        company.bajaHistory.push({ folio: company.rtn || company.id, requestId: company.id, decision: 'baja', reason: clean, by: user.username, at, signature: sig.signature, prev: sig.prev, short: sig.short });
        company.status = 'baja';
        company.baja = { at, by: user.username, reason: clean };
        state.users.forEach(u => { if (u.role === 'empresa' && u.companyId === company.id) u.active = false; });
        const note = { by: user.username, at, reason: 'Empresa dada de baja' };
        state.registrationRequests.forEach(r => {
            if (r.companyId === company.id && r.status === 'pendiente') { r.status = 'cancelada'; r.cancelacion = { ...note }; }
        });
        state.imports.forEach(i => {
            if (i.status === 'pendiente' && (i.companyId === company.id || (!i.companyId && i.company === company.name))) {
                i.status = 'cancelada';
                i.cancelacion = { ...note };
            }
        });
        if (state.selectedPortalCompany === company.name) state.selectedPortalCompany = null;
        bajaAudit('Dio de baja', t, kind, clean, `. Firma ${sig.short}`);
        dbPersist();
        return { ok: true, company };
    } finally {
        delete company._baja;
    }
};

// Reactiva lo dado de baja (motivo obligatorio). La baja anterior queda en bajaHistory.
window.reactivateEntity = async function(kind, id, reason) {
    if (!BAJA_KINDS.includes(kind)) return { ok: false, error: 'Tipo no válido.' };
    const t = bajaTarget(kind, id);
    if (!t) return { ok: false, error: 'No se encontró el registro.' };
    const user = window.currentUser();
    if (!user || !bajaCapability(kind, t)) return { ok: false, error: 'No tienes permiso para esta acción.' };
    const clean = bajaText(reason);
    if (!clean) return { ok: false, error: 'El motivo es obligatorio.' };
    if (window.isActive(t.obj)) return { ok: false, error: 'No está dado de baja.' };
    const at = new Date().toISOString();

    if (kind !== 'company') {
        if (!Array.isArray(t.obj.bajaHistory)) t.obj.bajaHistory = [];
        if (t.obj.baja) t.obj.bajaHistory.push({ ...t.obj.baja, reactivatedAt: at, reactivatedBy: user.username, reactivationReason: clean });
        delete t.obj.baja;
        t.obj.active = true;
        bajaAudit('Reactivó', t, kind, clean);
        dbPersist();
        return { ok: true };
    }

    const company = t.obj;
    if (company._baja) return { ok: false, error: 'La empresa ya se está procesando.' };
    Object.defineProperty(company, '_baja', { value: true, configurable: true, enumerable: false, writable: true });
    try {
        let sig;
        try {
            sig = await window.signRecord({ folio: company.rtn || company.id, requestId: company.id, decision: 'reactivacion', reason: clean, username: user.username, timestamp: at },
                () => (company.status !== 'baja' ? 'No está dado de baja.' : null));
        } catch (e) {
            if (e && e.precheck) return { ok: false, error: e.message };
            return { ok: false, error: e && e.message === 'sin_crypto' ? 'sin_crypto' : 'No se pudo firmar la reactivación.' };
        }
        if (!Array.isArray(company.bajaHistory)) company.bajaHistory = [];
        company.bajaHistory.push({ folio: company.rtn || company.id, requestId: company.id, decision: 'reactivacion', reason: clean, by: user.username, at, signature: sig.signature, prev: sig.prev, short: sig.short });
        delete company.baja;
        // activa si tiene un apartado aprobado; si no, sin_registro (refresh no toca empresas en baja)
        company.status = 'sin_registro';
        window.refreshCompanyRegistrationStatus(company.id);
        bajaAudit('Reactivó', t, kind, clean, `. Firma ${sig.short}`);
        dbPersist();
        return { ok: true, company };
    } finally {
        delete company._baja;
    }
};

// Edita los datos de una empresa (solo Jefe). Si cambia el nombre, se actualizan sus cuotas e importaciones.
window.updateCompany = function(id, fields) {
    const state = window.appState;
    const c = state.companies.find(x => x.id === id);
    if (!c) return { ok: false, error: 'No se encontró la empresa.' };
    if (!window.can(window.currentUser(), 'editCompanies')) return { ok: false, error: 'No tienes permiso para esta acción.' };
    const f = fields || {};
    const name = bajaText(f.name === undefined ? c.name : f.name).replace(/\s+/g, ' ');
    const rtn = bajaText(f.rtn === undefined ? c.rtn : f.rtn);
    const email = bajaText(f.email === undefined ? c.email : f.email).toLowerCase();
    const err = window.validateCompanyData({ name, rtn, email, excludeId: c.id });
    if (err) return { ok: false, error: err };
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Escribe un correo con formato válido.' };
    const user = state.users.find(u => u.role === 'empresa' && u.companyId === c.id);
    if (email && state.users.some(u => u !== user && String(u.email || '').toLowerCase() === email)) {
        return { ok: false, error: `El correo "${email}" ya está registrado.` };
    }
    const oldName = c.name;
    c.name = name;
    c.rtn = window.formatRTN(rtn);
    delete c.rtnInvalid;
    ['legalRep', 'phone', 'address'].forEach(k => { if (f[k] !== undefined) c[k] = bajaText(f[k]); });
    if (f.email !== undefined) {
        c.email = email;
        if (user && email) user.email = email;
    }
    if (oldName !== name) {
        state.quotas.forEach(q => { if (q.company === oldName) q.company = name; });
        state.imports.forEach(i => { if (i.company === oldName) i.company = name; });
        if (state.selectedPortalCompany === oldName) state.selectedPortalCompany = name;
    }
    const renamed = oldName !== name ? `Cambió el nombre de "${oldName}" a "${name}". ` : '';
    window.logAudit(`${renamed}Editó empresa "${name}" (RTN ${c.rtn})`, 'Empresas', { companyId: c.id, kind: 'edicion' });
    dbPersist();
    return { ok: true, company: c };
};
