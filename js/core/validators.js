/* Validaciones de formularios (devuelven un mensaje de error o null si todo está bien). */

// Escapa texto antes de insertarlo en HTML generado con template strings.
window.escapeHtml = function(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};

// Normaliza un RTN para compararlo: solo dígitos (se quitan espacios y guiones).
window.normalizeRTN = function(rtn) {
    return String(rtn === null || rtn === undefined ? '' : rtn).replace(/[\s-]/g, '');
};

// RTN con formato 0000-0000-000000, o null si no son exactamente 14 dígitos.
window.formatRTN = function(rtn) {
    const d = window.normalizeRTN(rtn);
    return /^\d{14}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 8)}-${d.slice(8)}` : null;
};

// Estados que cuentan para la unicidad de nombre, RTN y correo (una empresa sin_registro puede volver a registrarse).
// El registro de una empresa pide un solo apartado (el servidor aplica la misma regla y el mismo texto).
// Misma regla que el servidor para la contraseña de la empresa al registrarse.
window.MENSAJE_LARGO_CONTRASENA = 'La contraseña debe tener entre 12 y 128 caracteres.';
window.MENSAJE_UN_APARTADO = 'Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro.';

window.COMPANY_UNIQUE_STATUSES = ['pendiente', 'activa', 'baja'];

// Valida los datos de una empresa. excludeId sirve al editar (ignora a la propia empresa). email es opcional.
window.validateCompanyData = function({ name, rtn, email = '', excludeId = null }) {
    const cleanName = (name || '').trim();
    const cleanRTN = (rtn || '').trim();
    const cleanEmail = (email || '').trim().toLowerCase();
    if (cleanName.length < 2) return 'El nombre de la empresa es obligatorio (mínimo 2 caracteres).';
    if (cleanName.length > 120) return 'El nombre de la empresa no puede exceder 120 caracteres.';
    if (!cleanRTN) return 'El RTN es obligatorio.';
    if (!/^[0-9 -]+$/.test(cleanRTN)) return 'El RTN solo puede contener números y guiones.';
    if (!window.formatRTN(cleanRTN)) return 'El RTN debe tener 14 dígitos (formato 0000-0000-000000).';
    // El nombre no se repite con ninguna otra empresa (incluidas sin_registro y baja); RTN y correo solo con las de COMPANY_UNIQUE_STATUSES
    const allOthers = window.appState.companies.filter(c => c.id !== excludeId);
    const others = allOthers.filter(c => window.COMPANY_UNIQUE_STATUSES.includes(c.status || 'activa'));
    if (allOthers.some(c => String(c.name || '').trim().toLowerCase() === cleanName.toLowerCase())) {
        return `Ya existe una empresa llamada "${cleanName}".`;
    }
    const digits = window.normalizeRTN(cleanRTN);
    if (others.some(c => c.rtn && window.normalizeRTN(c.rtn) === digits)) {
        return `El RTN "${window.formatRTN(cleanRTN)}" ya está registrado en otra empresa.`;
    }
    if (cleanEmail && others.some(c => c.email && String(c.email).trim().toLowerCase() === cleanEmail)) {
        return `El correo "${cleanEmail}" ya está registrado en otra empresa.`;
    }
    return null;
};

// ------------------------------------------------------------------ fechas y cantidades

window.MAX_QTY = 10000000;
window.MAX_MOTIVO = 500;
window.MENSAJE_MOTIVO_LARGO = `El motivo no puede exceder ${window.MAX_MOTIVO} caracteres.`;

// Igual que la API: el número escrito no trae más decimales de los que se guardan.
window.admiteDecimales = (n, decimales) => Number(n.toFixed(decimales)) === n;

window.isValidISODate = function(str) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str || '')) return false;
    const [y, m, d] = str.split('-').map(Number);
    if (y < 2000 || y > 2100) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

// Cantidad de una importación: toneladas con máximo 5 decimales (módulos 1 y 2) o unidades enteras (módulo 3).
window.validateQty = function(qty, mod) {
    if (typeof qty !== 'number' || !isFinite(qty)) return 'Capture una cantidad numérica.';
    if (qty <= 0) return 'La cantidad debe ser mayor a cero.';
    if (qty > window.MAX_QTY) return `La cantidad no puede exceder ${fmtNum(window.MAX_QTY, 0)}.`;
    if (String(mod) === '3') {
        if (!Number.isInteger(qty)) return 'Los equipos se capturan en unidades enteras.';
    } else if (!window.admiteDecimales(qty, 5)) {
        return 'La cantidad admite máximo 5 decimales.';
    }
    return null;
};

// ------------------------------------------------------------------ importaciones

// Valida el registro (o edición) de una importación. Bloquea si excede la cuota restante (Módulo 1).
// excludeId ignora el propio movimiento al editarlo; description solo se exige si se pasa (alta en Módulo 3).
window.validateImportData = function({ mod, company, substance, orderDate, arrivalDate, qty, description, excludeId = null, checkPending = true }) {
    mod = String(mod);
    const comp = window.appState.companies.find(c => c.name === company);
    if (!comp) return 'Seleccione una empresa registrada.';
    const subObj = window.appState.substances.find(s => s.name === substance && String(s.module) === mod);
    if (!subObj) return 'Seleccione una sustancia o equipo válido para este apartado.';
    // Lo nuevo no se hace con bajas; editar o aprobar lo ya registrado sí se permite
    if (!excludeId) {
        if (!window.isActive(comp)) return 'La empresa está dada de baja.';
        if (!window.isActive(subObj)) return 'La sustancia o equipo está dado de baja en el catálogo.';
    }
    if (!isValidISODate(orderDate)) return 'Capture una fecha de orden válida.';
    if (arrivalDate) {
        if (!isValidISODate(arrivalDate)) return 'La fecha de llegada no es válida.';
        if (arrivalDate < orderDate) return 'La fecha de llegada no puede ser anterior a la fecha de orden.';
    }
    const qtyError = validateQty(qty, mod);
    if (qtyError) return qtyError;

    if (mod === '1') {
        const fy = calculateFiscalYear(orderDate);
        const bal = getQuotaBalance(company, substance, fy, excludeId);
        if (!bal.quota) return `${company} no tiene cuota asignada de ${substance} en el AF ${fy}.`;
        if (!excludeId && !window.isActive(bal.quota)) return `La cuota de ${substance} para ${company} en el AF ${fy} está dada de baja.`;
        // Al solicitar se descuenta lo pendiente (cuota comprometida); al aprobar solo lo aprobado
        const availTM = checkPending ? bal.availTM : bal.remTM;
        const availCO2 = checkPending ? bal.availCO2 : bal.remCO2;
        if (qty > availTM + 1e-9) {
            return `La cantidad (${fmtTM(qty)} TM) supera la cuota restante (${fmtTM(availTM)} TM) de ${substance} para ${company} en el AF ${fy}.`;
        }
        const co2 = calcCO2(qty, substance);
        if (co2 !== null && availCO2 !== null && co2 > availCO2 + 1e-6) {
            return `El equivalente (${fmtCO2(co2)}) supera la cuota restante en TCO₂eq (${fmtCO2(availCO2)}).`;
        }
    }
    if (description !== undefined) {
        if (!description.trim()) return 'Capture la descripción del artículo.';
        if (description.length > 200) return 'La descripción no puede exceder 200 caracteres.';
    }
    return null;
};

// ------------------------------------------------------------------ equipos y aparatos (apartado 3)

// Estado del equipo: los registros sin dato cuentan como nuevos.
window.equipmentCondition = function(imp) {
    return imp && imp.condition === 'usado' ? 'usado' : 'nuevo';
};

// Un equipo o parte usado no puede traer un gas sujeto a cuota (apartado 1).
window.checkUsedEquipmentRule = function({ condition, gasSubstanceId }) {
    if (condition !== 'usado' || !gasSubstanceId || gasSubstanceId === 'otro') return null;
    const sub = window.appState.substances.find(s => s.id === gasSubstanceId);
    if (sub && String(sub.module) === '1') {
        return `No se puede solicitar un equipo o parte usado con ${sub.name}, un gas sujeto a cuota. Art. 70 del Acuerdo 006-2012 y la prohibición de importar equipos usados con gases sujetos a cuota.`;
    }
    return null;
};

// Opciones de gas para el formulario: apartado 1 (sujeto a cuota), apartado 2 y "Otro". Solo sustancias activas.
window.gasOptions = function() {
    const active = window.appState.substances.filter(s => s.active !== false);
    const opts = [];
    active.filter(s => String(s.module) === '1').forEach(s => opts.push({ value: s.id, label: `${s.name} · sujeta a cuota`, module: '1' }));
    active.filter(s => String(s.module) === '2').forEach(s => opts.push({ value: s.id, label: s.name, module: '2' }));
    opts.push({ value: 'otro', label: 'Otro gas no regulado / sin gas', module: null });
    return opts;
};

// Nombre del gas de un equipo: el texto guardado o, si se eligió del catálogo, el de la sustancia
// (la API manda solo su id). Los registros anteriores lo traen en `contained`.
window.gasDelEquipo = function(imp) {
    if (!imp) return '';
    const sub = imp.gasLabel ? null : window.appState.substances.find(s => s.id === imp.gasSubstanceId);
    return imp.gasLabel || (sub && sub.name) || imp.contained || '';
};

// Clasificación deducida del gas; los registros anteriores conservan su texto.
window.regulatedLabel = function(imp) {
    const id = imp && imp.gasSubstanceId;
    if (id === 'otro') return 'No regulado';
    if (id) {
        const sub = window.appState.substances.find(s => s.id === id);
        if (sub && String(sub.module) === '1') return 'Regulado · sujeto a cuota';
        if (sub && String(sub.module) === '2') return 'Regulado · sin cuota';
    }
    return (imp && (imp.regStatus || imp.contained)) || '';
};

// ------------------------------------------------------------------ cuotas

window.validateQuotaData = function({ company, substance, year, limit, limitCO2 = null }) {
    const comp = window.appState.companies.find(c => c.name === company);
    if (!comp) return 'Seleccione una empresa registrada.';
    if (!window.appState.substances.some(s => s.name === substance && String(s.module) === '1')) return 'Seleccione una sustancia regulada sujeta a cuota.';
    if (typeof limit !== 'number' || !isFinite(limit)) return 'Capture una cuota numérica en toneladas.';
    if (limit < 0) return 'La cuota no puede ser negativa.';
    if (limit > window.MAX_QTY) return `La cuota no puede exceder ${fmtNum(window.MAX_QTY, 0)} TM.`;
    if (!window.admiteDecimales(limit, 2)) return 'La cuota admite máximo 2 decimales.';
    if (limitCO2 !== null && (typeof limitCO2 !== 'number' || !isFinite(limitCO2) || limitCO2 < 0)) return 'La cuota en TCO₂eq debe ser un número mayor o igual a cero.';
    if (limitCO2 !== null && !window.admiteDecimales(limitCO2, 2)) return 'La cuota en TCO₂eq admite máximo 2 decimales.';
    const bal = getQuotaBalance(company, substance, year);
    const committedTM = roundTM(bal.usedTM + bal.pendingTM);
    if (limit < committedTM - 1e-9) return `La cuota (${fmtTM(limit)} TM) no puede ser menor a lo ya importado o solicitado (${fmtTM(committedTM)} TM).`;
    if (limitCO2 !== null && bal.usedCO2 !== null) {
        const committedCO2 = Math.ceil(roundCO2(bal.usedCO2 + (bal.pendingCO2 || 0)) * 100 - 1e-6) / 100;
        if (limitCO2 < committedCO2 - 1e-9) return `La cuota en TCO₂eq no puede ser menor a lo ya importado o solicitado (${fmtCO2(committedCO2)}).`;
    }
    return null;
};

// Asignación a un apartado sin cuota (2) o de equipos (3).
window.validateAssignmentData = function({ company, module, substance }) {
    const comp = window.appState.companies.find(c => c.name === company);
    if (!comp) return 'Seleccione una empresa registrada.';
    if (!['2', '3'].includes(String(module))) return 'Seleccione un apartado sin cuota o de equipos.';
    if (!window.appState.substances.some(s => s.name === substance && String(s.module) === String(module))) {
        return String(module) === '3' ? 'Seleccione un equipo del catálogo.' : 'Seleccione una sustancia del catálogo.';
    }
    if (!window.isActive(comp)) return 'La empresa está dada de baja.';
    const sub = window.appState.substances.find(s => s.name === substance && String(s.module) === String(module));
    if (!window.isActive(sub)) return `"${substance}" está dada de baja en el catálogo.`;
    const dup = (comp.assignments || []).find(a => a.module === String(module) && a.substance === substance);
    if (dup) {
        return window.isActive(dup)
            ? `"${company}" ya está asignada a "${substance}" en "${moduleName(module)}".`
            : `"${company}" tiene esa asignación dada de baja. Reactívela en lugar de crear otra.`;
    }
    return null;
};

// ------------------------------------------------------------------ sustancias y años fiscales

window.validateSubstanceData = function({ name, tariff, module, gwp = null, refrigerant = '', excludeId = null }) {
    const cleanName = (name || '').trim();
    const mod = String(module);
    if (cleanName.length < 2) return 'El nombre es obligatorio (mínimo 2 caracteres).';
    if (cleanName.length > 150) return 'El nombre no puede exceder 150 caracteres.';
    if (!['1', '2', '3'].includes(mod)) return 'Seleccione una clasificación válida.';
    if (!/^\d{4}\.\d{2}\.\d{2}\.\d{2}$/.test((tariff || '').trim())) return 'La fracción arancelaria debe tener el formato 0000.00.00.00.';
    if (window.appState.substances.some(s => s.id !== excludeId && String(s.module) === mod && s.name.trim().toLowerCase() === cleanName.toLowerCase())) {
        return `Ya existe "${cleanName}" en "${moduleName(mod)}".`;
    }
    if (mod !== '3' && gwp !== null && (typeof gwp !== 'number' || !isFinite(gwp) || gwp <= 0)) return 'El factor TCO₂eq debe ser un número mayor a cero.';
    if (mod !== '3' && gwp !== null && !window.admiteDecimales(gwp, 5)) return 'El factor TCO₂eq admite máximo 5 decimales.';
    if ((refrigerant || '').length > 100) return 'El refrigerante no puede exceder 100 caracteres.';
    return null;
};

window.validateYear = function(year, excludeId = null) {
    if (!Number.isInteger(year)) return 'Capture un año válido.';
    if (year < 2000 || year > 2100) return 'El año fiscal debe estar entre 2000 y 2100.';
    if (window.appState.fiscalYears.some(y => y.id !== excludeId && Number(y.year) === year)) return `El Año Fiscal ${year} ya existe.`;
    return null;
};
