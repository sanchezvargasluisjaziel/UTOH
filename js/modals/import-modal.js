/* Modal de solicitud de importación por apartado (lo usa la empresa; el Jefe resuelve). */

// =========================================================================
// 10. MODAL DE REGISTRO DE IMPORTACIÓN ESPECÍFICO POR MÓDULO
// =========================================================================
// Empresa en sesión y sus apartados aprobados (null si no es empresa).
function importModalCompany() {
    const user = window.currentUser();
    if (!user || user.role !== 'empresa') return null;
    const company = window.appState.companies.find(c => c.id === user.companyId);
    return company ? { user, company, modules: window.approvedModules(company.id) } : null;
}

window.openContextImportModal = function() {
    const ctx = importModalCompany();
    if (!ctx || ctx.modules.length === 0) {
        customAlert('Sin apartados aprobados', 'Solo las empresas con un apartado aprobado pueden solicitar importaciones.', 'info');
        return;
    }
    const m = /^mod([123])$/.exec(window.appState.activeTab || '');
    openModuleImportModal(m && ctx.modules.includes(m[1]) ? m[1] : ctx.modules[0]);
};

window.openModuleImportModal = function(modNum) {
    const mod = String(modNum);
    const ctx = importModalCompany();
    if (!ctx || !ctx.modules.includes(mod)) {
        customAlert('No disponible', 'Tu empresa no tiene aprobado este apartado.', 'error');
        return;
    }
    const conSustancia = mod !== '3';
    limpiarErrorDeCampo();
    document.getElementById('import-form').reset();
    actualizarQuitarArchivos();
    document.getElementById('modal_current_module').value = mod;
    document.getElementById('fields-mod1').classList.toggle('hidden', mod !== '1');
    document.getElementById('fields-mod2').classList.toggle('hidden', mod !== '2');
    document.getElementById('fields-mod3').classList.toggle('hidden', mod !== '3');

    const titleEl = document.getElementById('modal-module-title');
    const qtyLabel = document.getElementById('modal_qty_label');
    const qtyInput = document.getElementById('modal_qty');

    if (mod === '1') {
        titleEl.innerText = `Solicitar importación — ${moduleName('1')}`;
        qtyLabel.textContent = 'Cantidad total en toneladas (se calcula con los envases)';
    } else if (mod === '2') {
        titleEl.innerText = `Solicitar importación — ${moduleName('2')}`;
        qtyLabel.textContent = 'Cantidad total en toneladas (se calcula con los envases)';
    } else {
        titleEl.innerText = `Solicitar importación — ${moduleName('3')}`;
        qtyLabel.innerHTML = 'Cantidad de aparatos (unidades) <span class="text-red-500">*</span>';
    }
    // Apartados 1 y 2: la cantidad sale de los renglones de envases y no se escribe a mano.
    qtyInput.readOnly = conSustancia;
    qtyInput.classList.toggle('bg-gray-100', conSustancia);
    qtyInput.classList.toggle('cursor-not-allowed', conSustancia);
    qtyInput.classList.toggle('bg-white', !conSustancia);
    qtyInput.step = conSustancia ? '0.00001' : '1';
    qtyInput.min = conSustancia ? '0' : '1';
    qtyInput.placeholder = conSustancia ? '0.00' : '0';
    document.getElementById('modal_sustancia_campos').classList.toggle('hidden', !conSustancia);
    document.getElementById('modal_envases_bloque').classList.toggle('hidden', !conSustancia);
    document.getElementById('modal_sec2_titulo').textContent = conSustancia ? 'Datos de la sustancia solicitada' : 'Datos del equipo o aparato solicitado';
    document.getElementById('modal_sec3_titulo').textContent = conSustancia ? 'Presentación y cantidad solicitada' : 'Cantidad solicitada';
    prepararDocumentosDelModal(mod);
    ['modal_ashrae', 'modal_nombre_comercial'].forEach(id => { delete document.getElementById(id).dataset.sugerido; });

    // Fecha de orden = hoy (hora local); llegada estimada = hoy + 15 días
    const isoLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = new Date();
    const arrival = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 15);
    document.getElementById('modal_order_date').value = isoLocal(today);
    document.getElementById('modal_arrival_date').value = isoLocal(arrival);
    document.getElementById('modal_qty').value = '';
    document.getElementById('modal_qty_co2_text').innerText = '';
    reiniciarEnvases(conSustancia);
    window.cambiarTransitoInterno();
    if (mod === '3') resetEquipmentFields();

    // Empresa fija: la de la sesión
    const compSel = document.getElementById('modal_company');
    compSel.innerHTML = `<option value="${escapeHtml(ctx.company.name)}" selected>${escapeHtml(ctx.company.name)}</option>`;
    compSel.disabled = true;
    const dato = (id, v) => { document.getElementById(id).textContent = v || '—'; };
    dato('modal_company_rtn', ctx.company.rtn);
    dato('modal_company_address', ctx.company.address);
    dato('modal_company_email', ctx.company.email);
    dato('modal_company_phone', ctx.company.phone);

    // Al abrir se empieza de cero: sin esto se conservaría lo elegido la vez anterior.
    document.getElementById(`modal_type_select_mod${mod}`).innerHTML = '';
    sustanciaElegida = '';
    onOrderDateOrCompanyChange();
    abridorDelModal = document.activeElement;
    document.getElementById('import-modal').classList.remove('hidden');
    document.getElementById('import-form').scrollTop = 0;
    document.getElementById('modal_persona').focus();
};

