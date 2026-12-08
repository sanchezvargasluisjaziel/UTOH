/* Exportación a Excel (SheetJS). buildExportSheets y sanitizeCell no tocan el DOM y se prueban en Node. */

// Neutraliza la inyección de fórmulas: texto que empieza con = + - @ tab o retorno recibe un apóstrofo.
window.sanitizeCell = function(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
    return value;
};

const XLS_STATUS = { activa: 'Activa', baja: 'Baja', pendiente: 'Pendiente', sin_registro: 'Sin registro', aprobada: 'Aprobada', rechazada: 'Rechazada', vencida: 'Vencida', cancelada: 'Cancelada', anulada: 'Anulada' };
const xlsStatus = s => XLS_STATUS[s] || (s === undefined || s === null ? '' : String(s));
const xlsIsoDay = v => (v ? String(v).slice(0, 10) : '');
// ISO (UTC) -> 'AAAA-MM-DD HH:MM' en hora local; si no es una fecha válida se deja el texto
const xlsIsoDateTime = v => {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const xlsShort = r => r.short || (r.signature ? window.shortSignature(r.signature) : '');

const IMPORT_COLS = ['Folio solicitud', 'Folio UTOH', 'Empresa', 'Sustancia/Equipo', 'Fracción', 'Cantidad', 'Unidad', 'Fecha orden', 'Fecha llegada', 'AF', 'Estado', 'Motivo', 'Resuelto por', 'Fecha resolución', 'Firma (FD)', 'Vigente hasta'];
const EQUIP_COLS = ['Condición', 'Tipo', 'Marca', 'Origen', 'Gas', 'Carga kg', 'Clasificación'];

function xlsImportRow(imp) {
    const closing = imp.anulacion || imp.resolution || {};
    const row = {
        'Folio solicitud': imp.requestFolio || '',
        'Folio UTOH': imp.trackingNumber || '',
        'Empresa': imp.company || '',
        'Sustancia/Equipo': imp.type || '',
        'Fracción': imp.tariff || '',
        'Cantidad': imp.qty,
        'Unidad': String(imp.module) === '3' ? 'Unidades' : 'TM',
        'Fecha orden': imp.orderDate || '',
        'Fecha llegada': imp.arrivalDate || '',
        'AF': imp.fiscalYear,
        'Estado': imp.active === false ? 'Baja' : (imp.anulacion ? 'Anulada' : xlsStatus(imp.status)),
        'Motivo': closing.reason || (imp.baja && imp.baja.reason) || '',
        'Resuelto por': closing.by || '',
        'Fecha resolución': xlsIsoDateTime(closing.at),
        'Firma (FD)': xlsShort(closing),
        'Vigente hasta': imp.validUntil || ''
    };
    if (String(imp.module) === '3') {
        Object.assign(row, {
            'Condición': imp.condition || '',
            'Tipo': imp.itemKind || '',
            'Marca': imp.brand || '',
            'Origen': imp.origin || '',
            'Gas': imp.gasLabel || '',
            'Carga kg': imp.gasChargeKg,
            'Clasificación': typeof window.regulatedLabel === 'function' ? window.regulatedLabel(imp) : ''
        });
    }
    return row;
}

const xlsClean = rows => rows.map(r => {
    const o = {};
    Object.keys(r).forEach(k => { o[k] = window.sanitizeCell(r[k]); });
    return o;
});

// Devuelve { nombreHoja: filas[] } según el rol. Cada arreglo lleva `headers` (no enumerable) para hojas vacías.
window.buildExportSheets = function(user) {
    const out = {};
    if (!user || !window.can(user, 'export')) return out;
    const s = window.appState;
    const isAll = user.role === 'jefe' || user.role === 'ing';
    const mod = window.ROLE_MODULE[user.role];
    const allowed = m => isAll || mod === m;
    const companyById = id => (s.companies || []).find(c => c.id === id);
    const sheet = (name, rows, headers) => {
        const clean = xlsClean(rows);
        Object.defineProperty(clean, 'headers', { value: headers, enumerable: false });
        out[name] = clean;
    };

    sheet('Empresas', (s.companies || []).map(c => ({
        'Razón social': c.name, 'RTN': c.rtn, 'Representante legal': c.legalRep, 'Correo': c.email, 'Teléfono': c.phone, 'Dirección': c.address,
        'Estado': xlsStatus(c.status), 'Motivo de baja': (c.baja && c.baja.reason) || '', 'Fecha de alta': xlsIsoDay(c.createdAt)
    })), ['Razón social', 'RTN', 'Representante legal', 'Correo', 'Teléfono', 'Dirección', 'Estado', 'Motivo de baja', 'Fecha de alta']);

    if (isAll) {
        sheet('Solicitudes de registro', (s.registrationRequests || []).map(r => {
            const c = companyById(r.companyId);
            const res = r.resolution || {};
            return {
                'Folio solicitud': r.folio, 'Empresa': c ? c.name : '', 'Apartado': window.moduleName(r.module), 'Estado': xlsStatus(r.status),
                'Fecha solicitud': xlsIsoDateTime(r.createdAt), 'Vence': xlsIsoDateTime(r.expiresAt), 'Motivo': res.reason || '',
                'Resuelto por': res.by || '', 'Fecha resolución': xlsIsoDateTime(res.at), 'Firma (FD)': xlsShort(res)
            };
        }), ['Folio solicitud', 'Empresa', 'Apartado', 'Estado', 'Fecha solicitud', 'Vence', 'Motivo', 'Resuelto por', 'Fecha resolución', 'Firma (FD)']);
    }
    if (allowed('1')) {
        sheet('Cuotas', (s.quotas || []).map(q => ({
            'Empresa': q.company, 'Sustancia': q.substance, 'Año': q.year, 'Cuota (TM)': q.limit, 'Cuota (TM CO2eq)': q.limitCO2,
            'Estado': q.active === false ? 'Baja' : 'Activa', 'Motivo de baja': (q.baja && q.baja.reason) || ''
        })), ['Empresa', 'Sustancia', 'Año', 'Cuota (TM)', 'Cuota (TM CO2eq)', 'Estado', 'Motivo de baja']);
    }
    [['1', 'Sujetas a cuota', IMPORT_COLS], ['2', 'Sin cuota', IMPORT_COLS], ['3', 'Equipos', IMPORT_COLS.concat(EQUIP_COLS)]].forEach(([m, name, cols]) => {
        if (!allowed(m)) return;
        sheet(name, (s.imports || []).filter(i => String(i.module) === m).map(xlsImportRow), cols);
    });
    if (isAll) {
        sheet('Usuarios', (s.users || []).map(u => {
            const c = u.companyId ? companyById(u.companyId) : null;
            return {
                'Usuario': u.username, 'Correo': u.email, 'Rol': window.ROLE_LABELS[u.role] || u.role, 'Empresa': c ? c.name : '',
                'Activo': u.active === false ? 'No' : 'Sí', 'Alta': xlsIsoDateTime(u.createdAt), 'Último acceso': xlsIsoDateTime(u.lastLoginAt)
            };
        }), ['Usuario', 'Correo', 'Rol', 'Empresa', 'Activo', 'Alta', 'Último acceso']);
        sheet('Historial', (s.auditLogs || []).map(a => {
            const c = a.companyId ? companyById(a.companyId) : null;
            return { 'Fecha': a.timestamp, 'Usuario': a.user, 'Apartado': a.module, 'Empresa': c ? c.name : '', 'Tipo': (window.HISTORY_KINDS && window.HISTORY_KINDS[a.kind || 'general']) || a.kind || 'General', 'Acción': a.action };
        }), ['Fecha', 'Usuario', 'Apartado', 'Empresa', 'Tipo', 'Acción']);
    }
    return out;
};

window.exportToExcel = function() {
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

// Acción de index.html y de Herramientas.
window.registrarAccionesSimples(['exportToExcel']);
