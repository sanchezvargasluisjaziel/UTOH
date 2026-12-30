/* Capa de datos del modo demostración: todo vive en el navegador (appState + localStorage/sessionStorage).
   Aquí están, sin cambiar su lógica, las operaciones que antes estaban repartidas en services/, core/ y las vistas.
   Cada operación pública devuelve una promesa con la misma forma de resultado que tenía; la parte síncrona
   de cada una se ejecuta al llamarla, igual que antes.
   Los ayudantes bajaTarget, bajaText y bajaCapability siguen en services/db.js (los comparte deactivationBlocker). */
(function () {
    const ops = {};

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
            if (!window.admiteDecimales(gasChargeKg, 5)) return { error: 'La carga de gas admite máximo 5 decimales.' };
        }
        const rule = window.checkUsedEquipmentRule({ condition, gasSubstanceId: gasId });
        if (rule) return { error: rule };
        return { fields: { condition, itemKind, brand, origin, gasSubstanceId: gasId, gasLabel, gasChargeKg, productDescription } };
    }

    // Revalida contra lo aprobado (sin descontar pendientes) excluyendo la propia solicitud.
    function validateForApproval(imp) {
        return window.validateImportData({
            mod: imp.module, company: imp.company, substance: imp.type, orderDate: imp.orderDate, arrivalDate: imp.arrivalDate,
            qty: parseFloat(imp.qty), description: String(imp.module) === '3' ? imp.productDescription : undefined,
            excludeId: imp.id, checkPending: false
        });
    }

    const F = () => window.formularioImportacion;

    // Mensaje del primer documento que no cumple las reglas de la API, o null.
    async function revisarDocumentosDemo(documentos, yaTiene) {
        for (let i = 0; i < documentos.length; i++) {
            const error = await F().revisarArchivo(documentos[i].archivo, yaTiene + i);
            if (error) return error;
        }
        return null;
    }

    // La demostración no guarda el archivo: solo su nombre, tipo y tamaño.
    function metadatosDe(d) {
        return { id: regNewId('doc_'), tipo: d.tipo, nombre: F().nombreDe(d.archivo), mime: F().mimeDe(d.archivo), tamano: d.archivo.size, creadoEn: new Date().toISOString() };
    }

    // Motivo de una resolución, anulación, baja o reactivación (ya limpio): mensaje de error o null.
    function errorMotivo(motivo) {
        if (!motivo) return 'El motivo es obligatorio.';
        return motivo.length > window.MAX_MOTIVO ? window.MENSAJE_MOTIVO_LARGO : null;
    }

    const vacioANulo = v => (v === undefined || v === null || v === '' ? null : Number(v));

    function cleanText(v) { return String(v === undefined || v === null ? '' : v).trim(); }

    // =========================================================================
    // BAJAS LÓGICAS (spec §6.6): nada se borra; sin DOM
    // =========================================================================
    const BAJA_KINDS = ['company', 'substance', 'quota', 'assignment'];

    function dbPersist() {
        window.savePersistedState();
    }

    function bajaAudit(verb, t, kind, reason, extra = '') {
        const meta = { kind: verb === 'Dio de baja' ? 'baja' : 'reactivacion' };
        if (t.company) meta.companyId = t.company.id;
        if (t.module) meta.module = t.module;
        const area = kind === 'company' ? 'Empresas' : kind === 'substance' ? 'Catálogo' : 'Asignación de Cuota';
        window.logAudit(`${verb} ${t.label}. Motivo: ${reason}${extra}`, area, meta);
    }

    function persistQuiet() {
        try { if (typeof window.savePersistedState === 'function') window.savePersistedState(); } catch (e) { /* sin acceso */ }
    }

    // Estado de una empresa según su registro; null si puede entrar.
    function companyBlockedReason(company, user) {
        const reqs = (window.appState.registrationRequests || []).filter(r => r.companyId === user.companyId);
        if (company && company.status === 'baja') return { ok: false, reason: 'empresa_baja' };
        if (reqs.some(r => r.status === 'aprobada') && company && company.status === 'activa') {
            return user.active === false ? { ok: false, reason: 'inactivo' } : null;
        }
        const last = reqs.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
        if (last && last.status === 'pendiente') return { ok: false, reason: 'empresa_pendiente', detail: { expiresAt: last.expiresAt } };
        if (last && last.status === 'rechazada') return { ok: false, reason: 'empresa_rechazada', detail: { reason: (last.resolution && last.resolution.reason) || '' } };
        return { ok: false, reason: 'empresa_vencida' };
    }

    ops.submitRegistration = async function(input) {
        const state = window.appState;
        const d = input || {};
        const name = String(d.name || '').trim().replace(/\s+/g, ' ');
        const email = String(d.email || '').trim().toLowerCase();
        const legalRep = String(d.legalRep || '').trim();
        const phone = String(d.phone || '').trim();
        const address = String(d.address || '').trim();
        const password = String(d.password || '');
        // El registro pide un solo apartado; los demás se solicitan ya registrada (requestAdditionalModule).
        const pedidos = [...new Set((Array.isArray(d.modules) ? d.modules : []).map(String))];
        const modules = pedidos.filter(m => REG_VALID_MODULES.includes(m));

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
        if (password.length < 12 || password.length > 128) return { ok: false, error: window.MENSAJE_LARGO_CONTRASENA };
        if (pedidos.length > 1) return { ok: false, error: window.MENSAJE_UN_APARTADO };
        if (modules.length === 0) return { ok: false, error: 'Elige un apartado.' };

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
    ops.requestAdditionalModule = function(companyId, module) {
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

    ops.resolveRegistration = async function(requestId, decision, reason) {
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
        const malMotivo = errorMotivo(cleanReason);
        if (malMotivo) return { ok: false, error: malMotivo };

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
            if (!req.review) auditReview('registro', req, `Decidió sin la revisión del encargado ${reviewLabel('registro', req)}`);
            window.logAudit(`${decision === 'aprobada' ? 'Aprobó' : 'Rechazó'} la solicitud de registro [${req.folio}] de "${company ? company.name : ''}" en "${regModuleLabel(req.module)}". Motivo: ${cleanReason}. Firma ${sig.short}`,
                'Empresas', { companyId: req.companyId, module: req.module, kind: 'resolucion' });
            regPersist();
            return { ok: true, request: req };
        } finally {
            delete req._resolving;
        }
    };

    // El encargado del apartado revisa una solicitud pendiente (kind: 'registro' | 'importacion'). No la resuelve: deja su
    // opinión y la decisión sigue siendo del jefe. Mismas reglas y mensajes que la API.
    ops.reviewRequest = function(kind, id, opinion, reason) {
        const state = window.appState;
        const registro = kind === 'registro';
        const user = window.currentUser();
        if (!window.can(user, 'review')) return { ok: false, error: 'No tienes permiso para esta acción.' };
        const item = (registro ? state.registrationRequests : state.imports).find(x => x.id === id);
        if (!item || !window.can(user, 'review', item.module)) return { ok: false, error: 'No se encontró la solicitud.' };
        if (opinion !== 'recomendada' && opinion !== 'no_recomendada') return { ok: false, error: 'Dictamen no válido.' };
        const vencida = item.status === 'vencida' || (registro && item.status === 'pendiente' && Date.parse(item.expiresAt) <= Date.now());
        if (vencida) return { ok: false, error: 'La solicitud ya venció.' };
        if (item.status !== 'pendiente' || item._resolving) return { ok: false, error: 'La solicitud ya no está pendiente.' };
        if (item.review) return { ok: false, error: 'La solicitud ya tiene la revisión del encargado.' };
        const clean = cleanText(reason);
        if (opinion === 'no_recomendada' && !clean) return { ok: false, error: 'El motivo es obligatorio.' };
        if (clean.length > window.MAX_MOTIVO) return { ok: false, error: window.MENSAJE_MOTIVO_LARGO };
        item.review = { opinion, reason: clean, by: user.username, at: new Date().toISOString() };
        const accion = opinion === 'recomendada' ? 'Dio su aprobación como encargado a' : 'Marcó como no recomendada';
        auditReview(kind, item, `${accion} ${reviewLabel(kind, item)} y la envió al Jefe.${clean ? ` Motivo: ${clean}.` : ''}`);
        regPersist();
        return { ok: true };
    };

    function reviewLabel(kind, item) {
        const company = window.appState.companies.find(c => c.id === item.companyId);
        const nombre = kind === 'registro' ? (company ? company.name : '') : item.company;
        return `la solicitud de ${kind === 'registro' ? 'registro' : 'importación'} [${kind === 'registro' ? item.folio : item.requestFolio}] de "${nombre}" en "${regModuleLabel(item.module)}"`;
    }

    // Movimientos de tipo 'revision': la empresa no los ve en su historial (companyHistory).
    function auditReview(kind, item, texto) {
        window.logAudit(texto, kind === 'registro' ? 'Empresas' : window.moduleName(item.module), { companyId: item.companyId, module: item.module, kind: 'revision' });
    }

    // Vence las solicitudes pendientes cuyo plazo terminó. Barata e idempotente; guarda solo si cambió algo.
    ops.expireRegistrationRequests = function(nowMs = Date.now()) {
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
    ops.cancelRegistrationRequest = function(requestId) {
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

    ops.submitImportRequest = async function(data) {
        const state = window.appState;
        const d = data || {};
        const documentos = d.documentos || [];
        if (documentos.length) {
            const errorDocumento = await revisarDocumentosDemo(documentos, 0);
            if (errorDocumento) return { ok: false, error: errorDocumento };
        }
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
        if (!d.arrivalDate) return { ok: false, error: `Falta: ${F().ETIQUETAS.fechaLlegada}.` };
        let equipment = null;
        if (mod === '3') {
            const r = validateEquipmentFields(d, productDescription);
            if (r.error) return { ok: false, error: r.error };
            equipment = r.fields;
        }
        const formulario = F().preparar(d.form, mod, qty);
        if (formulario.error) return { ok: false, error: formulario.error };

        const fiscalYear = window.calculateFiscalYear(d.orderDate);
        if (!state.fiscalYears.some(y => Number(y.year) === fiscalYear)) {
            // Una fecha mal escrita no abre un año: solo el que corre y el siguiente se abren solos.
            const enCurso = window.currentFiscalYear();
            if (fiscalYear !== enCurso && fiscalYear !== enCurso + 1) return { ok: false, error: `El Año Fiscal ${fiscalYear} no está abierto. Revisa la fecha de orden.` };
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
            registeredAt: nowIso,
            form: formulario.form,
            adjuntos: documentos.map(metadatosDe)
        };
        state.imports.unshift(imp);
        window.logAudit(`Solicitó importación [${requestFolio}] en "${window.moduleName(mod)}": ${imp.qty} ${mod === '3' ? 'Unidades' : 'Ton'} de ${imp.type} para ${company.name} (AF ${fiscalYear})`,
            window.moduleName(mod), { companyId: company.id, module: mod, kind: 'solicitud' });
        regPersist();
        return { ok: true, imp, documentosFallidos: [] };
    };

    // La empresa agrega documentos a una solicitud suya pendiente (solo metadatos en la demostración).
    ops.addImportDocuments = async function(impId, documentos) {
        const lista = documentos || [];
        const no = error => ({ ok: false, error, subidos: 0, fallidos: [] });
        const buscar = () => {
            const imp = window.appState.imports.find(i => i.id === impId);
            const user = window.currentUser();
            if (!imp || !user || user.role !== 'empresa' || user.companyId !== imp.companyId) return { error: 'No se encontró la solicitud.' };
            if (imp.status !== 'pendiente' || imp._resolving) return { error: F().MENSAJES.noPendiente };
            return { imp };
        };
        const antes = buscar();
        if (antes.error) return no(antes.error);
        const error = await revisarDocumentosDemo(lista, (antes.imp.adjuntos || []).length);
        if (error) return no(error);
        // Tras leer los archivos se vuelve a revisar: la solicitud pudo resolverse mientras tanto.
        const { imp, error: despues } = buscar();
        if (despues) return no(despues);
        if ((imp.adjuntos || []).length + lista.length > F().MAX_ADJUNTOS) return no(F().MENSAJES.maximo);
        imp.adjuntos = (imp.adjuntos || []).concat(lista.map(metadatosDe));
        window.logAudit(`Agregó ${lista.length} documento(s) a la solicitud de importación [${imp.requestFolio}]`,
            window.moduleName(imp.module), { companyId: imp.companyId, module: imp.module, kind: 'solicitud' });
        regPersist();
        return { ok: true, imp, subidos: lista.length, fallidos: [] };
    };

    ops.downloadImportDocument = function() {
        return { ok: false, error: F().MENSAJES.demoSinArchivo };
    };

    ops.resolveImportRequest = async function(impId, decision, reason) {
        const state = window.appState;
        const imp = state.imports.find(i => i.id === impId);
        if (!imp) return { ok: false, error: 'No se encontró la solicitud.' };
        const user = window.currentUser();
        if (!window.can(user, 'decide', imp.module)) return { ok: false, error: 'No tienes permiso para resolver esta solicitud.' };
        if (decision !== 'aprobada' && decision !== 'rechazada') return { ok: false, error: 'Decisión no válida.' };
        if (imp._resolving) return { ok: false, error: 'La solicitud ya se está resolviendo.' };
        if (imp.status !== 'pendiente') return { ok: false, error: 'La solicitud ya no está pendiente.' };
        const cleanReason = cleanText(reason);
        const malMotivo = errorMotivo(cleanReason);
        if (malMotivo) return { ok: false, error: malMotivo };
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
                // Decisión 2.8 A: el apartado 1 guarda el PCG y el tCO2 del día en que se aprueba (como la
                // API); el saldo, el comprobante y los reportes usan ese valor aunque el PCG cambie después.
                const gwp = String(imp.module) === '1' ? window.getGwp(imp.type) : null;
                if (gwp !== null) {
                    imp.pcgAplicado = gwp;
                    imp.tco2 = window.calcCO2(imp.qty, imp.type);
                }
            }
            imp.resolution = { folio: imp.requestFolio, requestId: imp.id, decision, reason: cleanReason, by: user.username, at, signature: sig.signature, prev: sig.prev, short: sig.short };
            imp.status = decision;
            if (!imp.review) auditReview('importacion', imp, `Decidió sin la revisión del encargado ${reviewLabel('importacion', imp)}`);
            window.logAudit(`${decision === 'aprobada' ? 'Aprobó' : 'Rechazó'} la solicitud de importación [${imp.requestFolio}] de "${imp.company}" en "${window.moduleName(imp.module)}"${imp.trackingNumber ? ` (folio ${imp.trackingNumber})` : ''}. Motivo: ${cleanReason}. Firma ${sig.short}`,
                window.moduleName(imp.module), { companyId: imp.companyId, module: imp.module, kind: 'resolucion' });
            regPersist();
            return { ok: true, imp };
        } finally {
            delete imp._resolving;
        }
    };

    // La empresa cancela una solicitud suya pendiente.
    ops.cancelImportRequest = function(impId) {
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
    ops.annulImport = async function(impId, reason) {
        const imp = window.appState.imports.find(i => i.id === impId);
        if (!imp) return { ok: false, error: 'No se encontró la importación.' };
        const user = window.currentUser();
        if (!window.can(user, 'annul', imp.module)) return { ok: false, error: 'No tienes permiso para anular.' };
        if (imp._resolving) return { ok: false, error: 'La importación ya se está resolviendo.' };
        if (imp.status !== 'aprobada') return { ok: false, error: 'Solo se puede anular una importación aprobada.' };
        const cleanReason = cleanText(reason);
        const malMotivo = errorMotivo(cleanReason);
        if (malMotivo) return { ok: false, error: malMotivo };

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

    // =========================================================================
    // 9. GUARDADO DE CUOTAS Y ASIGNACIONES
    // =========================================================================
    // Las empresas ya no se dan de alta aquí: se registran solas desde el login (solicitud de registro).
    ops.saveQuotaToDB = function(company, substance, limit, year, limitCO2 = null) {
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
            const igual = Number(existing.limit) === Number(limit) && vacioANulo(existing.limitCO2) === vacioANulo(limitCO2);
            existing.limit = Number(limit);
            existing.limitCO2 = limitCO2;
            if (!igual) logAudit(`Actualizó cuota de ${company} (${substance}) a ${limit} Ton en AF ${year}`, 'Asignación de Cuota', { companyId: compObj.id, module: '1', kind: 'cuota' });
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
    ops.saveAssignmentToDB = function(company, module, substance) {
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

    // Da de baja de forma lógica. Empresa: firmada y asíncrona; el resto responde de inmediato.
    ops.deactivateEntity = async function(kind, id, reason) {
        if (!BAJA_KINDS.includes(kind)) return { ok: false, error: 'Tipo no válido.' };
        const t = bajaTarget(kind, id);
        if (!t) return { ok: false, error: 'No se encontró el registro.' };
        const user = window.currentUser();
        if (!user || !bajaCapability(kind, t)) return { ok: false, error: 'No tienes permiso para esta acción.' };
        const clean = bajaText(reason);
        const malMotivo = errorMotivo(clean);
        if (malMotivo) return { ok: false, error: malMotivo };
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
            const cancelada = (clase, folio, module, area) => window.logAudit(`Canceló la solicitud de ${clase} [${folio}] de "${company.name}" porque la empresa se dio de baja`,
                area, { companyId: company.id, module, kind: 'cancelacion' });
            state.registrationRequests.forEach(r => {
                if (r.companyId !== company.id || r.status !== 'pendiente') return;
                r.status = 'cancelada';
                r.cancelacion = { ...note };
                cancelada('registro', r.folio, r.module, 'Empresas');
            });
            state.imports.forEach(i => {
                if (i.status === 'pendiente' && (i.companyId === company.id || (!i.companyId && i.company === company.name))) {
                    i.status = 'cancelada';
                    i.cancelacion = { ...note };
                    cancelada('importación', i.requestFolio, i.module, window.moduleName(i.module));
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
    ops.reactivateEntity = async function(kind, id, reason) {
        if (!BAJA_KINDS.includes(kind)) return { ok: false, error: 'Tipo no válido.' };
        const t = bajaTarget(kind, id);
        if (!t) return { ok: false, error: 'No se encontró el registro.' };
        const user = window.currentUser();
        if (!user || !bajaCapability(kind, t)) return { ok: false, error: 'No tienes permiso para esta acción.' };
        const clean = bajaText(reason);
        const malMotivo = errorMotivo(clean);
        if (malMotivo) return { ok: false, error: malMotivo };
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
    ops.updateCompany = function(id, fields) {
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
        const cambios = { name, rtn: window.formatRTN(rtn) };
        ['legalRep', 'phone', 'address'].forEach(k => { if (f[k] !== undefined) cambios[k] = bajaText(f[k]); });
        if (f.email !== undefined) cambios.email = email;
        if (!c.rtnInvalid && Object.keys(cambios).every(k => cambios[k] === bajaText(c[k]))) return { ok: true, company: c, sinCambio: true };
        // El correo de acceso sigue al de la empresa, también cuando se borra; si no cambió, no se toca.
        if (user && f.email !== undefined && email !== bajaText(c.email).toLowerCase()) user.email = email;
        Object.assign(c, cambios);
        delete c.rtnInvalid;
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

    ops.login = async function(identifier, password) {
        if (!window.hasSecureCrypto()) return { ok: false, reason: 'sin_crypto' };
        const id = String(identifier === undefined || identifier === null ? '' : identifier).trim().toLowerCase();
        const user = id ? (window.appState.users || []).find(u => String(u.username).toLowerCase() === id || String(u.email).toLowerCase() === id) : null;
        if (!user) return { ok: false, reason: 'credenciales' };
        const hash = await window.hashPassword(password, user.salt);
        if (hash !== user.passwordHash) return { ok: false, reason: 'credenciales' };

        if (user.role === 'empresa') {
            const company = window.appState.companies.find(c => c.id === user.companyId);
            const blocked = companyBlockedReason(company, user);
            if (blocked) return blocked;
        } else if (user.active === false) {
            return { ok: false, reason: 'inactivo' };
        }

        // En memoria a propósito: solo sirve para los avisos de esta pestaña
        window.previousLoginAt = window.previousLoginAt || {};
        window.quitarFiltros();
        window.previousLoginAt[user.id] = user.lastLoginAt || null;
        user.lastLoginAt = new Date().toISOString();
        window.setSession(user.id);
        if (user.role === 'empresa') window.logAudit('Inició sesión', 'Empresas', { companyId: user.companyId, kind: 'sesion' });
        persistQuiet();
        return { ok: true, user };
    };

    // Cambio rápido de usuario de la demo (sin contraseña)
    ops.switchDemoUser = function(userId) {
        const user = (window.appState.users || []).find(u => u.id === userId && u.active !== false);
        if (!user) return false;
        // En memoria a propósito: solo sirve para los avisos de esta pestaña
        window.previousLoginAt = window.previousLoginAt || {};
        window.quitarFiltros();
        window.previousLoginAt[user.id] = user.lastLoginAt || null;
        user.lastLoginAt = new Date().toISOString();
        window.setSession(user.id);
        window.logAudit('Cambio de usuario (demo)', 'Sistema', user.role === 'empresa' ? { companyId: user.companyId, kind: 'sesion' } : {});
        persistQuiet();
        return true;
    };

    ops.logout = function() {
        try { sessionStorage.removeItem(window.SESSION_KEY); } catch (e) { /* sin acceso */ }
        window.quitarFiltros();
    };

    // Borra lo guardado y recarga con los datos de demostración.
    ops.resetToDemoData = function() {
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

    ops.exportToExcel = function() {
        const user = window.currentUser();
        if (!window.can(user, 'export')) return;
        if (typeof XLSX === 'undefined') {
            window.customAlert('No se pudo exportar', 'No se cargó la librería de Excel. Revisa tu conexión e intenta de nuevo.', 'error');
            return;
        }
        const sheets = window.buildExportSheets(user);
        const wb = XLSX.utils.book_new();
        Object.keys(sheets).forEach(name => {
            const rows = sheets[name];
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { header: rows.headers }), name);
        });
        const d = new Date();
        const p = n => String(n).padStart(2, '0');
        XLSX.writeFile(wb, `UTOH_respaldo_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.xlsx`);
        window.logAudit('Exportó respaldo a Excel', 'Sistema', { kind: 'exportacion' });
        window.savePersistedState();
    };

    // Fusiona el catálogo oficial: agrega las sustancias oficiales que falten (por id) y no toca las existentes
    // (se conservan bajas, nombres editados y PCG confirmados). Después aplica los PCG oficiales.
    ops.restoreUTOHCatalog = async function() {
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

    // Reemplaza el estado, guarda y deja constancia en la bitácora.
    ops.applyBackupState = function(st, version) {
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

    // Vuelve a migrar la v1 (que nunca se toca) y la guarda como v2, con copia previa del estado actual.
    ops.retryLegacyMigration = async function() {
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

    // ---- Arranque: lo que antes hacía state.js al cargar (hidratar desde el navegador) ----
    ops.iniciar = function() {
        window.hydrateFromStorage();
        // Completa los PCG oficiales también sobre los datos recién hidratados
        window.applyOfficialPcg();
    };

    // ---- Operaciones que se extrajeron de las vistas: la lectura del DOM se queda en la vista ----

    // Cambia el límite de una cuota. campos ya leídos por la vista: limit (número) y limitCO2 (número o null).
    ops.editQuota = function(quotaId, limit, limitCO2) {
        const q = window.appState.quotas.find(x => x.id === quotaId);
        if (!q) return { ok: true, sinCambio: true };
        const error = validateQuotaData({ company: q.company, substance: q.substance, year: q.year, limit, limitCO2 });
        if (error) return { ok: false, error, titulo: 'No se pudo guardar la cuota' };
        if (Number(q.limit) === limit && vacioANulo(q.limitCO2) === vacioANulo(limitCO2)) return { ok: true, sinCambio: true };
        q.limit = limit;
        q.limitCO2 = limitCO2;
        const qComp = window.appState.companies.find(c => c.name === q.company);
        logAudit(`Modificó cuota de ${q.company} (${q.substance}) a ${q.limit} Ton`, 'Asignación de Cuota', { companyId: qComp ? qComp.id : undefined, module: '1', kind: 'cuota' });
        return { ok: true };
    };

    // Decisión 2.9: solo el jefe confirma un PCG; el que captura otro queda por confirmar.
    function marcaPcg(module, gwp) {
        if (window.can(window.currentUser(), 'decide')) return { gwpConfirmed: true, gwpPending: false, gwpNote: '' };
        const pendiente = String(module) === '1' && gwp !== null && gwp !== undefined;
        return { gwpConfirmed: false, gwpPending: pendiente, gwpNote: pendiente ? 'Capturado por el encargado; falta que el Jefe lo confirme.' : '' };
    }

    // campos: { name, tariff, module, refrigerant, gwp } ya limpios por la vista.
    ops.addSubstance = function(campos) {
        const { name, tariff, module, refrigerant, gwp } = campos;
        const error = validateSubstanceData({ name, tariff, module, gwp, refrigerant });
        if (error) return { ok: false, error, titulo: 'No se pudo agregar al catálogo' };
        window.appState.substances.unshift({
            id: 'sub_' + Date.now(),
            name,
            tariff,
            module,
            refrigerant,
            gwp,
            ...marcaPcg(module, gwp)
        });
        logAudit(`Agregó sustancia/equipo ${name} (${tariff}) en "${moduleName(module)}"`, 'Catálogo');
        return { ok: true };
    };

    // campos: { name, module, tariff, refrigerant, gwp, confirmed } (confirmed: casilla "PCG confirmado").
    ops.editSubstance = function(subId, campos) {
        const s = window.appState.substances.find(x => x.id === subId);
        if (!s) return { ok: true, sinCambio: true };
        const oldName = s.name;
        const newName = campos.name;
        const newModule = campos.module;
        const newTariff = campos.tariff;
        const newRefrigerant = campos.refrigerant;
        const newGwp = campos.gwp;
        const error = validateSubstanceData({ name: newName, tariff: newTariff, module: newModule, gwp: newGwp, refrigerant: newRefrigerant, excludeId: s.id });
        if (error) return { ok: false, error, titulo: 'No se pudo guardar la sustancia' };
        const usedBy = countSubstanceUsage(oldName, s.module);
        if (newModule !== String(s.module) && (usedBy.quotas > 0 || usedBy.imports > 0 || usedBy.assignments > 0)) {
            return { ok: false, titulo: 'No se puede cambiar la clasificación', error: `"${oldName}" ya tiene ${usedBy.quotas} cuota(s), ${usedBy.assignments} asignación(es) y ${usedBy.imports} importación(es) registradas.` };
        }
        const oldGwp = vacioANulo(s.gwp);
        const confirmedNow = !!campos.confirmed;
        if (newName === oldName && newModule === String(s.module) && newTariff === s.tariff && (newRefrigerant || '') === (s.refrigerant || '') &&
            newGwp === oldGwp && !(confirmedNow && newGwp !== null)) return { ok: true, sinCambio: true };
        // Si cambia el nombre, se actualiza en cuotas, importaciones y empresas para no perder la relación
        if (newName !== oldName) {
            window.appState.quotas.forEach(q => { if (q.substance === oldName && String(s.module) === '1') q.substance = newName; });
            window.appState.imports.forEach(i => { if (i.type === oldName && String(i.module) === String(s.module)) i.type = newName; });
            window.appState.companies.forEach(c => (c.assignments || []).forEach(a => {
                if (a.substance === oldName && a.module === String(s.module)) a.substance = newName;
            }));
        }
        if (newGwp !== oldGwp || (confirmedNow && newGwp !== null)) Object.assign(s, marcaPcg(newModule, newGwp));
        s.name = newName;
        s.module = newModule;
        if (newModule !== '3') delete s.kind;
        s.tariff = newTariff;
        s.refrigerant = newRefrigerant;
        s.gwp = newGwp;
        const pcgText = s.gwpConfirmed && newGwp !== null ? ` (PCG ${newGwp} confirmado)` : '';
        logAudit(`Editó sustancia/equipo "${s.name}"${pcgText}`, 'Catálogo', { kind: 'edicion' });
        return { ok: true };
    };

    // Botón "Confirmar PCG": el jefe confirma el PCG que ya tiene la sustancia, sin cambiar el valor.
    ops.confirmSubstancePcg = function(subId) {
        const user = window.currentUser();
        if (!window.can(user, 'decide')) return { ok: false, error: 'No tienes permiso para esta acción.' };
        const s = window.appState.substances.find(x => x.id === subId);
        if (!s) return { ok: false, error: 'No se encontró la sustancia.' };
        const gwp = (s.gwp === null || s.gwp === undefined || s.gwp === '') ? null : Number(s.gwp);
        if (String(s.module) === '3' || gwp === null) return { ok: false, error: 'La sustancia no tiene PCG que confirmar. Captura el valor con "Editar".' };
        if (s.gwpConfirmed === true || !s.gwpPending) return { ok: false, error: 'El PCG de esta sustancia ya está confirmado.' };
        s.gwpConfirmed = true;
        s.gwpPending = false;
        s.gwpNote = '';
        logAudit(`Confirmó el PCG ${gwp} de "${s.name}"`, 'Catálogo', { kind: 'edicion' });
        return { ok: true };
    };

    ops.addFiscalYear = function(year) {
        const error = validateYear(year);
        if (error) return { ok: false, error, titulo: 'No se pudo agregar el año fiscal' };
        window.appState.fiscalYears.push({ id: 'fy_' + Date.now(), year });
        logAudit(`Agregó Año Fiscal ${year}`, 'Años Fiscales');
        return { ok: true };
    };

    ops.editFiscalYear = function(yearId, year) {
        const y = window.appState.fiscalYears.find(x => x.id === yearId);
        if (!y) return { ok: true, sinCambio: true };
        const error = validateYear(year, y.id);
        if (error) return { ok: false, error, titulo: 'No se pudo guardar el año fiscal' };
        const inUse = window.appState.quotas.some(q => Number(q.year) === Number(y.year)) ||
                      window.appState.imports.some(i => Number(i.fiscalYear) === Number(y.year));
        if (inUse && year !== Number(y.year)) {
            return { ok: false, titulo: 'No se puede cambiar el año', error: `El AF ${y.year} ya tiene cuotas o importaciones registradas.` };
        }
        y.year = year;
        logAudit(`Editó Año Fiscal a ${year}`, 'Años Fiscales', { kind: 'edicion' });
        return { ok: true };
    };

    // Recalcula la cadena de firmas del navegador. Devuelve { ok, brokenAt?, registros }; lanza 'sin_crypto' si no hay crypto.subtle.
    ops.verifySignatureChain = async function() {
        const registros = window.collectSignedRecords(window.appState);
        const res = await window.verifyChain(registros);
        return Object.assign({}, res, { registros });
    };

    // ---- Interfaz pública: todas las operaciones devuelven una promesa ----
    const datosDemo = {};
    Object.keys(ops).forEach(nombre => {
        const impl = ops[nombre];
        datosDemo[nombre] = async function(...args) { return impl(...args); };
    });
    window.datosDemo = datosDemo;
})();