// ---- Renglones de envases (apartados 1 y 2) ----
let envaseSiguiente = 1;

function filaEnvaseHtml(n) {
    const F = window.formularioImportacion;
    const campo = 'w-full p-2 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-indigo-500';
    const etiqueta = (id, t) => `<label for="${id}" class="block text-xs font-bold text-gray-700 mb-1">${t} <span class="text-red-500">*</span></label>`;
    return `
        <div data-envase="${n}" role="group" aria-label="Envase" class="border border-gray-200 rounded-lg p-3 bg-gray-50 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>${etiqueta(`modal_env_${n}_tipo`, 'Tipo de envase')}
                <select id="modal_env_${n}_tipo" aria-required="true" data-al-cambiar="cambiarTipoEnvase" class="${campo}">
                    <option value="">Selecciona</option>
                    ${Object.keys(F.TIPOS_ENVASE).map(t => `<option value="${t}">${escapeHtml(F.TIPOS_ENVASE[t])}</option>`).join('')}
                </select></div>
            <div>${etiqueta(`modal_env_${n}_cantidad`, 'Cantidad de envases')}
                <input type="number" id="modal_env_${n}_cantidad" min="1" max="1000000" step="1" inputmode="numeric" aria-required="true" data-al-escribir="recalcularEnvases" class="${campo}"></div>
            <div>${etiqueta(`modal_env_${n}_peso`, 'Peso neto por envase (kg)')}
                <input type="number" id="modal_env_${n}_peso" min="0.01" max="100000" step="0.01" inputmode="decimal" list="modal_pesos" aria-required="true" data-al-escribir="recalcularEnvases" class="${campo}"></div>
            <div class="flex items-end justify-between gap-2">
                <div class="text-xs text-gray-600">Total (kg)<b id="modal_env_${n}_total" class="block text-sm text-gray-900 py-2">0.00</b></div>
                <button type="button" data-accion="quitarEnvase" data-fila="${n}" aria-label="Quitar envase" class="px-3 py-2 bg-red-50 text-red-600 hover:bg-red-100 rounded-lg text-xs font-bold disabled:opacity-50">Quitar</button>
            </div>
            <div id="modal_env_${n}_descripcion_wrap" class="hidden sm:col-span-4">${etiqueta(`modal_env_${n}_descripcion`, 'Descripción del envase')}
                <input type="text" id="modal_env_${n}_descripcion" maxlength="100" aria-required="true" class="${campo}" placeholder="Ej. Isotanque"></div>
        </div>`;
}

