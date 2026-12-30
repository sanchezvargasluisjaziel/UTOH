/* Filtros por mes / año fiscal e impresión de reportes (módulos 1, 2, 3 y auditoría). */

window.MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

// Filtros de periodo por vista ('all' = todo el año). No se guardan en localStorage.
window.reportFilters = { mod1: 'all', mod2: 'all', mod3: 'all', auditYear: 'all', auditMonth: 'all', auditCompany: 'all' };

window.monthLabel = function(key) {
    const m = window.reportFilters[key];
    return m === 'all' ? 'Todo el año' : window.MONTH_NAMES[Number(m) - 1];
};

// Filtra movimientos por mes de la FECHA DE ORDEN (no la de llegada).
window.filterByMonth = function(list, key) {
    const m = window.reportFilters[key];
    if (m === 'all') return list;
    return list.filter(i => parseInt(String(i.orderDate || '').split('-')[1], 10) === Number(m));
};

window.setReportFilter = function(key, value) {
    window.reportFilters[key] = value;
    window.renderAll();
};

window.setFiscalYearFromReport = function(value) {
    document.getElementById('global-fiscal-year').value = value;
    window.renderAll();
};

// Barra de filtros (Año Fiscal + Mes) con el botón de impresión de cada módulo.
window.renderReportToolbar = function(key) {
    const fy = getActiveFiscalYear();
    const years = [...window.appState.fiscalYears].sort((a, b) => a.year - b.year);
    const sel = window.reportFilters[key];
    return `
        <div class="mb-4 flex flex-wrap items-end gap-3 bg-white border border-gray-200 rounded-xl p-3.5 shadow-sm">
            <div>
                <label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Año Fiscal</label>
                <select data-al-cambiar="setFiscalYearFromReport" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                    ${years.map(y => `<option value="${escapeHtml(y.year)}" ${Number(y.year) === fy ? 'selected' : ''}>AF ${escapeHtml(y.year)}</option>`).join('')}
                </select>
            </div>
            <div>
                <label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Mes (fecha de orden)</label>
                <select data-al-cambiar="setReportFilter" data-clave="${escapeHtml(key)}" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                    <option value="all" ${sel === 'all' ? 'selected' : ''}>Todo el año</option>
                    ${window.MONTH_NAMES.map((n, i) => `<option value="${i + 1}" ${String(sel) === String(i + 1) ? 'selected' : ''}>${n}</option>`).join('')}
                </select>
            </div>
            <button data-accion="printReport" data-clave="${escapeHtml(key)}" class="ml-auto px-4 py-2 bg-slate-900 hover:bg-slate-700 text-white rounded-lg text-xs font-bold shadow-sm flex items-center gap-1.5">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"></path></svg>
                Imprimir Reporte
            </button>
        </div>
    `;
};

// Años presentes en la bitácora (más el año en curso), de mayor a menor.
window.getAuditYears = function() {
    const years = new Set(window.appState.auditLogs.map(a => String(a.timestamp || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)));
    years.add(String(new Date().getFullYear()));
    return [...years].sort().reverse();
};

window.getFilteredAuditLogs = function() {
    const { auditYear, auditMonth, auditCompany } = window.reportFilters;
    const user = typeof window.currentUser === 'function' ? window.currentUser() : null;
    // Admin de apartado: solo lo de su apartado (por moduleId o por nombre del apartado)
    const scope = user && window.ROLE_MODULE ? window.ROLE_MODULE[user.role] : null;
    return window.appState.auditLogs.filter(a => {
        if (scope && !(a.moduleId === scope || a.module === window.moduleName(scope))) return false;
        if (auditCompany && auditCompany !== 'all' && a.companyId !== auditCompany) return false;
        const ts = String(a.timestamp || '');
        if (auditYear !== 'all' && ts.slice(0, 4) !== String(auditYear)) return false;
        if (auditMonth !== 'all' && parseInt(ts.slice(5, 7), 10) !== Number(auditMonth)) return false;
        return true;
    });
};

