/* Cálculo de TCO2eq (doble unidad: TM y TCO2eq) y balance de cuotas. */

// Formato numérico: 1,234.50
window.fmtNum = function(n, decimals = 2) {
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};

window.round2 = function(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
};

// TCO2eq para comparar y sumar: exacto (solo quita el ruido de punto flotante). Se redondea a 2 al mostrarlo.
window.roundCO2 = function(n) {
    return Number(Number(n).toFixed(8)) || 0;
};

// Toneladas: hasta 5 decimales (10 g), que es la precisión de los envases. Nada que sume TM redondea a 2.
window.roundTM = function(n) {
    return Number(Number(n).toFixed(5)) || 0;
};

// Toneladas con 2 a 5 decimales: 12.50, 0.0136
window.fmtTM = function(n) {
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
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
    return g === null ? null : roundCO2(Number(tm || 0) * g);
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
    const sumQty = list => roundTM(list.reduce((a, i) => a + (parseFloat(i.qty) || 0), 0));
    // Aprobadas (o sin status, por compatibilidad) consumen cuota; las pendientes la comprometen.
    const aprobadas = imps.filter(i => i.status === undefined || i.status === 'aprobada');
    const pendientes = imps.filter(i => i.status === 'pendiente');
    const usedTM = sumQty(aprobadas);
    const pendingTM = sumQty(pendientes);
    const limitTM = q ? (Number(q.limit) || 0) : 0;
    const limitCO2 = q ? getQuotaCO2Limit(q) : null;
    // TCO2eq de cada importación con el factor que se le aplicó (el del servidor si lo trae), no el de hoy.
    const sumCO2 = list => {
        // Sin ningún tco2 guardado (demo) el cálculo es el de siempre: cantidad total por el factor.
        if (!list.some(i => i.tco2 !== null && i.tco2 !== undefined)) return calcCO2(sumQty(list), substance);
        const co2s = list.map(i => calcImpCO2(i));
        return co2s.some(v => v === null) ? null : roundCO2(co2s.reduce((a, v) => a + v, 0));
    };
    let usedCO2 = sumCO2(aprobadas);
    let pendingCO2 = sumCO2(pendientes);
    // Con el saldo que calcula el servidor (modo API) se usa ese, que es el que la API hace valer.
    const saldo = !excludeImportId && q && q.saldo ? q.saldo : null;
    if (saldo && saldo.usadoTco2 !== undefined) {
        usedCO2 = saldo.usadoTco2;
        pendingCO2 = saldo.pendienteTco2;
    }
    const noCO2 = limitCO2 === null || usedCO2 === null;
    return {
        quota: q || null,
        limitTM, usedTM, pendingTM, remTM: roundTM(limitTM - usedTM), availTM: roundTM(limitTM - usedTM - pendingTM),
        limitCO2, usedCO2, pendingCO2,
        remCO2: noCO2 ? null : roundCO2(limitCO2 - usedCO2),
        availCO2: (noCO2 || pendingCO2 === null) ? null : roundCO2(limitCO2 - usedCO2 - pendingCO2)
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