const filasEnvase = () => Array.from(document.querySelectorAll('#modal_envases [data-envase]'));
const campoEnvase = (n, campo) => document.getElementById(`modal_env_${n}_${campo}`);

function leerEnvases() {
    return filasEnvase().map(f => {
        const n = f.dataset.envase;
        return { tipo: campoEnvase(n, 'tipo').value, descripcion: campoEnvase(n, 'descripcion').value, cantidad: campoEnvase(n, 'cantidad').value, pesoKg: campoEnvase(n, 'peso').value };
    });
}

function reiniciarEnvases(conRenglon) {
    envaseSiguiente = 1;
    document.getElementById('modal_envases').innerHTML = '';
    if (conRenglon) insertarEnvase();
}

function insertarEnvase() {
    const n = envaseSiguiente++;
    document.getElementById('modal_envases').insertAdjacentHTML('beforeend', filaEnvaseHtml(n));
    window.recalcularEnvases();
    return n;
}

window.agregarEnvase = function() {
    if (filasEnvase().length >= window.formularioImportacion.MAX_ENVASES) return;
    campoEnvase(insertarEnvase(), 'tipo').focus();
};

window.quitarEnvase = function(n) {
    const filas = filasEnvase();
    const i = filas.findIndex(f => f.dataset.envase === String(n));
    if (i === -1 || filas.length === 1) return;
    limpiarErrorDeCampo();
    filas[i].remove();
    window.recalcularEnvases();
    // El foco pasa a un renglón vecino para no perder el lugar al usar el teclado.
    campoEnvase((filas[i + 1] || filas[i - 1]).dataset.envase, 'tipo').focus();
};

window.cambiarTipoEnvase = function(el) {
    const n = el.closest('[data-envase]').dataset.envase;
    campoEnvase(n, 'descripcion_wrap').classList.toggle('hidden', el.value !== 'otro');
};

// Totales por renglón y general; la cantidad en TM se llena sola.
window.recalcularEnvases = function() {
    const F = window.formularioImportacion;
    const filas = filasEnvase();
    const envases = leerEnvases();
    filas.forEach((f, i) => {
        campoEnvase(f.dataset.envase, 'total').textContent = fmtNum(F.pesoRenglonKg(envases[i]));
        f.setAttribute('aria-label', `Envase ${i + 1}`);
        f.querySelector('[data-accion="quitarEnvase"]').disabled = filas.length === 1;
    });
    document.getElementById('modal_envase_agregar').disabled = filas.length >= F.MAX_ENVASES;
    document.getElementById('modal_envases_total').textContent = fmtNum(F.totalKg(envases));
    if (document.getElementById('modal_current_module').value === '3') return;
    const tm = F.totalTM(envases);
    document.getElementById('modal_qty').value = tm > 0 ? String(tm) : '';
    window.updateQtyCO2Preview();
};

// ---- Tránsito interno, sugerencias y documentos ----
window.cambiarTransitoInterno = function() {
    document.getElementById('modal_destino_wrap').classList.toggle('hidden', document.getElementById('modal_transito').value !== 'si');
};

// Código ASHRAE y nombre comercial según la sustancia. No pisa lo que la persona ya corrigió.
function aplicarSugerencias(nombreCatalogo) {
    const s = window.formularioImportacion.sugerencias(nombreCatalogo);
    [['modal_ashrae', s.codigoAshrae], ['modal_nombre_comercial', s.nombreComercial]].forEach(([id, valor]) => {
        const el = document.getElementById(id);
        if (el.value.trim() !== '' && el.value !== el.dataset.sugerido) return;
        el.value = valor;
        el.dataset.sugerido = valor;
    });
}

const DOCS_SOLO_EQUIPOS = ['taller', 'contrato'];

