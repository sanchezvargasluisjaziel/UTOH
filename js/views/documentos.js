/* Formulario oficial y documentos de una solicitud: bloques del detalle y ventana "Documentos de la solicitud". */

// ------------------------------------------------------------------ bloques HTML (no tocan el DOM)

const docsEnApi = () => !!(window.esModoApi && window.esModoApi());

// Los datos de la persona autorizada y los archivos son del jefe, de la empresa dueña y del encargado del apartado,
// que los necesita para revisar (la API aplica lo mismo).
function veDatosSensibles(imp) {
    const user = window.currentUser();
    if (!user) return false;
    if (user.role === 'jefe' || window.ROLE_MODULE[user.role] === String(imp.module)) return true;
    if (user.role !== 'empresa') return false;
    const empresa = window.appState.companies.find(c => c.id === user.companyId);
    return !!empresa && empresa.name === imp.company;
}

// Secciones del formulario oficial para el detalle (jefe y administradores). Todo dato va escapado.
window.renderFormularioDetalle = function(imp) {
    const secciones = window.formularioImportacion.secciones(imp, { sensibles: true, ocultos: !veDatosSensibles(imp) });
    if (secciones.length === 0) {
        return '<p class="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-3">Solicitud anterior al formulario</p>';
    }
    return secciones.map(s => {
        const envases = s.envases ? `
            <div class="overflow-x-auto"><table class="w-full text-xs">
                <thead><tr class="text-gray-500 border-b border-gray-200"><th class="py-1.5 pr-2 text-left">Envase</th><th class="py-1.5 px-2 text-right">Cantidad</th><th class="py-1.5 px-2 text-right">Peso neto (kg)</th><th class="py-1.5 pl-2 text-right">Total (kg)</th></tr></thead>
                <tbody>${s.envases.map(e => `<tr class="border-b border-gray-100"><td class="py-1.5 pr-2 break-words">${escapeHtml(e.nombre)}</td><td class="py-1.5 px-2 text-right">${escapeHtml(fmtNum(e.cantidad, 0))}</td><td class="py-1.5 px-2 text-right">${escapeHtml(fmtNum(e.pesoKg))}</td><td class="py-1.5 pl-2 text-right">${escapeHtml(fmtNum(e.totalKg))}</td></tr>`).join('')}
                <tr class="font-bold"><td class="py-1.5 pr-2" colspan="3">Peso neto total</td><td class="py-1.5 pl-2 text-right">${escapeHtml(fmtNum(s.totalKg))}</td></tr></tbody>
            </table></div>` : '';
        const filas = s.filas.length ? `
            <dl class="grid grid-cols-1 sm:grid-cols-2 gap-3">${s.filas.map(([etiqueta, valor]) => `
                <div class="min-w-0"><dt class="text-[11px] uppercase font-bold text-gray-500">${escapeHtml(etiqueta)}</dt><dd class="text-sm text-gray-800 break-words">${escapeHtml(valor === undefined || valor === null || valor === '' ? '—' : valor)}</dd></div>`).join('')}
            </dl>` : '';
        return `<div class="border border-gray-200 rounded-lg p-3"><div class="text-xs font-bold text-gray-700 mb-2">${escapeHtml(s.titulo)}</div>${envases}${filas}</div>`;
    }).join('');
};

// Aviso si falta la factura o la ficha. No bloquea: la decisión es de la jefatura.
window.renderAvisoDocumentos = function(imp) {
    const faltan = window.formularioImportacion.documentosFaltantes(imp);
    if (faltan.length === 0) return '';
    return `<div role="alert" class="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3"><b>Faltan documentos esperados:</b> ${escapeHtml(faltan.join(' y '))}.</div>`;
};

// Lista de documentos con su botón de descarga (en la demostración no hay archivo que descargar).
window.renderDocumentos = function(imp) {
    const F = window.formularioImportacion;
    const lista = imp.adjuntos || [];
    if (lista.length === 0) return imp.form ? '<div class="text-xs"><div class="font-bold text-gray-700 mb-1">Documentos</div><p class="text-gray-500">Sin documentos.</p></div>' : '';
    // Quien no puede ver los datos de la persona autorizada tampoco descarga, y ve un nombre genérico.
    const visible = veDatosSensibles(imp);
    const nombre = a => (visible ? a.nombre : `${a.tipo}${(/\.[a-z0-9]{1,5}$/i.exec(a.nombre) || [''])[0]}`);
    const descarga = docsEnApi() && visible;
    // La empresa puede agregar documentos mientras siga pendiente: al personal se le marcan los que el encargado no vio.
    const usuario = window.currentUser();
    const sinRevisar = a => !!imp.review && !!usuario && usuario.role !== 'empresa' && Date.parse(a.creadoEn) > Date.parse(imp.review.at);
    const filas = lista.map(a => `
        <li class="flex items-center justify-between gap-3 py-2">
            <div class="min-w-0"><div class="text-xs font-bold text-gray-700">${escapeHtml(F.nombreAdjunto(a.tipo, imp.module))}</div>
            <div class="text-xs text-gray-600 break-words">${escapeHtml(nombre(a))} · ${escapeHtml(F.tamanoLegible(a.tamano))}</div>${sinRevisar(a) ? '<div class="text-xs font-bold text-amber-800">Agregado después de la revisión del encargado</div>' : ''}</div>
            ${descarga ? `<button type="button" data-accion="descargarDocumento" data-id="${escapeHtml(imp.id)}" data-adjunto="${escapeHtml(a.id)}" aria-label="Descargar ${escapeHtml(nombre(a))}" class="shrink-0 px-3 py-1.5 bg-white border border-gray-300 rounded-lg text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50">Descargar</button>` : ''}
        </li>`).join('');
    return `<div><div class="text-xs font-bold text-gray-700 mb-1">Documentos (${lista.length})</div>
        <ul class="divide-y divide-gray-100 border border-gray-200 rounded-lg px-3">${filas}</ul>
        ${docsEnApi() ? '' : `<p class="text-[11px] text-amber-900 mt-1">${escapeHtml(F.MENSAJES.demoSinArchivo)}</p>`}</div>`;
};

