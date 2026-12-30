/* Comprobante digital con QR y verificador de folio. */

// =========================================================================
// 12. COMPROBANTE DIGITAL BANCARIO CON QR Y ENTREGA DUAL (ADMIN + EMPRESA)
// =========================================================================
// Muestra el QR de consulta; sin liga (rechazada, anulada o sin código de firma) oculta la caja y borra
// el dibujo y la liga anteriores para no dejar el QR de otro comprobante.
window.mostrarQrComprobante = function(verifyUrl) {
    const caja = document.getElementById('rec_qr_box');
    const canvas = document.getElementById('receipt-qr-canvas');
    const enlace = document.getElementById('rec_qr_link');
    if (caja) caja.classList.toggle('hidden', !verifyUrl);
    if (verifyUrl) {
        if (canvas) window.dibujarQr(canvas, verifyUrl, 180);
        if (enlace) enlace.href = verifyUrl;
        return;
    }
    if (canvas && canvas.getContext) {
        const ctx = canvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (enlace) enlace.removeAttribute('href');
};

// La empresa solo consulta lo suyo. En el modo conectado la API ya manda nada más lo propio.
function puedeVerComprobante(imp) {
    const propia = getMonitoredCompanyFilter();
    const u = window.currentUser();
    return !(u && u.role === 'empresa') || imp.company === propia;
}

window.openReceiptById = function(impId, mode = 'both') {
    const imp = window.appState.imports.find(x => x.id === impId && puedeVerComprobante(x));
    if (!imp) return;
    const status = window.importStatus(imp);
    if (status === 'pendiente') {
        customAlert('Solicitud en revisión', 'La solicitud sigue pendiente de resolución por la Jefatura. Aún no hay comprobante.', 'info');
        return;
    }
    if (status === 'cancelada') {
        customAlert('Solicitud cancelada', 'La empresa canceló esta solicitud. No genera comprobante.', 'info');
        return;
    }
    const rejected = status === 'rechazada';
    const annulled = status === 'anulada';
    if (!rejected && !imp.trackingNumber) {
        customAlert('Sin autorización', 'La solicitud aún no tiene autorización.', 'info');
        return;
    }

    // Título, folio y bloques según el estado
    document.getElementById('rec_title').innerText = rejected ? 'Resolución de rechazo' : 'Comprobante Oficial de Registro de Importación';
    document.getElementById('rec_folio_label').innerText = rejected ? 'Folio de la Solicitud' : 'Número de Seguimiento / Folio Oficial';
    document.getElementById('rec_annulled_banner').classList.toggle('hidden', !annulled);
    document.getElementById('rec_dual_banner').classList.toggle('hidden', rejected || annulled);
    document.getElementById('rec_seal_box').classList.toggle('hidden', rejected);
    renderResolutionBlock(imp, status);
    window.renderReceiptForm(imp);
    document.getElementById('rec_condiciones').classList.toggle('hidden', rejected || annulled);

    document.getElementById('rec_tracking_number').innerText = rejected ? (imp.requestFolio || '---') : (imp.trackingNumber || 'UTOH-2026-M1-000000');
    document.getElementById('rec_company').innerText = imp.company;
    document.getElementById('rec_module').innerText = `${moduleName(imp.module)} (AF ${imp.fiscalYear})`;
    document.getElementById('rec_substance').innerText = imp.module === '3' && imp.productDescription
        ? `${imp.type} - ${imp.productDescription}`
        : imp.type;
    document.getElementById('rec_tariff').innerText = imp.tariff || 'S/N';
    document.getElementById('rec_qty_label').innerText = `Cantidad Registrada (${imp.module === '3' ? 'Unidades' : 'TM'}):`;
    document.getElementById('rec_qty').innerText = imp.module === '3' ? fmtNum(imp.qty, 0) : fmtTM(imp.qty);
    const co2Row = document.getElementById('rec_qty_co2_row');
    co2Row.classList.toggle('hidden', String(imp.module) === '3');
    document.getElementById('rec_qty_co2').innerText = fmtCO2Num(calcImpCO2(imp));
    document.getElementById('rec_order_date').innerText = `${imp.orderDate} (AF ${imp.fiscalYear})`;
    document.getElementById('rec_arrival_date').innerText = imp.arrivalDate || 'Pendiente';
    // Acuse del administrador: quien resolvió la solicitud (en la anulada, quien la anuló)
    const resolvio = (annulled && imp.anulacion && imp.anulacion.by) || (imp.resolution && imp.resolution.by) || '';
    document.getElementById('rec_user').textContent = resolvio || 'Sin registro de quién resolvió';
    document.getElementById('rec_company_recipient').innerText = imp.company;
    document.getElementById('rec_auth_hash').innerText = imp.authCode || '---';

    const qBreakdown = document.getElementById('rec_quota_breakdown');
    if (String(imp.module) === '1' && status === 'aprobada') {
        qBreakdown.classList.remove('hidden');
        const bal = getQuotaBalance(imp.company, imp.type, imp.fiscalYear);
        document.getElementById('rec_quota_limit').innerText = fmtTM(bal.limitTM);
        document.getElementById('rec_quota_used').innerText = fmtTM(bal.usedTM);
        document.getElementById('rec_quota_remaining').innerText = fmtTM(bal.remTM);
        document.getElementById('rec_quota_limit_co2').innerText = fmtCO2Num(bal.limitCO2);
        document.getElementById('rec_quota_used_co2').innerText = fmtCO2Num(bal.usedCO2);
        document.getElementById('rec_quota_remaining_co2').innerText = fmtCO2Num(bal.remCO2);
    } else {
        qBreakdown.classList.add('hidden');
    }

    // Código QR: liga a verificar.html con los datos del comprobante
    window.mostrarQrComprobante(rejected || annulled ? '' : buildVerifyUrl(imp));
    // Desde file:// (doble clic) la liga no abre en un celular: solo funciona publicada en un sitio web.
    const qrNote = document.getElementById('rec_qr_note');
    if (qrNote) qrNote.classList.toggle('hidden', /^https?:$/.test(window.location.protocol));

    switchReceiptCopyMode(mode);
    document.getElementById('receipt-modal').classList.remove('hidden');
};

// Secciones del formulario oficial en el comprobante. Todo dato entra con textContent.
// Nunca muestra el nombre ni el DNI de la persona autorizada.
window.renderReceiptForm = function(imp) {
    const box = document.getElementById('rec_formulario');
    if (!box) return;
    box.replaceChildren();
    const mk = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
    const secciones = window.formularioImportacion.secciones(imp);
    if (secciones.length === 0) {
        box.append(mk('p', 'text-gray-500 border border-gray-200 rounded-xl p-3.5', 'Solicitud anterior al formulario'));
        return;
    }
    const holder = mk('div', 'border border-gray-200 rounded-xl p-3.5 space-y-3');
    secciones.forEach(s => {
        const sec = mk('div', 'rec-seccion');
        sec.append(mk('div', 'text-xs font-bold text-slate-800 uppercase tracking-wider mb-1', s.titulo));
        if (s.envases) {
            const tabla = mk('table', 'w-full text-xs');
            const fila = (celda, valores, cls) => {
                const tr = mk('tr', cls);
                valores.forEach((v, i) => tr.append(mk(celda, 'py-1 ' + (i ? 'text-right pl-2' : 'text-left'), v)));
                return tr;
            };
            const cabeza = mk('thead');
            cabeza.append(fila('th', ['Envase', 'Cantidad', 'Peso neto (kg)', 'Total (kg)'], 'text-gray-500 border-b border-gray-200'));
            const cuerpo = mk('tbody');
            s.envases.forEach(e => cuerpo.append(fila('td', [e.nombre, fmtNum(e.cantidad, 0), fmtNum(e.pesoKg), fmtNum(e.totalKg)], 'border-b border-gray-100')));
            cuerpo.append(fila('td', ['Peso neto total', '', '', fmtNum(s.totalKg)], 'font-bold'));
            tabla.append(cabeza, cuerpo);
            sec.append(tabla);
        }
        s.filas.forEach(([etiqueta, valor]) => {
            const d = mk('div', 'flex justify-between gap-3 border-b border-gray-100 py-1');
            d.append(mk('span', 'text-gray-500 shrink-0', etiqueta + ':'), mk('span', 'font-semibold text-gray-900 text-right break-words min-w-0', valor === null || valor === undefined || valor === '' ? '—' : String(valor)));
            sec.append(d);
        });
        holder.append(sec);
    });
    box.append(holder);
};

// Bloque "Resolución" del comprobante. Todo dato entra con textContent.
window.renderResolutionBlock = function(imp, status) {
    const box = document.getElementById('rec_resolution');
    if (!box) return;
    box.replaceChildren();
    const mk = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
    const row = (label, value, mono) => {
        const d = mk('div', 'flex justify-between gap-3 border-b border-gray-200 pb-1');
        d.append(mk('span', 'text-gray-500', label), mk('span', 'font-semibold text-gray-900 text-right break-all' + (mono ? ' font-mono' : ''), value));
        return d;
    };
    const section = (title, r, st) => {
        const wrap = mk('div', 'space-y-1.5 text-xs');
        wrap.append(mk('div', 'text-xs font-bold text-slate-800 uppercase tracking-wider', title));
        wrap.append(row('Estado:', window.STATUS_LABELS[st] || String(st)));
        if (!r) return wrap;
        wrap.append(row('Motivo:', r.reason || '---'));
        wrap.append(row('Resuelto por:', r.by || '---'));
        wrap.append(row('Fecha:', r.at ? window.formatDateTimeMX(r.at) : '---'));
        const apiMode = !!(window.esModoApi && window.esModoApi());
        // En modo API la firma completa vive en el servidor: solo se muestra el código corto.
        if (apiMode ? r.migrated : (r.migrated || !r.signature)) {
            wrap.append(mk('div', 'text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2', 'Registro migrado de la versión anterior (sin firma)'));
        } else {
            wrap.append(row('Firma digital:', r.short || '---', true));
            if (!apiMode) {
                const btn = mk('button', 'px-2.5 py-1 bg-white border border-gray-300 rounded text-[11px] font-bold text-gray-700 hover:bg-gray-100', 'Copiar firma completa');
                btn.type = 'button';
                btn.addEventListener('click', () => window.copyResolutionSignature(r.signature));
                wrap.append(btn);
            }
        }
        return wrap;
    };
    const holder = mk('div', 'text-xs bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3');
    if (status === 'anulada') {
        holder.append(section('Resolución original', imp.resolution, 'aprobada'));
        holder.append(section('Anulación', imp.anulacion, 'anulada'));
    } else {
        holder.append(section('Resolución', imp.resolution, status));
    }
    if (imp.validUntil && status === 'aprobada') {
        holder.append(row('Vigente hasta:', imp.validUntil));
    }
    box.append(holder);
};

window.copyTextFallback = function(text, done) {
    const tmp = document.createElement('input');
    tmp.value = String(text);
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    document.body.removeChild(tmp);
    if (done) done();
};

window.copyResolutionSignature = function(text) {
    const done = () => showToast('Firma digital copiada');
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text)).then(done, () => window.copyTextFallback(text, done));
    } else {
        window.copyTextFallback(text, done);
    }
};