function prepararDocumentosDelModal(mod) {
    const F = window.formularioImportacion;
    DOCS_SOLO_EQUIPOS.forEach(t => document.getElementById(`modal_doc_${t}_wrap`).classList.toggle('hidden', mod !== '3'));
    document.getElementById('modal_doc_ficha_nombre').textContent = F.nombreAdjunto('ficha', mod);
    document.getElementById('modal_docs_demo').classList.toggle('hidden', !!(window.esModoApi && window.esModoApi()));
}

function leerDocumentos(mod) {
    const docs = [];
    window.formularioImportacion.documentosDe(mod).forEach(tipo => {
        Array.from(document.getElementById(`modal_doc_${tipo}`).files || []).forEach(archivo => docs.push({ tipo, archivo }));
    });
    return docs;
}

// Botón "Quitar" de cada campo de documentos: se ve solo con archivos elegidos (Cancelar en el selector del
// navegador conserva la selección anterior) y vacía la selección junto con su error.
function actualizarQuitarArchivos() {
    document.querySelectorAll('[data-accion="quitarArchivosDoc"]').forEach(boton => {
        const campo = document.getElementById(boton.dataset.campo);
        boton.classList.toggle('hidden', !(campo && campo.files && campo.files.length > 0));
    });
}

window.quitarArchivosDoc = function(id) {
    const campo = document.getElementById(id);
    if (!campo) return;
    const p = document.getElementById('modal_error');
    if (p && p.dataset.campo === id) limpiarErrorDeCampo();
    campo.value = '';
    actualizarQuitarArchivos();
    // El botón se oculta: el foco vuelve al campo para no perder el lugar al usar el teclado.
    campo.focus();
};

document.addEventListener('change', e => {
    if (e.target && /^modal_doc_\w+$/.test(e.target.id || '')) actualizarQuitarArchivos();
});

// ---- Error junto al campo ----
function limpiarErrorDeCampo() {
    const p = document.getElementById('modal_error');
    if (!p) return;
    const el = document.getElementById(p.dataset.campo);
    if (el) {
        el.removeAttribute('aria-invalid');
        if (p.dataset.describe) el.setAttribute('aria-describedby', p.dataset.describe);
        else el.removeAttribute('aria-describedby');
    }
    p.remove();
}

function mostrarErrorDeCampo(id, mensaje) {
    limpiarErrorDeCampo();
    const el = document.getElementById(id);
    if (!el) { customAlert('Revisa el formulario', mensaje, 'error'); return; }
    const p = document.createElement('p');
    p.id = 'modal_error';
    p.className = 'text-xs font-semibold text-red-600 mt-1';
    p.setAttribute('role', 'alert');
    p.dataset.campo = id;
    p.dataset.describe = el.getAttribute('aria-describedby') || '';
    p.textContent = mensaje;
    el.insertAdjacentElement('afterend', p);
    el.setAttribute('aria-invalid', 'true');
    el.setAttribute('aria-describedby', `modal_error ${p.dataset.describe}`.trim());
    el.focus();
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
}

// Al corregir el campo marcado se quita su error.
['input', 'change'].forEach(tipo => document.addEventListener(tipo, e => {
    const p = document.getElementById('modal_error');
    if (p && e.target && e.target.id === p.dataset.campo) limpiarErrorDeCampo();
}));

const CAMPO_ID = {
    personaAutorizada: 'modal_persona', dniAutorizada: 'modal_dni', tipoSustancia: 'modal_sus_tipo', codigoAshrae: 'modal_ashrae',
    nombreQuimico: 'modal_nombre_quimico', nombreComercial: 'modal_nombre_comercial', tipoUso: 'modal_tipo_uso', fabricante: 'modal_fabricante',
    paisFabricacion: 'modal_pais_fabricacion', envases: 'modal_envase_agregar', paisProcedencia: 'modal_pais_procedencia', proveedor: 'modal_proveedor',
    proveedorDireccion: 'modal_proveedor_direccion', proveedorCorreo: 'modal_proveedor_correo', factura: 'modal_factura', medio: 'modal_medio',
    puertoEmbarque: 'modal_puerto', aduanaIngreso: 'modal_aduana_ingreso', aduanaAforo: 'modal_aduana_aforo', almacenFiscal: 'modal_almacen',
    agenciaAduanera: 'modal_agencia', transitoInterno: 'modal_transito', destinoFinal: 'modal_destino'
};
const CAMPO_ENVASE = { envaseTipo: 'tipo', envaseDescripcion: 'descripcion', envaseCantidad: 'cantidad', envasePeso: 'peso' };