// Botón de la fila en "Mis solicitudes": agregar si está pendiente; solo consultar en los demás estados.
window.botonDocumentos = function(imp) {
    const pendiente = window.importStatus(imp) === 'pendiente';
    if (!pendiente && !(imp.adjuntos || []).length) return '';
    return `<button data-accion="abrirDocumentos" data-id="${escapeHtml(imp.id)}" class="px-3 py-1 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded text-xs font-bold">${pendiente ? 'Agregar documentos' : 'Documentos'}</button>`;
};

// ------------------------------------------------------------------ ventana de documentos (empresa)

let docsImpId = null;
let docsEnVuelo = false;

function dibujarDocumentos() {
    const imp = window.appState.imports.find(i => i.id === docsImpId);
    if (!imp) { window.cerrarDocumentos(); return; }
    const F = window.formularioImportacion;
    document.getElementById('docs-modal-title').textContent = `Documentos · ${imp.requestFolio || imp.trackingNumber || ''}`;
    const faltan = F.documentosFaltantes(imp);
    const pendiente = window.importStatus(imp) === 'pendiente';
    const aviso = pendiente && faltan.length ? `<p class="mb-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3"><b>Falta adjuntar:</b> ${escapeHtml(faltan.join(' y '))}.</p>` : '';
    document.getElementById('docs_lista').innerHTML = aviso + (window.renderDocumentos(imp) || '<p class="text-xs text-gray-500">Sin documentos.</p>');
    document.getElementById('docs_form').classList.toggle('hidden', !pendiente || (imp.adjuntos || []).length >= F.MAX_ADJUNTOS);
    document.getElementById('docs_demo').classList.toggle('hidden', docsEnApi());
}

window.abrirDocumentos = function(impId) {
    const imp = window.appState.imports.find(i => i.id === impId);
    if (!imp) return;
    const F = window.formularioImportacion;
    docsImpId = impId;
    document.getElementById('docs_form').reset();
    const falta = F.ESPERADOS.find(t => !(imp.adjuntos || []).some(a => a.tipo === t));
    document.getElementById('docs_tipo').innerHTML = F.documentosDe(imp.module)
        .map(t => `<option value="${escapeHtml(t)}" ${t === (falta || 'otro') ? 'selected' : ''}>${escapeHtml(F.nombreAdjunto(t, imp.module))}</option>`).join('');
    dibujarDocumentos();
    document.getElementById('docs-modal').classList.remove('hidden');
    const conFormulario = !document.getElementById('docs_form').classList.contains('hidden');
    (conFormulario ? document.getElementById('docs_tipo') : document.querySelector('#docs-modal [data-accion="cerrarDocumentos"]')).focus();
};

window.cerrarDocumentos = function() {
    docsImpId = null;
    document.getElementById('docs-modal').classList.add('hidden');
};

window.subirDocumentos = async function() {
    if (docsEnVuelo || !docsImpId) return;
    const impId = docsImpId;
    const tipo = document.getElementById('docs_tipo').value;
    const campo = document.getElementById('docs_archivo');
    const documentos = Array.from(campo.files || []).map(archivo => ({ tipo, archivo }));
    if (documentos.length === 0) {
        customAlert('Falta el archivo', 'Elige al menos un archivo.', 'info');
        return;
    }
    const boton = document.getElementById('docs_subir');
    docsEnVuelo = true;
    boton.disabled = true;
    boton.textContent = 'Subiendo…';
    let res;
    try {
        res = await window.addImportDocuments(impId, documentos);
    } finally {
        docsEnVuelo = false;
        boton.disabled = false;
        boton.textContent = 'Agregar documentos';
    }
    // Sin sesión ya se muestra la pantalla de entrar.
    if (!window.currentUser()) { window.cerrarDocumentos(); return; }
    if (res.subidos > 0) campo.value = '';
    window.renderAll();
    if (docsImpId === impId) dibujarDocumentos();
    if (res.ok) {
        showToast(res.subidos === 1 ? 'Documento agregado' : `${res.subidos} documentos agregados`);
        return;
    }
    customAlert('No se agregaron todos los documentos', res.fallidos.length ? window.textoDocumentosFallidos(res.fallidos) : res.error, 'error');
};

// "factura.pdf: El archivo no puede pesar más de 5 MB."
window.textoDocumentosFallidos = function(fallidos) {
    return fallidos.map(f => `${f.nombre}: ${f.error}`).join(' ');
};

window.descargarDocumento = async function(boton) {
    boton.disabled = true;
    try {
        const r = await window.downloadImportDocument(boton.dataset.id, boton.dataset.adjunto);
        // Con la sesión terminada ya se avisó en la pantalla de entrar.
        if (!r.ok && window.currentUser()) customAlert('No se pudo descargar', r.error, 'error');
    } finally {
        boton.disabled = false;
    }
};

// Acciones de las plantillas de este archivo y de index.html.
window.registrarAccion('abrirDocumentos', el => window.abrirDocumentos(el.dataset.id));
window.registrarAccion('cerrarDocumentos', () => { if (!docsEnVuelo) window.cerrarDocumentos(); });
window.registrarAccion('subirDocumentos', () => window.subirDocumentos());
window.registrarAccion('descargarDocumento', el => window.descargarDocumento(el));