// Detalle de la resolución (al hacer clic en la insignia de estado).
window.showResolutionDetail = function(impId) {
    const imp = window.appState.imports.find(x => x.id === impId);
    if (!imp) return;
    const status = window.importStatus(imp);
    const part = (title, r) => r ? [
        title,
        'Motivo: ' + (r.reason || '---'),
        'Por: ' + (r.by || '---'),
        'Fecha: ' + (r.at ? window.formatDateTimeMX(r.at) : '---'),
        'Firma: ' + (r.short || (r.migrated ? 'Registro migrado (sin firma)' : '---'))
    ].join('\n') : '';
    const lines = ['Estado: ' + (window.STATUS_LABELS[status] || status)];
    if (status === 'anulada') {
        lines.push(part('Resolución original', imp.resolution), part('Anulación', imp.anulacion));
    } else if (imp.resolution) {
        lines.push(part('Resolución', imp.resolution));
    } else {
        lines.push('Sin resolución registrada.');
    }
    customAlert('Detalle del estado', lines.filter(Boolean).join('\n\n'), 'info', { htmlContainer: 'swal-pre-line' });
};

window.switchReceiptCopyMode = function(mode) {
    const adminBox = document.getElementById('rec_seal_admin_box');
    const compBox = document.getElementById('rec_seal_company_box');
    const badge = document.getElementById('rec_copy_badge');

    document.getElementById('btn_copy_both').className = mode === 'both' ? 'px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-600 text-white' : 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-gray-700 hover:bg-gray-100';
    document.getElementById('btn_copy_admin').className = mode === 'admin' ? 'px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-600 text-white' : 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-gray-700 hover:bg-gray-100';
    document.getElementById('btn_copy_company').className = mode === 'company' ? 'px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-600 text-white' : 'px-2.5 py-1 rounded-md text-[11px] font-semibold text-gray-700 hover:bg-gray-100';

    if (mode === 'admin') {
        adminBox.classList.remove('hidden');
        compBox.classList.add('hidden');
        badge.innerText = 'EJEMPLAR ADMINISTRADOR';
    } else if (mode === 'company') {
        adminBox.classList.add('hidden');
        compBox.classList.remove('hidden');
        badge.innerText = 'EJEMPLAR EMPRESA IMPORTADORA';
    } else {
        adminBox.classList.remove('hidden');
        compBox.classList.remove('hidden');
        badge.innerText = 'DOBLE EJEMPLAR OFICIAL';
    }
};