function idDeCampo(campo, fila) {
    if (!CAMPO_ENVASE[campo]) return CAMPO_ID[campo];
    const f = filasEnvase()[fila];
    return f ? `modal_env_${f.dataset.envase}_${CAMPO_ENVASE[campo]}` : 'modal_envase_agregar';
}

function leerFormulario(mod) {
    const v = id => document.getElementById(id).value;
    const transito = v('modal_transito');
    return {
        personaAutorizada: v('modal_persona'),
        dniAutorizada: v('modal_dni'),
        sustancia: mod === '3' ? null : {
            tipo: v('modal_sus_tipo'), codigoAshrae: v('modal_ashrae'), nombreQuimico: v('modal_nombre_quimico'), nombreComercial: v('modal_nombre_comercial'),
            tipoUso: v('modal_tipo_uso'), fabricante: v('modal_fabricante'), paisFabricacion: v('modal_pais_fabricacion')
        },
        envases: mod === '3' ? null : leerEnvases(),
        paisProcedencia: v('modal_pais_procedencia'),
        proveedor: { nombre: v('modal_proveedor'), direccion: v('modal_proveedor_direccion'), correo: v('modal_proveedor_correo'), factura: v('modal_factura') },
        transporte: { medio: v('modal_medio'), puertoEmbarque: v('modal_puerto') },
        ingreso: {
            aduanaIngreso: v('modal_aduana_ingreso'), aduanaAforo: v('modal_aduana_aforo'), almacenFiscal: v('modal_almacen'), agenciaAduanera: v('modal_agencia'),
            transitoInterno: transito === '' ? null : transito === 'si', destinoFinal: v('modal_destino')
        }
    };
}

// Primer problema que se puede señalar antes de enviar: { id, mensaje } o null.
async function revisarModal(data, documentos) {
    const F = window.formularioImportacion;
    const r = F.preparar(data.form, data.module, data.qty);
    if (r.error) return { id: idDeCampo(r.campo, r.fila), mensaje: r.error };
    if (!isValidISODate(data.orderDate)) return { id: 'modal_order_date', mensaje: 'Capture una fecha de orden válida.' };
    if (!data.substance) return { id: `modal_type_select_mod${data.module}`, mensaje: 'Selecciona una sustancia del catálogo.' };
    const cantidad = window.validateQty(data.qty, data.module);
    if (cantidad) return { id: 'modal_qty', mensaje: cantidad };
    if (!data.arrivalDate) return { id: 'modal_arrival_date', mensaje: `Falta: ${F.ETIQUETAS.fechaLlegada}.` };
    if (!isValidISODate(data.arrivalDate)) return { id: 'modal_arrival_date', mensaje: 'La fecha de llegada no es válida.' };
    if (data.arrivalDate < data.orderDate) return { id: 'modal_arrival_date', mensaje: 'La fecha de llegada no puede ser anterior a la fecha de orden.' };
    // En la pantalla la factura y la ficha son obligatorias.
    const falta = F.ESPERADOS.find(t => !documentos.some(d => d.tipo === t));
    if (falta) return { id: `modal_doc_${falta}`, mensaje: `Falta: ${F.nombreAdjunto(falta, data.module)}.` };
    if (documentos.length > F.MAX_ADJUNTOS) return { id: `modal_doc_${documentos[F.MAX_ADJUNTOS].tipo}`, mensaje: `Solo se pueden adjuntar ${F.MAX_ADJUNTOS} documentos por solicitud.` };
    for (const d of documentos) {
        const error = await F.revisarArchivo(d.archivo, 0);
        if (error) return { id: `modal_doc_${d.tipo}`, mensaje: `${F.nombreDe(d.archivo)}: ${error}` };
    }
    return null;
}

