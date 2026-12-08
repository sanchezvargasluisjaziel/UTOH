/* Cálculo de TCO2eq (doble unidad: TM y TCO2eq) y balance de cuotas. */

// Formato numérico: 1,234.50
window.fmtNum = function(n, decimals = 2) {
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};

window.round2 = function(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
};

window.fmtCO2 = function(n) {
    return (n === null || n === undefined || isNaN(n)) ? '—' : `${fmtNum(n)} TCO₂eq`;
};

// Factor TCO2eq por Tonelada Métrica de una sustancia (null si aún no se captura).
window.getGwp = function(substanceName) {
    const s = window.appState.substances.find(x => x.name === substanceName && String(x.module) !== '3');
    if (!s || s.gwp === null || s.gwp === undefined || s.gwp === '') return null;
    const g = Number(s.gwp);
    return (isNaN(g) || g <= 0) ? null : g;
};

window.calcCO2 = function(tm, substanceName) {
    const g = getGwp(substanceName);
    return g === null ? null : round2(Number(tm || 0) * g);
};

// TCO2eq de una importación: en modo API el servidor guarda el que se aplicó al aprobar (el factor pudo cambiar después).
window.calcImpCO2 = function(imp) {
    if (imp && imp.tco2 !== null && imp.tco2 !== undefined) return Number(imp.tco2);
    return calcCO2(imp.qty, imp.type);
};

// Cuota en TCO2eq: la manual si existe; si no, límite en TM × factor.
window.getQuotaCO2Limit = function(quota) {
    if (!quota) return null;
    if (quota.limitCO2 !== null && quota.limitCO2 !== undefined && quota.limitCO2 !== '') return Number(quota.limitCO2);
    return calcCO2(quota.limit, quota.substance);
};

// Balance de cuota (Módulo 1) de una empresa y sustancia en un año fiscal.
// excludeImportId permite recalcular ignorando un movimiento (para editarlo).
window.getQuotaBalance = function(company, substance, fy, excludeImportId = null) {
    const q = window.appState.quotas.find(x => x.company === company && x.substance === substance && Number(x.year) === Number(fy));
    const imps = window.appState.imports.filter(i =>
        String(i.module) === '1' && i.company === company && i.type === substance &&
        Number(i.fiscalYear) === Number(fy) && i.id !== excludeImportId);
    const sumQty = list => round2(list.reduce((a, i) => a + (parseFloat(i.qty) || 0), 0));
    // Aprobadas (o sin status, por compatibilidad) consumen cuota; las pendientes la comprometen.
    const usedTM = sumQty(imps.filter(i => i.status === undefined || i.status === 'aprobada'));
    const pendingTM = sumQty(imps.filter(i => i.status === 'pendiente'));
    const limitTM = q ? (Number(q.limit) || 0) : 0;
    const limitCO2 = q ? getQuotaCO2Limit(q) : null;
    const hasGwp = getGwp(substance) !== null;
    const usedCO2 = hasGwp ? calcCO2(usedTM, substance) : null;
    const pendingCO2 = hasGwp ? calcCO2(pendingTM, substance) : null;
    const noCO2 = limitCO2 === null || usedCO2 === null;
    return {
        quota: q || null,
        limitTM, usedTM, pendingTM, remTM: round2(limitTM - usedTM), availTM: round2(limitTM - usedTM - pendingTM),
        limitCO2, usedCO2, pendingCO2,
        remCO2: noCO2 ? null : round2(limitCO2 - usedCO2),
        availCO2: (noCO2 || pendingCO2 === null) ? null : round2(limitCO2 - usedCO2 - pendingCO2)
    };
};

// Número de TCO2eq sin unidad, para celdas cuya columna ya la indica ("—" si no hay factor).
window.fmtCO2Num = function(n) {
    return (n === null || n === undefined || isNaN(n)) ? '—' : fmtNum(n);
};

// Aviso cuando alguna sustancia de la vista no tiene factor TCO2eq (sus equivalentes salen como "—").
window.renderGwpNotice = function(substanceNames) {
    const missing = [...new Set(substanceNames)].filter(n => {
        const s = window.appState.substances.find(x => x.name === n && String(x.module) !== '3');
        return s && getGwp(n) === null;
    });
    if (missing.length === 0) return '';
    const list = missing.slice(0, 4).map(escapeHtml).join(', ') + (missing.length > 4 ? ` y ${missing.length - 4} más` : '');
    return `
        <div class="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 text-xs">
            <span><b>${missing.length} sustancia(s) sin factor TCO₂eq</b> (${list}). Sus equivalentes se muestran como «—» hasta que se capture el factor.</span>
            <button data-accion="switchTab" data-tab="substances" class="shrink-0 px-3 py-1.5 bg-amber-100 hover:bg-amber-200 rounded-lg font-bold">Ir al Catálogo de Sustancias</button>
        </div>
    `;
};
