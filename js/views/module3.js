/* Vista: Módulo 3 (Equipos y aparatos) */

// =========================================================================
// 4. MÓDULO 3: EQUIPOS Y APARATOS (SOLO UNIDADES)
// =========================================================================
function renderModule3(activeImports) {
    const currentFY = getActiveFiscalYear();
    const allMod3Raw = filterByMonth(activeImports.filter(i => String(i.module) === '3'), 'mod3');
    const allMod3 = allMod3Raw;
    // Los totales por empresa cuentan solo las aprobadas
    const isApproved = i => importStatus(i) === 'aprobada';
    // Pestaña interna (nuevos/usados) y filtro de tipo: estado de interfaz, no se guarda
    const view = window.appState.mod3View === 'usado' ? 'usado' : 'nuevo';
    const kind = ['equipo', 'parte'].includes(window.appState.mod3Kind) ? window.appState.mod3Kind : 'todos';
    // Contadores y totales ignoran el filtro de estado; solo la tabla de movimientos lo aplica
    const countNuevos = allMod3.filter(i => equipmentCondition(i) === 'nuevo').length;
    const countUsados = allMod3.length - countNuevos;
    const tabList = allMod3.filter(i => equipmentCondition(i) === view && (kind === 'todos' || (i.itemKind || 'equipo') === kind));
    const mod3Imports = applyStatusFilter(tabList, '3');
    const tabCls = on => `px-4 py-2 text-xs font-bold rounded-lg border ${on ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`;

    // Empresas con importaciones de equipos dentro del periodo (año fiscal y mes activos)
    // Empresas asignadas a este apartado en Asignación de Cuota más las que importaron en el periodo
    const mod3Companies = companiesInModule('3', tabList.filter(isApproved));

    let html = `
        <div class="mb-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
                <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-purple-100 text-purple-800">EQUIPOS Y APARATOS • UNIDADES</span>
                <h2 class="text-2xl font-bold text-gray-800 mt-1">${moduleName('3')} (AF ${currentFY})</h2>
                <p class="text-sm text-gray-500">Medición exclusiva en Unidades de aparatos con gases regulados o no regulados.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button onclick="clearModuleData('3')" class="px-3 py-2 bg-white border border-red-200 hover:bg-red-50 text-red-600 rounded-lg text-xs font-bold">
                    Vaciar Movimientos
                </button>
                <button onclick="openModuleImportModal('3')" class="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-xs font-bold shadow-sm">
                    + Registrar Importación
                </button>
            </div>
        </div>

        ${renderReportToolbar('mod3')}
        <div class="mb-4">${renderStatusFilter('3')}</div>

        <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div class="flex gap-2">
                <button onclick="setMod3View('nuevo')" class="${tabCls(view === 'nuevo')}">Equipos nuevos (${countNuevos})</button>
                <button onclick="setMod3View('usado')" class="${tabCls(view === 'usado')}">Equipos usados (${countUsados})</button>
            </div>
            <label class="text-xs font-bold text-gray-600 flex items-center gap-2">Mostrar
                <select onchange="setMod3Kind(this.value)" class="p-2 border border-gray-300 rounded-lg text-xs bg-white">
                    <option value="todos" ${kind === 'todos' ? 'selected' : ''}>Todos</option>
                    <option value="equipo" ${kind === 'equipo' ? 'selected' : ''}>Equipos completos</option>
                    <option value="parte" ${kind === 'parte' ? 'selected' : ''}>Partes y repuestos</option>
                </select>
            </label>
        </div>

        <!-- Empresas Activas en Módulo 3 -->
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-6">
            <div class="px-5 py-3.5 border-b border-gray-100 flex justify-between items-center bg-purple-50/50">
                <h3 class="font-bold text-gray-800 text-sm">Empresas Importadoras de Equipos ${view === 'usado' ? 'usados' : 'nuevos'} (AF ${currentFY})</h3>
                <span class="text-xs font-bold text-purple-700">${mod3Companies.length} empresas</span>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse">
                    <thead>
                        <tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                            <th class="p-3.5 font-semibold">Empresa Importadora</th>
                            <th class="p-3.5 font-semibold">Categorías de Equipos</th>
                            <th class="p-3.5 font-semibold text-right">Total (Unidades, aprobadas)</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100 text-sm">
    `;

    if (mod3Companies.length === 0) {
        html += `<tr><td colspan="3" class="p-6 text-center text-gray-400">Ninguna empresa asignada ni con importaciones en este apartado durante el periodo.</td></tr>`;
    } else {
        mod3Companies.forEach(name => {
            const compImports = tabList.filter(i => i.company === name && isApproved(i));
            const cats = substancesOfCompanyInModule(name, '3', compImports);
            const totalUnits = compImports.reduce((acc, cur) => acc + parseInt(cur.qty || 0, 10), 0);

            html += `
                <tr class="hover:bg-gray-50">
                    <td class="p-3.5 font-bold text-gray-900">${escapeHtml(name)}</td>
                    <td class="p-3.5 text-xs text-gray-600">${cats.map(escapeHtml).join(', ')}</td>
                    <td class="p-3.5 text-right font-extrabold text-purple-700">${fmtNum(totalUnits, 0)}</td>
                </tr>
            `;
        });
    }

    html += `
                    </tbody>
                </table>
            </div>
        </div>

        <!-- Movimientos Detallados Módulo 3 -->
        <div class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div class="px-5 py-3.5 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                <h3 class="font-bold text-gray-800 text-sm">Movimientos de Importación Registrados</h3>
                <span class="text-xs font-semibold text-gray-500">${mod3Imports.length} movimientos · aprobadas: ${tabList.filter(isApproved).length} · pendientes: ${countPending(tabList)}</span>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse">
                    <thead>
                        <tr class="bg-gray-50 border-b border-gray-200 text-xs uppercase text-gray-500">
                            <th class="p-3.5 font-semibold">Folio / QR</th>
                            <th class="p-3.5 font-semibold">Fecha Orden</th>
                            <th class="p-3.5 font-semibold">Empresa</th>
                            <th class="p-3.5 font-semibold">Equipo / Descripción</th>
                            <th class="p-3.5 font-semibold">Estado</th>
                            <th class="p-3.5 font-semibold">Tipo</th>
                            <th class="p-3.5 font-semibold">Marca</th>
                            <th class="p-3.5 font-semibold">Origen</th>
                            <th class="p-3.5 font-semibold">Gas</th>
                            <th class="p-3.5 font-semibold">Clasificación</th>
                            <th class="p-3.5 font-semibold">Arancel</th>
                            <th class="p-3.5 font-semibold text-right">Cantidad (Unidades)</th>
                            <th class="p-3.5 font-semibold">Solicitud</th>
                            <th class="p-3.5 font-semibold text-right">Acciones</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100 text-sm">
    `;

    if (mod3Imports.length === 0) {
        html += `<tr><td colspan="14" class="p-8 text-center text-gray-400">Sin movimientos registrados en este apartado.</td></tr>`;
    } else {
        mod3Imports.forEach(imp => {
            html += `
                <tr class="hover:bg-gray-50">
                    <td class="p-3.5">
                        <button onclick="openReceiptById('${imp.id}')" class="font-mono text-xs font-bold text-purple-700 hover:underline bg-purple-50 px-2 py-1 rounded">
                            ${escapeHtml(imp.trackingNumber || imp.requestFolio || 'VER-QR')}
                        </button>
                    </td>
                    <td class="p-3.5 text-xs">
                        <div class="font-bold text-gray-800">Orden: ${escapeHtml(imp.orderDate)}</div>
                        <div class="text-gray-400">Llegada: ${escapeHtml(imp.arrivalDate || 'Pendiente')}</div>
                    </td>
                    <td class="p-3.5 font-bold text-gray-900">${escapeHtml(imp.company)}</td>
                    <td class="p-3.5">
                        <div class="font-semibold text-gray-800 text-xs">${escapeHtml(imp.type)}</div>
                        <div class="text-xs text-purple-700">${escapeHtml(imp.productDescription || '')}</div>
                    </td>
                    <td class="p-3.5 text-xs font-bold">${view === 'usado' ? 'Usado' : 'Nuevo'}</td>
                    <td class="p-3.5 text-xs">${(imp.itemKind || 'equipo') === 'parte' ? 'Parte o repuesto' : 'Equipo'}</td>
                    <td class="p-3.5 text-xs">${escapeHtml(imp.brand || '—')}</td>
                    <td class="p-3.5 text-xs">${escapeHtml(imp.origin || '—')}</td>
                    <td class="p-3.5 text-xs">
                        <span class="font-bold">${escapeHtml(imp.gasLabel || imp.contained || 'N/A')}</span>
                        ${imp.gasChargeKg ? `<span class="block text-[10px] text-gray-500">${escapeHtml(imp.gasChargeKg)} kg/unidad</span>` : ''}
                    </td>
                    <td class="p-3.5 text-xs text-gray-700">${escapeHtml(regulatedLabel(imp))}</td>
                    <td class="p-3.5 font-mono text-xs text-gray-600">${escapeHtml(imp.tariff)}</td>
                    <td class="p-3.5 text-right font-bold text-gray-900">${fmtNum(imp.qty, 0)}</td>
                    <td class="p-3.5">${statusBadge(importStatus(imp), imp)}</td>
                    <td class="p-3.5 text-right whitespace-nowrap">
                        <button onclick="openReceiptById('${imp.id}')" class="text-emerald-600 hover:text-emerald-800 font-bold text-xs mr-2">Recibo/QR</button>
                        <button onclick="openEditImportModal('${imp.id}')" class="text-indigo-600 hover:text-indigo-900 font-bold text-xs mr-2">Editar</button>
                        <button onclick="deleteImport('${imp.id}')" class="text-red-500 hover:text-red-700 font-bold text-xs">Eliminar</button>
                    </td>
                </tr>
            `;
        });
    }

    html += `</tbody></table></div></div>`;
    return html;
}

window.setMod3View = function(v) {
    window.appState.mod3View = v === 'usado' ? 'usado' : 'nuevo';
    window.renderAll();
};

window.setMod3Kind = function(k) {
    window.appState.mod3Kind = ['equipo', 'parte'].includes(k) ? k : 'todos';
    window.renderAll();
};