// Reinicia los campos del apartado 3 y llena la lista de gases.
function resetEquipmentFields() {
    document.getElementById('modal_condition').value = 'nuevo';
    document.getElementById('modal_brand').value = '';
    document.getElementById('modal_origin').value = '';
    document.getElementById('modal_product_desc').value = '';
    document.getElementById('modal_gas_charge').value = '';
    document.getElementById('modal_gas_other').value = '';
    document.getElementById('modal_gas_select').innerHTML = window.gasOptions()
        .map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
    onEquipmentGasChange();
}

window.onEquipmentConditionChange = function() { onEquipmentGasChange(); };

// Muestra el campo de texto libre si el gas es "Otro" y avisa si un usado trae gas sujeto a cuota.
window.onEquipmentGasChange = function() {
    const gasId = document.getElementById('modal_gas_select').value;
    document.getElementById('modal_gas_other_wrap').classList.toggle('hidden', gasId !== 'otro');
    const rule = window.checkUsedEquipmentRule({ condition: document.getElementById('modal_condition').value, gasSubstanceId: gasId });
    const hint = document.getElementById('modal_equipment_hint');
    hint.className = 'text-xs font-semibold ' + (rule ? 'text-red-600' : 'text-purple-700');
    hint.innerText = rule || (gasId ? window.regulatedLabel({ gasSubstanceId: gasId }) : '');
};

// Botón que abrió la ventana: al cerrarla recupera el foco.
let abridorDelModal = null;

window.closeModal = function() {
    document.getElementById('import-modal').classList.add('hidden');
    if (abridorDelModal && abridorDelModal.isConnected) abridorDelModal.focus();
    abridorDelModal = null;
};

// Lo último elegido en este formulario. Se recuerda aparte porque, al teclear el año, la fecha pasa por años
// sin cuota (0002, 0020…) y la lista se vacía por un momento.
let sustanciaElegida = '';

// Llena la lista y conserva lo que ya estaba elegido. Si lo elegido ya no está (por ejemplo, sin cuota en
// el año de la nueva fecha) queda sin elegir: nunca se cambia por otra sustancia sin avisar.
// Devuelve true si hay que llenar los datos que dependen de la sustancia (elección nueva).
function llenarSustancias(sel, opciones, previa) {
    sel.innerHTML = opciones.map(o => `<option value="${escapeHtml(o.valor)}">${escapeHtml(o.texto)}</option>`).join('');
    if (!previa) return true;
    if (opciones.some(o => o.valor === previa)) {
        sel.value = previa;
        const mod = document.getElementById('modal_current_module').value;
        const sub = window.appState.substances.find(s => s.name === previa && String(s.module) === mod);
        document.getElementById('modal_tariff').value = sub ? sub.tariff : '';
        return false;
    }
    sel.insertAdjacentHTML('afterbegin', '<option value="" disabled selected>Elige de nuevo la sustancia</option>');
    sel.value = '';
    document.getElementById('modal_tariff').value = '';
    return false;
}

