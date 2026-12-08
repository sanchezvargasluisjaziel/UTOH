/* Pantalla pública de verificación de un comprobante (verificar.html): lee el QR y lo compara con los registros locales. */
(function renderVerification() {
    const STYLES = {
        ok:    'bg-emerald-50 border-emerald-200 text-emerald-900',
        info:  'bg-amber-50 border-amber-200 text-amber-900',
        error: 'bg-red-50 border-red-200 text-red-800'
    };

    function setStatus(kind, title, text) {
        const box = document.getElementById('status');
        box.className = `mx-5 mt-5 p-3.5 rounded-xl border text-xs ${STYLES[kind]}`;
        box.replaceChildren();
        const t = document.createElement('div');
        t.className = 'font-bold text-sm mb-0.5';
        t.textContent = title;
        const p = document.createElement('div');
        p.textContent = text;
        box.append(t, p);
    }

    function addField(label, value) {
        const row = document.createElement('div');
        row.className = 'flex justify-between gap-4 py-2';
        const dt = document.createElement('dt');
        dt.className = 'text-gray-500 shrink-0';
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.className = 'font-semibold text-gray-900 text-right break-words';
        dd.textContent = value;
        row.append(dt, dd);
        document.getElementById('fields').append(row);
    }

    const stLabel = s => Object.prototype.hasOwnProperty.call(STATUS_LABELS, s) ? STATUS_LABELS[s] : String(s);

    const param = new URLSearchParams(window.location.search).get('d');
    const rec = decodeReceiptPayload(param);
    if (!rec) {
        setStatus('error', 'QR no válido', 'El código escaneado está incompleto o no corresponde a un comprobante del sistema UTOH.');
        return;
    }

    const isUnits = rec.module === '3';
    document.getElementById('folio').textContent = rec.folio;
    addField('Empresa importadora', rec.company);
    addField('Apartado', moduleName(rec.module));
    addField(isUnits ? 'Equipo / aparato' : 'Sustancia', rec.type);
    if (rec.description) addField('Descripción', rec.description);
    addField('Fracción arancelaria', rec.tariff || 'S/N');
    addField(isUnits ? 'Cantidad (Unidades)' : 'Cantidad (TM)', isUnits ? fmtNum(rec.qty, 0) : fmtNum(rec.qty));
    if (!isUnits) addField('Equivalente (TCO₂eq)', fmtCO2Num(rec.co2));
    addField('Fecha de orden', rec.orderDate);
    addField('Año fiscal', String(rec.fiscalYear));
    if (rec.status) addField('Estado al emitir', stLabel(rec.status));
    if (rec.fd) addField('Firma digital', rec.fd);
    document.getElementById('details').classList.remove('hidden');
    document.getElementById('status-notice').classList.remove('hidden');

    // Si este navegador tiene los registros del sistema (mismo sitio), se comparan con el QR.
    // Solo lectura: nunca se escribe en localStorage.
    let local = null;
    try {
        const raw = window.localStorage.getItem('utoh_state_v2');
        const saved = raw ? JSON.parse(raw) : null;
        if (saved && Array.isArray(saved.imports)) local = saved.imports.find(i => i && i.trackingNumber === rec.folio) || null;
    } catch (err) {
        local = null;
    }
    if (!local) {
        setStatus('info', 'Datos del comprobante',
            'Estos son los datos con los que se emitió el comprobante. Todavía no es una validación oficial.');
    } else {
        const same = local.company === rec.company && local.type === rec.type &&
            String(local.module) === rec.module && Number(local.qty) === rec.qty &&
            local.orderDate === rec.orderDate && Number(local.fiscalYear) === rec.fiscalYear;
        const currentStatus = local.status || 'aprobada';
        const emitted = rec.status || 'aprobada';
        const changed = currentStatus !== emitted;
        if (changed) {
            const warn = document.getElementById('status-warning');
            warn.textContent = 'El estado actual en este navegador es: ' + stLabel(currentStatus);
            warn.classList.remove('hidden');
            setStatus(currentStatus === 'aprobada' ? 'info' : 'error', 'El estado cambió después de emitirse',
                'Estado al emitir: ' + stLabel(emitted) + '. Estado actual en este navegador: ' + stLabel(currentStatus) + '.');
        } else if (same) {
            setStatus('ok', '✓ Coincide con los registros de este equipo',
                'El folio existe en los registros guardados en este navegador y sus datos son iguales a los del QR.');
        } else {
            setStatus('error', '✕ No coincide con los registros de este equipo',
                'El folio existe aquí, pero sus datos son distintos a los del QR. El comprobante pudo haberse modificado después de emitirse o el QR fue alterado.');
        }
    }
})();