window.renderAuditToolbar = function() {
    const { auditYear, auditMonth, auditCompany } = window.reportFilters;
    return `
        <div class="mb-4 flex flex-wrap items-end gap-3 bg-white border border-gray-200 rounded-xl p-3.5 shadow-sm">
            <div>
                <label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Empresa</label>
                <select data-al-cambiar="setReportFilter" data-clave="auditCompany" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                    <option value="all" ${auditCompany === 'all' ? 'selected' : ''}>Todas</option>
                    ${window.appState.companies.map(c => `<option value="${escapeHtml(c.id)}" ${auditCompany === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
                </select>
            </div>
            <div>
                <label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Año</label>
                <select data-al-cambiar="setReportFilter" data-clave="auditYear" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                    <option value="all" ${auditYear === 'all' ? 'selected' : ''}>Todos</option>
                    ${getAuditYears().map(y => `<option value="${y}" ${String(auditYear) === y ? 'selected' : ''}>${y}</option>`).join('')}
                </select>
            </div>
            <div>
                <label class="block text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Mes</label>
                <select data-al-cambiar="setReportFilter" data-clave="auditMonth" class="p-2 border border-gray-300 rounded-lg text-xs font-bold bg-white outline-none focus:ring-2 focus:ring-indigo-500">
                    <option value="all" ${auditMonth === 'all' ? 'selected' : ''}>Todos</option>
                    ${window.MONTH_NAMES.map((n, i) => `<option value="${i + 1}" ${String(auditMonth) === String(i + 1) ? 'selected' : ''}>${n}</option>`).join('')}
                </select>
            </div>
            <button data-accion="printReport" data-clave="audit" class="ml-auto px-4 py-2 bg-slate-900 hover:bg-slate-700 text-white rounded-lg text-xs font-bold shadow-sm">
                Imprimir Reporte de Auditoría
            </button>
        </div>
    `;
};

// ------------------------------------------------------------------ impresión

window.getCurrentUserLabel = function() {
    return window.currentUserLabel();
};

// Movimientos del módulo para el reporte: año fiscal activo, filtro de empresa y mes.
window.getReportImports = function(mod) {
    const fy = getActiveFiscalYear();
    const monitored = getMonitoredCompanyFilter();
    let list = window.appState.imports.filter(i => String(i.module) === String(mod) && Number(i.fiscalYear) === fy && (i.status === undefined || i.status === 'aprobada'));
    if (monitored) list = list.filter(i => i.company === monitored);
    return filterByMonth(list, 'mod' + mod).slice().sort((a, b) => String(a.orderDate).localeCompare(String(b.orderDate)));
};

function reportHeaderHtml(title, lines) {
    const now = new Date();
    const stamp = now.toLocaleString('es-MX', { dateStyle: 'long', timeStyle: 'short' });
    return `
        <div class="rpt-cabecera">
            <div class="rpt-sup">Sistema de Control UTOH · Protocolo de Montreal</div>
            <h1 class="rpt-titulo">${escapeHtml(title)}</h1>
            <div class="rpt-lineas">
                ${lines.map(l => `<div>${escapeHtml(l)}</div>`).join('')}
                <div>Emitido: ${escapeHtml(stamp)} · Por: ${escapeHtml(getCurrentUserLabel())}</div>
            </div>
        </div>
    `;
}

const TH = 'class="rpt-th"';
const TD = 'class="rpt-td"';
const TDR = 'class="rpt-td rpt-td-der"';

function sumCO2(list) {
    let total = 0;
    for (const i of list) {
        const v = calcImpCO2(i);
        if (v === null) return null;
        total += v;
    }
    return roundCO2(total);
}

function buildModuleReport(mod) {
    const fy = getActiveFiscalYear();
    const monitored = getMonitoredCompanyFilter();
    const list = getReportImports(mod);
    const lines = [`Año Fiscal ${fy} (2 de enero al 31 de diciembre)`, `Periodo: ${monthLabel('mod' + mod)} (por fecha de orden)`];
    if (monitored) lines.push(`Empresa: ${monitored}`);
    let html = reportHeaderHtml(`Reporte de Importaciones — ${moduleName(mod)}`, lines);

    if (mod === '3') {
        const units = list.reduce((a, i) => a + (parseInt(i.qty, 10) || 0), 0);
        html += `<table class="rpt-tabla"><thead><tr>
            <th ${TH}>Folio</th><th ${TH}>Fecha orden</th><th ${TH}>Empresa</th><th ${TH}>Equipo / Descripción</th>
            <th ${TH}>Estado (nuevo/usado)</th><th ${TH}>Tipo</th><th ${TH}>Marca</th><th ${TH}>Origen</th><th ${TH}>Gas</th>
            <th ${TH}>Fracción</th><th ${TH}>Cantidad (Unidades)</th><th ${TH}>Estado</th></tr></thead><tbody>
            ${list.length === 0 ? `<tr><td ${TD} colspan="12">Sin movimientos en el periodo.</td></tr>` : list.map(i => `<tr>
                <td ${TD}>${escapeHtml(i.trackingNumber)}</td><td ${TD}>${escapeHtml(i.orderDate)}</td><td ${TD}>${escapeHtml(i.company)}</td>
                <td ${TD}>${escapeHtml(i.type)}${i.productDescription ? `<br><i>${escapeHtml(i.productDescription)}</i>` : ''}</td>
                <td ${TD}>${equipmentCondition(i) === 'usado' ? 'Usado' : 'Nuevo'}</td>
                <td ${TD}>${(i.itemKind || 'equipo') === 'parte' ? 'Parte o repuesto' : 'Equipo'}</td>
                <td ${TD}>${escapeHtml(i.brand || '—')}</td><td ${TD}>${escapeHtml(i.origin || '—')}</td>
                <td ${TD}>${escapeHtml(gasDelEquipo(i) || 'N/A')}</td><td ${TD}>${escapeHtml(i.tariff)}</td>
                <td ${TDR}>${fmtNum(i.qty, 0)}</td><td ${TD}>${escapeHtml(STATUS_LABELS[importStatus(i)] || importStatus(i))}</td></tr>`).join('')}
            </tbody><tfoot><tr><td ${TD} colspan="10"><b>Total aprobadas (${list.length} movimientos)</b></td><td ${TDR}><b>${fmtNum(units, 0)}</b></td><td ${TD}></td></tr></tfoot></table>`;
    } else {
        const tm = roundTM(list.reduce((a, i) => a + (parseFloat(i.qty) || 0), 0));
        html += `<table class="rpt-tabla"><thead><tr>
            <th ${TH}>Folio</th><th ${TH}>Fecha orden</th><th ${TH}>Empresa</th><th ${TH}>Sustancia</th>
            <th ${TH}>Fracción</th><th ${TH}>Cantidad (TM)</th><th ${TH}>Cantidad (TCO₂eq)</th><th ${TH}>Estado</th></tr></thead><tbody>
            ${list.length === 0 ? `<tr><td ${TD} colspan="8">Sin movimientos en el periodo.</td></tr>` : list.map(i => `<tr>
                <td ${TD}>${escapeHtml(i.trackingNumber)}</td><td ${TD}>${escapeHtml(i.orderDate)}</td><td ${TD}>${escapeHtml(i.company)}</td>
                <td ${TD}>${escapeHtml(i.type)}</td><td ${TD}>${escapeHtml(i.tariff)}</td>
                <td ${TDR}>${fmtTM(i.qty)}</td><td ${TDR}>${fmtCO2Num(calcImpCO2(i))}</td>
                <td ${TD}>${escapeHtml(STATUS_LABELS[importStatus(i)] || importStatus(i))}</td></tr>`).join('')}
            </tbody><tfoot><tr><td ${TD} colspan="5"><b>Total aprobadas (${list.length} movimientos)</b></td>
                <td ${TDR}><b>${fmtTM(tm)}</b></td><td ${TDR}><b>${fmtCO2Num(sumCO2(list))}</b></td><td ${TD}></td></tr></tfoot></table>`;
    }

    if (mod === '1') {
        let quotas = window.appState.quotas.filter(q => Number(q.year) === fy && isActive(q));
        if (monitored) quotas = quotas.filter(q => q.company === monitored);
        html += `<h2 class="rpt-h2 rpt-h2-balance">Balance anual de cuotas (AF ${fy}, no depende del mes seleccionado)</h2>
            <table class="rpt-tabla"><thead><tr>
            <th ${TH}>Empresa</th><th ${TH}>Sustancia</th><th ${TH}>Cuota (TM)</th><th ${TH}>Cuota (TCO₂eq)</th><th ${TH}>Importado (TM)</th><th ${TH}>Importado (TCO₂eq)</th><th ${TH}>Comprometido (pendiente, TM)</th><th ${TH}>Restante (TM)</th><th ${TH}>Restante (TCO₂eq)</th><th ${TH}>Disponible (TM)</th></tr></thead><tbody>
            ${quotas.length === 0 ? `<tr><td ${TD} colspan="10">Sin cuotas asignadas.</td></tr>` : quotas.map(q => {
                const b = getQuotaBalance(q.company, q.substance, fy);
                return `<tr><td ${TD}>${escapeHtml(q.company)}</td><td ${TD}>${escapeHtml(q.substance)}</td>
                    <td ${TDR}>${fmtTM(b.limitTM)}</td><td ${TDR}>${fmtCO2Num(b.limitCO2)}</td>
                    <td ${TDR}>${fmtTM(b.usedTM)}</td><td ${TDR}>${fmtCO2Num(b.usedCO2)}</td>
                    <td ${TDR}>${fmtTM(b.pendingTM)}</td>
                    <td ${TDR}>${fmtTM(b.remTM)}</td><td ${TDR}>${fmtCO2Num(b.remCO2)}</td><td ${TDR}>${fmtTM(b.availTM)}</td></tr>`;
            }).join('')}</tbody></table>`;
    }
    return html;
}

function buildAuditReport() {
    const { auditYear, auditMonth } = window.reportFilters;
    const logs = getFilteredAuditLogs();
    const period = `${auditMonth === 'all' ? 'Todos los meses' : window.MONTH_NAMES[Number(auditMonth) - 1]} · ${auditYear === 'all' ? 'Todos los años' : auditYear}`;
    const parcial = window.esModoApi && window.esModoApi() && window.appState.bitacoraSiguiente !== null && window.appState.bitacoraSiguiente !== undefined;
    const datos = [`Periodo: ${period}`, `Registros: ${logs.length}`];
    if (parcial) datos.push('Reporte parcial: solo incluye los registros cargados; hay registros más antiguos.');
    return reportHeaderHtml('Reporte de Auditoría de Administradores', datos) + `
        <table class="rpt-tabla"><thead><tr>
        <th ${TH}>Fecha / Hora</th><th ${TH}>Usuario</th><th ${TH}>Apartado</th><th ${TH}>Movimiento registrado</th></tr></thead><tbody>
        ${logs.length === 0 ? `<tr><td ${TD} colspan="4">Sin registros en el periodo.</td></tr>` : logs.map(a => `<tr>
            <td ${TD}>${escapeHtml(a.timestamp)}</td><td ${TD}>${escapeHtml(a.user)}</td><td ${TD}>${escapeHtml(a.module)}</td><td ${TD}>${escapeHtml(a.action)}</td></tr>`).join('')}
        </tbody></table>`;
}

window.printReport = function(key) {
    const container = document.getElementById('printable-report');
    if (!container) return;
    container.innerHTML = key === 'audit' ? buildAuditReport() : buildModuleReport(key.replace('mod', ''));
    document.body.classList.add('printing-report');
    const cleanup = () => {
        document.body.classList.remove('printing-report');
        container.innerHTML = '';
        window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
};

// Acciones de las plantillas de este archivo.
window.registrarAccion('setFiscalYearFromReport', el => window.setFiscalYearFromReport(el.value));
window.registrarAccion('setReportFilter', el => window.setReportFilter(el.dataset.clave, el.value));
window.registrarAccion('printReport', el => window.printReport(el.dataset.clave));