window.onOrderDateOrCompanyChange = function() {
    const mod = document.getElementById('modal_current_module').value;
    const orderDate = document.getElementById('modal_order_date').value;
    const compName = document.getElementById('modal_company').value;
    const computedFY = calculateFiscalYear(orderDate);

    const badge = document.getElementById('modal_computed_fy_badge');
    if (badge) badge.innerText = `Contabiliza en AF ${computedFY}`;

    const lista = document.getElementById(`modal_type_select_mod${mod}`);
    if (lista && lista.value) sustanciaElegida = lista.value;
    const previa = sustanciaElegida;
    if (mod === '1') {
        const sel1 = document.getElementById('modal_type_select_mod1');
        const quotas = window.appState.quotas.filter(q => q.company === compName && Number(q.year) === computedFY && isActive(q) &&
            isActive(window.appState.substances.find(s => s.name === q.substance && String(s.module) === '1')));
        if (quotas.length === 0) {
            sel1.innerHTML = `<option value="" disabled selected>Sin cuota asignada en AF ${computedFY}</option>`;
            document.getElementById('modal_tariff').value = '';
            document.getElementById('mod1_quota_available_text').innerText = 'Asigne primero una cuota a esta empresa en Asignación de Cuota o en el Balance de cuotas.';
        } else {
            const nueva = llenarSustancias(sel1, quotas.map(q => ({ valor: q.substance, texto: `${q.substance} (Cuota: ${q.limit} Ton)` })), previa);
            if (nueva) autoFillTariffAndDetails('1');
            else mostrarCuotaDisponible();
        }
    } else if (mod === '2') {
        const sel2 = document.getElementById('modal_type_select_mod2');
        const subs2 = window.appState.substances.filter(s => String(s.module) === '2' && isActive(s));
        if (llenarSustancias(sel2, subs2.map(s => ({ valor: s.name, texto: s.name })), previa)) autoFillTariffAndDetails('2');
    } else if (mod === '3') {
        const sel3 = document.getElementById('modal_type_select_mod3');
        const subs3 = window.appState.substances.filter(s => String(s.module) === '3' && isActive(s));
        if (llenarSustancias(sel3, subs3.map(s => ({ valor: s.name, texto: s.name })), previa)) autoFillTariffAndDetails('3');
    }
};

// Saldo de la sustancia elegida en el año fiscal de la fecha de orden (apartado 1).
function mostrarCuotaDisponible() {
    const sustancia = document.getElementById('modal_type_select_mod1').value;
    const texto = document.getElementById('mod1_quota_available_text');
    if (!sustancia) { texto.innerText = 'La sustancia que tenías elegida no tiene cuota en ese año fiscal.'; return; }
    const fy = calculateFiscalYear(document.getElementById('modal_order_date').value);
    const bal = getQuotaBalance(document.getElementById('modal_company').value, sustancia, fy);
    texto.innerText = `Cuota disponible (descontando solicitudes pendientes): ${fmtTM(bal.availTM)} Ton (${fmtCO2(bal.availCO2)})`;
}

window.autoFillTariffAndDetails = function(mod) {
    const selectEl = document.getElementById(`modal_type_select_mod${mod}`);
    if (!selectEl || !selectEl.value) return;
    const subObj = window.appState.substances.find(s => s.name === selectEl.value && String(s.module) === String(mod));
    document.getElementById('modal_tariff').value = subObj ? subObj.tariff : '';
    if (String(mod) !== '3') aplicarSugerencias(selectEl.value);

    if (mod === '1') {
        mostrarCuotaDisponible();
    } else if (mod === '3' && subObj && subObj.kind) {
        // Tipo sugerido por el catálogo; la empresa puede cambiarlo
        document.getElementById('modal_item_kind').value = subObj.kind;
    }
    updateQtyCO2Preview();
};

// Muestra el equivalente en TCO2eq de la cantidad escrita (Módulos 1 y 2).
window.updateQtyCO2Preview = function() {
    const mod = document.getElementById('modal_current_module').value;
    const el = document.getElementById('modal_qty_co2_text');
    if (!el) return;
    const sel = document.getElementById(`modal_type_select_mod${mod}`);
    const qty = parseFloat(document.getElementById('modal_qty').value);
    if (mod === '3' || !sel || !sel.value || isNaN(qty)) { el.innerText = ''; return; }
    const co2 = calcCO2(qty, sel.value);
    el.innerText = co2 === null
        ? 'Esta sustancia no tiene factor TCO₂eq (se captura en el Catálogo de Sustancias).'
        : `Equivale a ${fmtCO2(co2)}`;
};

let importEnVuelo = false;

