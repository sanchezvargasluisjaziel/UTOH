/* Solicitudes de registro de empresa por apartado (spec §6.1 y §6.3). Sin DOM. */

const REG_EXPIRY_MS = 5 * 24 * 60 * 60 * 1000;
const REG_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REG_VALID_MODULES = ['1', '2', '3'];

function regRandomHex(bytes) {
    const arr = new Uint8Array(bytes);
    window.crypto.getRandomValues(arr);
    return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
}

function regNewId(prefix) {
    return prefix + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

function regModuleLabel(m) {
    return (window.MODULE_NAMES && window.MODULE_NAMES[m]) || ('Apartado ' + m);
}

function regPersist() {
    window.savePersistedState();
}

// Crea (sin guardar) una solicitud pendiente para un apartado.
function regBuildRequest(company, module, createdAtIso) {
    const year = new Date(createdAtIso).getUTCFullYear();
    return {
        id: regNewId('rr_'),
        folio: window.nextFolio(window.appState, `SOL-REG-${year}`),
        companyId: company.id,
        module: String(module),
        status: 'pendiente',
        createdAt: createdAtIso,
        expiresAt: new Date(Date.parse(createdAtIso) + REG_EXPIRY_MS).toISOString()
    };
}

function regLogCreated(company, req) {
    window.logAudit(`Solicitó registro de "${company.name}" en "${regModuleLabel(req.module)}" [${req.folio}]`, 'Empresas',
        { companyId: company.id, module: req.module, kind: 'registro' });
}

// Si la empresa no tiene apartados aprobados ni pendientes pasa a sin_registro (usuario inactivo);
// con al menos uno aprobado queda activa. Una empresa en baja no se toca.
window.refreshCompanyRegistrationStatus = function(companyId) {
    const state = window.appState;
    const company = state.companies.find(c => c.id === companyId);
    if (!company || company.status === 'baja') return;
    const user = state.users.find(u => u.role === 'empresa' && u.companyId === companyId);
    const reqs = state.registrationRequests.filter(r => r.companyId === companyId);
    if (reqs.some(r => r.status === 'aprobada')) {
        company.status = 'activa';
        if (user) user.active = true;
    } else if (!reqs.some(r => r.status === 'pendiente')) {
        company.status = 'sin_registro';
        if (user) user.active = false;
    }
};

window.approvedModules = function(companyId) {
    const set = new Set();
    window.appState.registrationRequests.forEach(r => {
        if (r.companyId === companyId && r.status === 'aprobada') set.add(String(r.module));
    });
    return [...set].sort();
};

window.submitRegistration = async function(input) {
    const state = window.appState;
    const d = input || {};
    const name = String(d.name || '').trim().replace(/\s+/g, ' ');
    const email = String(d.email || '').trim().toLowerCase();
    const legalRep = String(d.legalRep || '').trim();
    const phone = String(d.phone || '').trim();
    const address = String(d.address || '').trim();
    const password = String(d.password || '');
    const modules = [...new Set((Array.isArray(d.modules) ? d.modules : []).map(String))].filter(m => REG_VALID_MODULES.includes(m));

    if (!window.hasSecureCrypto()) return { ok: false, error: 'sin_crypto' };

    // Empresa sin registro con el mismo RTN o correo: se reutiliza el mismo registro
    const digits = window.normalizeRTN(d.rtn);
    const reuse = state.companies.find(c => c.status === 'sin_registro' &&
        ((digits && c.rtn && window.normalizeRTN(c.rtn) === digits) || (email && c.email && String(c.email).trim().toLowerCase() === email)));
    // Empresa dada de baja con ese RTN o correo
    const dada = state.companies.find(c => c.status === 'baja' &&
        ((digits && c.rtn && window.normalizeRTN(c.rtn) === digits) || (email && c.email && String(c.email).trim().toLowerCase() === email)));
    if (dada) return { ok: false, error: 'Tu empresa está dada de baja. Comunícate con la UTOH.' };

    const err = window.validateCompanyData({ name, rtn: d.rtn, email, excludeId: reuse ? reuse.id : null });
    if (err) return { ok: false, error: err };
    if (!legalRep) return { ok: false, error: 'El representante legal es obligatorio.' };
    if (!email) return { ok: false, error: 'El correo es obligatorio.' };
    if (!REG_EMAIL_RE.test(email)) return { ok: false, error: 'Escribe un correo con formato válido.' };
    if (!phone) return { ok: false, error: 'El teléfono es obligatorio.' };
    if (!address) return { ok: false, error: 'La dirección es obligatoria.' };
    if (password.length < 8) return { ok: false, error: 'La contraseña debe tener al menos 8 caracteres.' };
    if (modules.length === 0) return { ok: false, error: 'Elige al menos un apartado.' };

    const reuseUser = reuse ? state.users.find(u => u.role === 'empresa' && u.companyId === reuse.id) : null;
    if (state.users.some(u => u !== reuseUser && String(u.email || '').toLowerCase() === email)) {
        return { ok: false, error: `El correo "${email}" ya está registrado.` };
    }

    const salt = regRandomHex(16);
    const passwordHash = await window.hashPassword(password, salt);

    // Tras el await se vuelve a validar y se escribe todo de forma síncrona
    const err2 = window.validateCompanyData({ name, rtn: d.rtn, email, excludeId: reuse ? reuse.id : null });
    if (err2) return { ok: false, error: err2 };
    if (state.users.some(u => u !== reuseUser && String(u.email || '').toLowerCase() === email)) {
        return { ok: false, error: `El correo "${email}" ya está registrado.` };
    }

    const nowIso = new Date().toISOString();
    const fields = { name, rtn: window.formatRTN(d.rtn), legalRep, email, phone, address };
    let company = reuse;
    if (company) {
        Object.assign(company, fields, { status: 'pendiente' });
    } else {
        company = { id: regNewId('comp_'), ...fields, status: 'pendiente', createdAt: nowIso };
        state.companies.push(company);
    }
    const taken = state.users.filter(u => u !== reuseUser).map(u => u.username);
    const username = window.companyUsername(name, taken);
    if (reuseUser) {
        Object.assign(reuseUser, { username, email, salt, passwordHash, active: false });
    } else {
        state.users.push({ id: 'u_' + company.id, username, email, passwordHash, salt, role: 'empresa', companyId: company.id, active: false, createdAt: nowIso });
    }

    const requests = [];
    modules.forEach(m => {
        const busy = state.registrationRequests.some(r => r.companyId === company.id && r.module === m && (r.status === 'pendiente' || r.status === 'aprobada'));
        if (busy) return;
        const req = regBuildRequest(company, m, nowIso);
        state.registrationRequests.push(req);
        requests.push(req);
        regLogCreated(company, req);
    });
    regPersist();
    return { ok: true, company, requests };
};

// Solicitud de un apartado adicional desde el portal de la empresa en sesión.
window.requestAdditionalModule = function(companyId, module) {
    const state = window.appState;
    const user = window.currentUser();
    if (!user || user.role !== 'empresa' || user.companyId !== companyId) return { ok: false, error: 'No tienes permiso para esta acción.' };
    const company = state.companies.find(c => c.id === companyId);
    if (!company || company.status === 'baja') return { ok: false, error: 'La empresa no puede solicitar apartados.' };
    const m = String(module);
    if (!REG_VALID_MODULES.includes(m)) return { ok: false, error: 'Apartado no válido.' };
    if (state.registrationRequests.some(r => r.companyId === companyId && r.module === m && r.status === 'aprobada')) {
        return { ok: false, error: 'Tu empresa ya tiene aprobado este apartado.' };
    }
    if (state.registrationRequests.some(r => r.companyId === companyId && r.module === m && r.status === 'pendiente')) {
        return { ok: false, error: 'Ya tienes una solicitud pendiente para este apartado.' };
    }
    const req = regBuildRequest(company, m, new Date().toISOString());
    state.registrationRequests.push(req);
    regLogCreated(company, req);
    regPersist();
    return { ok: true, request: req };
};

window.resolveRegistration = async function(requestId, decision, reason) {
    const state = window.appState;
    const req = state.registrationRequests.find(r => r.id === requestId);
    if (!req) return { ok: false, error: 'No se encontró la solicitud.' };
    const user = window.currentUser();
    if (!window.can(user, 'decide', req.module)) return { ok: false, error: 'No tienes permiso para resolver esta solicitud.' };
    if (decision !== 'aprobada' && decision !== 'rechazada') return { ok: false, error: 'Decisión no válida.' };
    if (req._resolving) return { ok: false, error: 'La solicitud ya se está resolviendo.' };
    if (req.status !== 'pendiente') return { ok: false, error: 'La solicitud ya no está pendiente.' };
    if (Date.parse(req.expiresAt) <= Date.now()) return { ok: false, error: 'La solicitud ya venció.' };
    const cleanReason = String(reason === undefined || reason === null ? '' : reason).trim();
    if (!cleanReason) return { ok: false, error: 'El motivo es obligatorio.' };

    // Marca no enumerable: no se guarda con el estado
    Object.defineProperty(req, '_resolving', { value: true, configurable: true, enumerable: false, writable: true });
    try {
        const at = new Date().toISOString();
        let sig;
        try {
            // Revalidación dentro del trabajo de firma: si ya no procede, la cadena no avanza
            sig = await window.signRecord({ folio: req.folio, requestId: req.id, decision, reason: cleanReason, username: user.username, timestamp: at }, () => {
                if (req.status !== 'pendiente') return 'La solicitud ya no está pendiente.';
                if (Date.parse(req.expiresAt) <= Date.now()) return 'La solicitud ya venció.';
                return null;
            });
        } catch (e) {
            if (e && e.precheck) return { ok: false, error: e.message };
            return { ok: false, error: e && e.message === 'sin_crypto' ? 'sin_crypto' : 'No se pudo firmar la resolución.' };
        }
        // Sin más await: resolución, estado y guardado en el mismo tramo síncrono
        req.resolution = { folio: req.folio, requestId: req.id, decision, reason: cleanReason, by: user.username, at, signature: sig.signature, prev: sig.prev, short: sig.short };
        req.status = decision;
        window.refreshCompanyRegistrationStatus(req.companyId);
        const company = state.companies.find(c => c.id === req.companyId);
        window.logAudit(`${decision === 'aprobada' ? 'Aprobó' : 'Rechazó'} la solicitud de registro [${req.folio}] de "${company ? company.name : ''}" en "${regModuleLabel(req.module)}". Motivo: ${cleanReason}. Firma ${sig.short}`,
            'Empresas', { companyId: req.companyId, module: req.module, kind: 'resolucion' });
        regPersist();
        return { ok: true, request: req };
    } finally {
        delete req._resolving;
    }
};

// Vence las solicitudes pendientes cuyo plazo terminó. Barata e idempotente; guarda solo si cambió algo.
window.expireRegistrationRequests = function(nowMs = Date.now()) {
    const state = window.appState;
    const touched = new Set();
    let count = 0;
    state.registrationRequests.forEach(r => {
        if (r.status !== 'pendiente' || r._resolving) return;
        const exp = Date.parse(r.expiresAt);
        if (isNaN(exp) || exp > nowMs) return;
        r.status = 'vencida';
        count++;
        touched.add(r.companyId);
        const company = state.companies.find(c => c.id === r.companyId);
        window.logAudit(`Venció la solicitud de registro [${r.folio}] de "${company ? company.name : ''}" en "${regModuleLabel(r.module)}" (5 días sin resolución)`,
            'Empresas', { companyId: r.companyId, module: r.module, kind: 'vencimiento', user: 'Sistema' });
    });
    if (count > 0) {
        touched.forEach(id => window.refreshCompanyRegistrationStatus(id));
        regPersist();
    }
    return count;
};

// La empresa cancela una solicitud suya pendiente.
window.cancelRegistrationRequest = function(requestId) {
    const state = window.appState;
    const req = state.registrationRequests.find(r => r.id === requestId);
    if (!req) return { ok: false, error: 'No se encontró la solicitud.' };
    const user = window.currentUser();
    if (!user || user.role !== 'empresa' || user.companyId !== req.companyId) return { ok: false, error: 'No tienes permiso para esta acción.' };
    if (req.status !== 'pendiente' || req._resolving) return { ok: false, error: 'Solo se puede cancelar una solicitud pendiente.' };
    req.status = 'cancelada';
    const company = state.companies.find(c => c.id === req.companyId);
    window.logAudit(`Canceló la solicitud de registro [${req.folio}] en "${regModuleLabel(req.module)}"`,
        'Empresas', { companyId: req.companyId, module: req.module, kind: 'cancelacion' });
    window.refreshCompanyRegistrationStatus(req.companyId);
    regPersist();
    return { ok: true, request: req, company };
};

// Solicitudes pendientes que le toca atender al usuario (registro + importaciones del apartado).
window.pendingRequestsCount = function(user) {
    if (!user) return 0;
    const state = window.appState;
    let scope = null;
    if (user.role === 'jefe') scope = null;
    else if (window.ROLE_MODULE && window.ROLE_MODULE[user.role]) scope = window.ROLE_MODULE[user.role];
    else return 0;
    const inScope = x => scope === null || String(x.module) === scope;
    const regs = state.registrationRequests.filter(r => r.status === 'pendiente' && inScope(r)).length;
    const imps = (state.imports || []).filter(i => i.status === 'pendiente' && inScope(i)).length;
    return regs + imps;
};

// =========================================================================
// Solicitudes de importación (spec §6.4)
// =========================================================================

// Vigencia informativa (Art. 26 c): llegada (o fecha de orden) + 30 días; en el apartado 1 no pasa del 31/12 del AF.
window.authorizationValidity = function(imp) {
    const base = String(imp.arrivalDate || imp.orderDate || '');
    const t = Date.parse(base + 'T00:00:00Z');
    if (isNaN(t)) return '';
    let out = new Date(t + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (String(imp.module) === '1') {
        const cap = `${Number(imp.fiscalYear) || window.calculateFiscalYear(imp.orderDate)}-12-31`;
        if (out > cap) out = cap;
    }
    return out;
};

// Valida y limpia los campos del apartado 3; devuelve { fields } o { error }.
function validateEquipmentFields(d, productDescription) {
    const txt = v => String(v === undefined || v === null ? '' : v).trim();
    const condition = txt(d.condition);
    const itemKind = txt(d.itemKind);
    const brand = txt(d.brand);
    const origin = txt(d.origin);
    const gasId = txt(d.gasSubstanceId);
    if (!['nuevo', 'usado'].includes(condition)) return { error: 'Indica si el equipo es nuevo o usado.' };
    if (!['equipo', 'parte'].includes(itemKind)) return { error: 'Indica si es un equipo completo o una parte o repuesto.' };
    if (!brand) return { error: 'La marca o fabricante es obligatoria.' };
    if (brand.length > 100) return { error: 'La marca o fabricante no puede exceder 100 caracteres.' };
    if (!origin) return { error: 'El país de origen es obligatorio.' };
    if (origin.length > 100) return { error: 'El país de origen no puede exceder 100 caracteres.' };
    if (!gasId) return { error: 'Selecciona el gas que contiene el equipo.' };
    let gasLabel;
    if (gasId === 'otro') {
        gasLabel = txt(d.gasLabel);
        if (!gasLabel) return { error: 'Escribe el gas (o "Sin gas").' };
        if (gasLabel.length > 100) return { error: 'El gas no puede exceder 100 caracteres.' };
    } else {
        const sub = window.appState.substances.find(s => s.id === gasId && s.active !== false && ['1', '2'].includes(String(s.module)));
        if (!sub) return { error: 'Selecciona un gas válido de la lista.' };
        gasLabel = sub.name;
    }
    let gasChargeKg = null;
    if (d.gasChargeKg !== undefined && d.gasChargeKg !== null && txt(d.gasChargeKg) !== '') {
        gasChargeKg = Number(d.gasChargeKg);
        if (!isFinite(gasChargeKg) || gasChargeKg <= 0 || gasChargeKg > 10000) return { error: 'La carga de gas debe ser mayor a 0 y no exceder 10,000 kg.' };
    }
    const rule = window.checkUsedEquipmentRule({ condition, gasSubstanceId: gasId });
    if (rule) return { error: rule };
    return { fields: { condition, itemKind, brand, origin, gasSubstanceId: gasId, gasLabel, gasChargeKg, productDescription } };
}

window.submitImportRequest = function(data) {
    const state = window.appState;
    const d = data || {};
    const user = window.currentUser();
    if (!user || user.role !== 'empresa') return { ok: false, error: 'Solo las empresas pueden solicitar importaciones.' };
    const company = state.companies.find(c => c.id === user.companyId);
    if (!company || company.status !== 'activa') return { ok: false, error: 'Tu empresa no está activa.' };
    const mod = String(d.module);
    if (!REG_VALID_MODULES.includes(mod) || !window.approvedModules(company.id).includes(mod)) {
        return { ok: false, error: 'Tu empresa no tiene aprobado este apartado.' };
    }
    const qty = Number(d.qty);
    const productDescription = String(d.productDescription === undefined || d.productDescription === null ? '' : d.productDescription).trim();
    const error = window.validateImportData({
        mod, company: company.name, substance: d.substance, orderDate: d.orderDate, arrivalDate: d.arrivalDate, qty,
        description: mod === '3' ? productDescription : undefined
    });
    if (error) return { ok: false, error };
    let equipment = null;
    if (mod === '3') {
        const r = validateEquipmentFields(d, productDescription);
        if (r.error) return { ok: false, error: r.error };
        equipment = r.fields;
    }

    const fiscalYear = window.calculateFiscalYear(d.orderDate);
    if (!state.fiscalYears.some(y => Number(y.year) === fiscalYear)) {
        state.fiscalYears.push({ id: 'fy_' + Date.now(), year: fiscalYear });
    }
    // Campos propios del apartado 3 (lista blanca, ya validados)
    const extra = {};
    if (mod === '3') Object.assign(extra, equipment);
    const nowIso = new Date().toISOString();
    const requestFolio = window.nextFolio(state, `SOL-IMP-${fiscalYear}-M${mod}`);
    const label = window.currentUserLabel();
    const imp = {
        ...extra,
        id: regNewId('imp_'),
        module: mod,
        company: company.name,
        companyId: company.id,
        type: d.substance,
        tariff: d.tariff,
        qty: mod === '3' ? parseInt(qty, 10) : qty,
        orderDate: d.orderDate,
        arrivalDate: d.arrivalDate || '',
        fiscalYear,
        productDescription: mod === '3' ? productDescription : '',
        contained: mod === '3' ? equipment.gasLabel : undefined,
        regStatus: mod === '3' ? window.regulatedLabel(equipment) : undefined,
        status: 'pendiente',
        requestFolio,
        requestedBy: label,
        requestedAt: nowIso,
        registeredBy: label,
        registeredAt: nowIso
    };
    state.imports.unshift(imp);
    window.logAudit(`Solicitó importación [${requestFolio}] en "${window.moduleName(mod)}": ${imp.qty} ${mod === '3' ? 'Unidades' : 'Ton'} de ${imp.type} para ${company.name} (AF ${fiscalYear})`,
        window.moduleName(mod), { companyId: company.id, module: mod, kind: 'solicitud' });
    regPersist();
    return { ok: true, imp };
};

// Revalida contra lo aprobado (sin descontar pendientes) excluyendo la propia solicitud.
function validateForApproval(imp) {
    return window.validateImportData({
        mod: imp.module, company: imp.company, substance: imp.type, orderDate: imp.orderDate, arrivalDate: imp.arrivalDate,
        qty: parseFloat(imp.qty), description: String(imp.module) === '3' ? imp.productDescription : undefined,
        excludeId: imp.id, checkPending: false
    });
}

function cleanText(v) { return String(v === undefined || v === null ? '' : v).trim(); }

window.resolveImportRequest = async function(impId, decision, reason) {
    const state = window.appState;
    const imp = state.imports.find(i => i.id === impId);
    if (!imp) return { ok: false, error: 'No se encontró la solicitud.' };
    const user = window.currentUser();
    if (!window.can(user, 'decide', imp.module)) return { ok: false, error: 'No tienes permiso para resolver esta solicitud.' };
    if (decision !== 'aprobada' && decision !== 'rechazada') return { ok: false, error: 'Decisión no válida.' };
    if (imp._resolving) return { ok: false, error: 'La solicitud ya se está resolviendo.' };
    if (imp.status !== 'pendiente') return { ok: false, error: 'La solicitud ya no está pendiente.' };
    const cleanReason = cleanText(reason);
    if (!cleanReason) return { ok: false, error: 'El motivo es obligatorio.' };
    if (decision === 'aprobada') {
        const err = validateForApproval(imp);
        if (err) return { ok: false, error: err };
    }

    // Marca no enumerable: no se guarda con el estado
    Object.defineProperty(imp, '_resolving', { value: true, configurable: true, enumerable: false, writable: true });
    try {
        const at = new Date().toISOString();
        let sig;
        try {
            // Revalidación (estado y cuota) dentro del trabajo de firma: si falla, la cadena no avanza
            sig = await window.signRecord({ folio: imp.requestFolio, requestId: imp.id, decision, reason: cleanReason, username: user.username, timestamp: at }, () => {
                if (imp.status !== 'pendiente') return 'La solicitud ya no está pendiente.';
                return decision === 'aprobada' ? validateForApproval(imp) : null;
            });
        } catch (e) {
            if (e && e.precheck) return { ok: false, error: e.message };
            return { ok: false, error: e && e.message === 'sin_crypto' ? 'sin_crypto' : 'No se pudo firmar la resolución.' };
        }
        // Sin más await: se escribe todo en el mismo tramo síncrono
        if (decision === 'aprobada') {
            imp.trackingNumber = window.generateTrackingFolio(imp.fiscalYear, imp.module);
            imp.authCode = window.generateAuthHash();
            imp.validUntil = window.authorizationValidity(imp);
            imp.deliveredToAdmin = true;
            imp.deliveredToCompany = true;
        }
        imp.resolution = { folio: imp.requestFolio, requestId: imp.id, decision, reason: cleanReason, by: user.username, at, signature: sig.signature, prev: sig.prev, short: sig.short };
        imp.status = decision;
        window.logAudit(`${decision === 'aprobada' ? 'Aprobó' : 'Rechazó'} la solicitud de importación [${imp.requestFolio}] de "${imp.company}" en "${window.moduleName(imp.module)}"${imp.trackingNumber ? ` (folio ${imp.trackingNumber})` : ''}. Motivo: ${cleanReason}. Firma ${sig.short}`,
            window.moduleName(imp.module), { companyId: imp.companyId, module: imp.module, kind: 'resolucion' });
        regPersist();
        return { ok: true, imp };
    } finally {
        delete imp._resolving;
    }
};

// La empresa cancela una solicitud suya pendiente.
window.cancelImportRequest = function(impId) {
    const imp = window.appState.imports.find(i => i.id === impId);
    if (!imp) return { ok: false, error: 'No se encontró la solicitud.' };
    const user = window.currentUser();
    if (!user || user.role !== 'empresa' || user.companyId !== imp.companyId) return { ok: false, error: 'No tienes permiso para esta acción.' };
    if (imp.status !== 'pendiente' || imp._resolving) return { ok: false, error: 'Solo se puede cancelar una solicitud pendiente.' };
    imp.status = 'cancelada';
    window.logAudit(`Canceló la solicitud de importación [${imp.requestFolio}] en "${window.moduleName(imp.module)}"`,
        window.moduleName(imp.module), { companyId: imp.companyId, module: imp.module, kind: 'cancelacion' });
    regPersist();
    return { ok: true, imp };
};

// El Jefe anula una importación aprobada (baja lógica con motivo y firma).
window.annulImport = async function(impId, reason) {
    const imp = window.appState.imports.find(i => i.id === impId);
    if (!imp) return { ok: false, error: 'No se encontró la importación.' };
    const user = window.currentUser();
    if (!window.can(user, 'annul', imp.module)) return { ok: false, error: 'No tienes permiso para anular.' };
    if (imp._resolving) return { ok: false, error: 'La importación ya se está resolviendo.' };
    if (imp.status !== 'aprobada') return { ok: false, error: 'Solo se puede anular una importación aprobada.' };
    const cleanReason = cleanText(reason);
    if (!cleanReason) return { ok: false, error: 'El motivo es obligatorio.' };

    Object.defineProperty(imp, '_resolving', { value: true, configurable: true, enumerable: false, writable: true });
    try {
        const at = new Date().toISOString();
        let sig;
        try {
            sig = await window.signRecord({ folio: imp.requestFolio, requestId: imp.id, decision: 'anulada', reason: cleanReason, username: user.username, timestamp: at },
                () => (imp.status !== 'aprobada' ? 'Solo se puede anular una importación aprobada.' : null));
        } catch (e) {
            if (e && e.precheck) return { ok: false, error: e.message };
            return { ok: false, error: e && e.message === 'sin_crypto' ? 'sin_crypto' : 'No se pudo firmar la anulación.' };
        }
        imp.anulacion = { folio: imp.requestFolio, requestId: imp.id, decision: 'anulada', reason: cleanReason, by: user.username, at, signature: sig.signature, prev: sig.prev, short: sig.short };
        imp.status = 'anulada';
        window.logAudit(`Anuló la importación [${imp.trackingNumber || imp.requestFolio}] de "${imp.company}" en "${window.moduleName(imp.module)}". Motivo: ${cleanReason}. Firma ${sig.short}`,
            window.moduleName(imp.module), { companyId: imp.companyId, module: imp.module, kind: 'anulacion' });
        regPersist();
        return { ok: true, imp };
    } finally {
        delete imp._resolving;
    }
};