window.closeReceiptModal = function() {
    document.getElementById('receipt-modal').classList.add('hidden');
};

window.copyTrackingFolio = function() {
    const text = document.getElementById('rec_tracking_number').innerText;
    const tempInput = document.createElement('input');
    tempInput.value = text;
    document.body.appendChild(tempInput);
    tempInput.select();
    document.execCommand('copy');
    document.body.removeChild(tempInput);
    showToast(`Folio copiado: ${text}`);
};

window.openVerifyFolioModal = function() {
    document.getElementById('verify_folio_input').value = '';
    document.getElementById('verify_folio_result').innerHTML = '';
    document.getElementById('verify-folio-modal').classList.remove('hidden');
    document.getElementById('verify_folio_input').focus();
};

window.closeVerifyFolioModal = function() {
    document.getElementById('verify-folio-modal').classList.add('hidden');
};

window.verifyTrackingFolio = function() {
    const val = document.getElementById('verify_folio_input').value.trim().toUpperCase();
    const resDiv = document.getElementById('verify_folio_result');
    if (!val) {
        resDiv.innerHTML = `<div class="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 font-bold">Escriba el folio que desea verificar.</div>`;
        return;
    }
    const found = window.appState.imports.find(i => (i.trackingNumber || '').toUpperCase() === val && puedeVerComprobante(i));
    if (!found) {
        const user = window.currentUser();
        const propio = user && window.ROLE_MODULE[user.role];
        const alcance = propio ? `<div class="mt-1 font-normal">Solo se buscan los folios de tu apartado (${escapeHtml(moduleName(propio))}).</div>` : '';
        resDiv.innerHTML = `<div class="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-bold">❌ No se encontró ningún movimiento con el folio "${escapeHtml(val)}".${alcance}</div>`;
    } else {
        const anulada = window.importStatus(found) === 'anulada';
        resDiv.innerHTML = `
            <div class="p-3.5 ${anulada ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'} border rounded-lg text-xs space-y-1">
                <div class="font-bold ${anulada ? 'text-red-800' : 'text-emerald-900'}">${anulada ? '✗ IMPORTACIÓN ANULADA: este folio ya no autoriza la importación' : '✓ FOLIO OFICIAL VÁLIDO'} (${escapeHtml(found.trackingNumber)})</div>
                <div><b>Empresa:</b> ${escapeHtml(found.company)}</div>
                <div><b>Sustancia/Equipo:</b> ${escapeHtml(found.type)} (${escapeHtml(found.tariff)})</div>
                <div><b>Cantidad:</b> ${found.module === '3' ? fmtNum(found.qty, 0) : fmtTM(found.qty)} ${found.module === '3' ? 'Unidades' : 'Ton'} | <b>AF:</b> ${escapeHtml(found.fiscalYear)}</div>
                <button data-accion="abrirComprobanteDesdeVerificacion" data-id="${escapeHtml(found.id)}" class="mt-2 w-full py-1.5 ${anulada ? 'bg-red-600' : 'bg-emerald-600'} text-white rounded font-bold">Abrir Comprobante Completo</button>
            </div>
        `;
    }
};

// Acciones de las plantillas de este archivo y de index.html.
window.registrarAccion('openReceiptById', el => window.openReceiptById(el.dataset.id, el.dataset.modo));
window.registrarAccion('abrirComprobanteDesdeVerificacion', el => { window.closeVerifyFolioModal(); window.openReceiptById(el.dataset.id); });
window.registrarAccion('switchReceiptCopyMode', el => window.switchReceiptCopyMode(el.dataset.modo));
window.registrarAccion('imprimirPagina', () => window.print());
window.registrarAccionesSimples(['closeReceiptModal', 'copyTrackingFolio', 'openVerifyFolioModal', 'closeVerifyFolioModal', 'verifyTrackingFolio']);