window.handleImportSubmit = async function(e) {
    e.preventDefault();
    if (importEnVuelo) return;
    const mod = document.getElementById('modal_current_module').value;
    const orderDate = document.getElementById('modal_order_date').value;
    const selectEl = document.getElementById(`modal_type_select_mod${mod}`);
    const data = {
        module: mod,
        substance: selectEl ? selectEl.value : '',
        tariff: document.getElementById('modal_tariff').value,
        qty: parseFloat(document.getElementById('modal_qty').value),
        orderDate,
        arrivalDate: document.getElementById('modal_arrival_date').value,
        form: leerFormulario(mod)
    };
    if (mod === '3') {
        data.productDescription = document.getElementById('modal_product_desc').value;
        data.condition = document.getElementById('modal_condition').value;
        data.itemKind = document.getElementById('modal_item_kind').value;
        data.brand = document.getElementById('modal_brand').value;
        data.origin = document.getElementById('modal_origin').value;
        const gasId = document.getElementById('modal_gas_select').value;
        const gasOpt = window.gasOptions().find(o => o.value === gasId);
        data.gasSubstanceId = gasId;
        data.gasLabel = gasId === 'otro' ? document.getElementById('modal_gas_other').value : (gasOpt ? gasOpt.label.replace(' · sujeta a cuota', '') : '');
        data.gasChargeKg = document.getElementById('modal_gas_charge').value;
    }
    const boton = document.getElementById('modal_submit');
    importEnVuelo = true;
    let res;
    try {
        data.documentos = leerDocumentos(mod);
        const problema = await revisarModal(data, data.documentos);
        if (problema) {
            mostrarErrorDeCampo(problema.id, problema.mensaje);
            return;
        }
        limpiarErrorDeCampo();
        if (boton) { boton.disabled = true; boton.textContent = 'Enviando…'; }
        res = await window.submitImportRequest(data);
    } finally {
        importEnVuelo = false;
        if (boton) { boton.disabled = false; boton.textContent = 'Enviar solicitud'; }
    }
    // Si falla, el modal sigue abierto y los campos conservan lo escrito.
    if (!res.ok) {
        customAlert('No se pudo enviar la solicitud', res.error, 'error');
        return;
    }
    closeModal();
    const fallidos = res.documentosFallidos || [];
    // La sesión pudo terminar mientras se subían los documentos: la pantalla de entrar ya está puesta.
    if (window.currentUser()) {
        document.getElementById('global-fiscal-year').value = res.imp.fiscalYear;
        window.renderAll();
    }
    if (fallidos.length) {
        // La solicitud ya quedó guardada: no se debe enviar otra vez.
        customAlert('Solicitud enviada con documentos pendientes',
            `La solicitud ${res.imp.requestFolio} sí se envió; no la captures de nuevo. No se subieron estos documentos: ${window.textoDocumentosFallidos(fallidos)} Agrégalos con "Agregar documentos" en Mis solicitudes.`, 'warning');
        return;
    }
    showToast(`Solicitud ${res.imp.requestFolio} enviada. El Jefe UTOH la revisará.`);
};

// Acciones de index.html (modal de importación).
window.registrarAccion('handleImportSubmit', (el, e) => window.handleImportSubmit(e));
window.registrarAccion('autoFillTariffAndDetails', el => window.autoFillTariffAndDetails(el.dataset.modulo));
// Mientras se envía no se cierra: el resultado se muestra al terminar.
window.registrarAccion('closeModal', () => { if (!importEnVuelo) window.closeModal(); });
window.registrarAccion('quitarEnvase', el => window.quitarEnvase(el.dataset.fila));
window.registrarAccion('quitarArchivosDoc', el => window.quitarArchivosDoc(el.dataset.campo));
window.registrarAccion('cambiarTipoEnvase', el => window.cambiarTipoEnvase(el));
window.registrarAccionesSimples(['agregarEnvase', 'recalcularEnvases', 'cambiarTransitoInterno']);
window.registrarAccionesSimples(['openContextImportModal', 'onOrderDateOrCompanyChange', 'onEquipmentConditionChange', 'onEquipmentGasChange', 'updateQtyCO2Preview']);
