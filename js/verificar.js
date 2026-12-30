/* Pantalla pública de verificación de un comprobante (verificar.html).
   Con ?c=<código corto> consulta la API y comprueba la firma en el navegador (js/core/verificacion.js).
   Con ?d=<datos> (QR de la demo) lee el QR y lo compara con los registros locales. Esos datos no llevan firma:
   solo se aceptan si la página es la demostración (detectarModo de js/datos/modo.js); en el sistema
   conectado o sin conexión con la API se rechazan como "QR no válido". */
(function renderVerification() {
    const CODIGO_CORTO = /^FD(-[0-9A-F]{4}){4}$/;
    const MENSAJE_NO_CONSULTADO = 'No se pudo consultar el comprobante.';
    const MENSAJE_QR_NO_VALIDO = 'El código escaneado está incompleto o no corresponde a un comprobante del sistema UTOH.';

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

    function addField(label, value, listId = 'fields') {
        const row = document.createElement('div');
        row.className = 'flex justify-between gap-4 py-2';
        const dt = document.createElement('dt');
        dt.className = 'text-gray-500 shrink-0';
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.className = 'font-semibold text-gray-900 text-right break-words';
        dd.textContent = value;
        row.append(dt, dd);
        document.getElementById(listId).append(row);
    }

    const stLabel = s => Object.prototype.hasOwnProperty.call(STATUS_LABELS, s) ? STATUS_LABELS[s] : String(s);

    const consulta = new URLSearchParams(window.location.search);
    if (consulta.has('c')) {
        window.verificacionLista = verificarConApi(consulta.get('c'));
        return;
    }
    window.verificacionLista = verificarDatosDemo(consulta.get('d'));

    async function verificarDatosDemo(param) {
        const rec = decodeReceiptPayload(param);
        if (!rec) {
            setStatus('error', 'QR no válido', MENSAJE_QR_NO_VALIDO);
            return;
        }
        setStatus('info', 'Consultando…', 'Se está revisando el código escaneado.');
        let modo;
        try {
            modo = typeof window.detectarModo === 'function' ? await window.detectarModo() : 'sin-conexion';
        } catch (err) {
            modo = 'sin-conexion';
        }
        if (modo !== 'demo') {
            setStatus('error', 'QR no válido', 'Este código no lleva la firma del sistema UTOH. Los comprobantes del sistema se verifican con su código de firma.');
            return;
        }
        mostrarDatosDemo(rec);
    }

    function mostrarDatosDemo(rec) {
        const isUnits = rec.module === '3';
        document.getElementById('folio').textContent = rec.folio;
        addField('Empresa importadora', rec.company);
        addField('Apartado', moduleName(rec.module));
        addField(isUnits ? 'Equipo / aparato' : 'Sustancia', rec.type);
        if (rec.description) addField('Descripción', rec.description);
        addField('Fracción arancelaria', rec.tariff || 'S/N');
        addField(isUnits ? 'Cantidad (Unidades)' : 'Cantidad (TM)', isUnits ? fmtNum(rec.qty, 0) : fmtTM(rec.qty));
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
    }

    async function leerJson(res) {
        try { return await res.json(); } catch (err) { return null; }
    }

    function mensajeDe(cuerpo, porDefecto) {
        return cuerpo && typeof cuerpo.error === 'string' && cuerpo.error ? cuerpo.error : porDefecto;
    }

    // Cada cadena de la API se muestra con textContent (addField); nada se inserta como HTML.
    function mostrarFirmado(resp) {
        const f = resp.firmado;
        if (!f) return;
        addField('Folio', f.folio === null || f.folio === undefined ? 'Sin folio' : String(f.folio), 'fields-firmado');
        addField('Decisión', String(f.decision), 'fields-firmado');
        addField('Motivo', String(f.motivo), 'fields-firmado');
        addField('Firmó', String(f.usuario), 'fields-firmado');
        addField('Fecha de la firma', String(f.fecha), 'fields-firmado');
        addField('Objeto firmado', String(f.objeto), 'fields-firmado');
        if (f.tipo_objeto) addField('Tipo de objeto', String(f.tipo_objeto), 'fields-firmado');
        addField('Código de la firma', String(resp.codigoCorto), 'fields-firmado');
        if (resp.idLlave) addField('Llave', String(resp.idLlave), 'fields-firmado');
        document.getElementById('firmado').classList.remove('hidden');
    }

    // Datos vivos: no los cubre la firma, solo se comprobó que no contradigan folio y decisión.
    function mostrarVigente(resp) {
        const c = resp.comprobante;
        const folio = (c && c.folio) || (resp.firmado && resp.firmado.folio) || '';
        if (!c && !folio) return;
        document.getElementById('folio').textContent = folio || 'Sin folio';
        if (c) {
            const unidades = c.apartado === '3';
            document.getElementById('titulo-actual').classList.remove('hidden');
            addField('Empresa importadora', c.empresa === null ? 'No disponible' : String(c.empresa));
            addField('Apartado', moduleName(c.apartado));
            addField(unidades ? 'Equipo / aparato' : 'Sustancia', String(c.sustancia));
            if (c.descripcion) addField('Descripción', String(c.descripcion));
            addField('Fracción arancelaria', c.fraccion || 'S/N');
            addField(unidades ? 'Cantidad (Unidades)' : 'Cantidad (TM)', unidades ? fmtNum(c.cantidad, 0) : fmtTM(c.cantidad));
            if (!unidades && c.tco2 !== null) addField('Equivalente (TCO₂eq)', fmtCO2Num(c.tco2));
            addField('Fecha de orden', String(c.fechaOrden));
            addField('Año fiscal', String(c.anioFiscal));
            addField('Estado actual', stLabel(c.estadoActual));
        }
        if (resp.fechaOriginal) addField('Fecha original de la resolución', String(resp.fechaOriginal));
        document.getElementById('details').classList.remove('hidden');
    }

    // La decisión ya no es la vigente (por ejemplo, se anuló): se avisa aparte del resultado de la firma.
    function avisarCambioDeEstado(c) {
        if (!c || c.estadoActual === c.decision) return;
        const warn = document.getElementById('status-warning');
        warn.textContent = 'El estado cambió después de emitirse. Estado al firmar: ' + stLabel(c.decision) + '. Estado actual: ' + stLabel(c.estadoActual) + '.';
        warn.classList.remove('hidden');
    }

    async function verificarConApi(codigo) {
        if (!CODIGO_CORTO.test(String(codigo))) {
            setStatus('error', 'QR no válido', MENSAJE_QR_NO_VALIDO);
            return;
        }
        setStatus('info', 'Consultando…', 'Se está comprobando la firma de este comprobante.');
        let resResolucion;
        let resLlave;
        try {
            const opciones = { method: 'GET', credentials: 'same-origin', headers: { accept: 'application/json' } };
            [resResolucion, resLlave] = await Promise.all([
                fetch('/api/v1/verificar/' + codigo, opciones),
                fetch('/api/v1/llave-publica', opciones)
            ]);
        } catch (err) {
            setStatus('error', MENSAJE_NO_CONSULTADO, 'Revisa tu conexión e intenta de nuevo.');
            return;
        }
        const cuerpo = await leerJson(resResolucion);
        if (resResolucion.status === 404) {
            setStatus('error', 'No se encontró el comprobante.', 'El código no corresponde a ninguna resolución del sistema.');
            return;
        }
        if (!resResolucion.ok || !cuerpo) {
            setStatus('error', MENSAJE_NO_CONSULTADO, mensajeDe(cuerpo, 'Intenta de nuevo más tarde.'));
            return;
        }
        const resp = cuerpo;
        if (resp.importada) {
            setStatus('info', 'Comprobante histórico', 'Comprobante histórico importado, sin firma verificable.');
            mostrarVigente(resp);
            avisarCambioDeEstado(resp.comprobante);
            return;
        }
        const cuerpoLlave = await leerJson(resLlave);
        if (!resLlave.ok || !cuerpoLlave || typeof cuerpoLlave.pem !== 'string' || typeof cuerpoLlave.idLlave !== 'string') {
            setStatus('error', MENSAJE_NO_CONSULTADO, mensajeDe(cuerpoLlave, 'No se pudo obtener la llave pública.'));
            return;
        }
        const llave = { pem: cuerpoLlave.pem, idLlave: cuerpoLlave.idLlave };
        mostrarVigente(resp);
        avisarCambioDeEstado(resp.comprobante);
        if (resp.codigoCorto !== codigo) {
            setStatus('error', 'Firma no válida', 'El código de la dirección no coincide con el de la resolución recibida.');
            return;
        }
        // Antes de hablar de rotación se comprueba que lo recibido sea lo que el código impreso identifica.
        let codigoRecalculado = null;
        try {
            codigoRecalculado = resp.firmado ? await window.codigoDeFirmado(resp.firmado) : null;
        } catch (err) {
            codigoRecalculado = null;
        }
        if (codigoRecalculado !== codigo) {
            setStatus('error', 'Firma no válida', 'Lo firmado que se recibió no corresponde al código de la dirección. No se debe confiar en este comprobante.');
            return;
        }
        if (window.requiereOtraLlave(resp, llave)) {
            setStatus('info', 'No se puede verificar con la llave actual',
                'Esta resolución se firmó con una llave anterior (' + resp.idLlave + ') y no se puede verificar en el navegador con la llave actual (' + llave.idLlave + '). El contenido coincide con el código de la dirección, pero la firma no se pudo comprobar.');
            return;
        }
        let veredicto;
        try {
            veredicto = await window.verificarComprobante(resp, llave);
        } catch (err) {
            setStatus('error', MENSAJE_NO_CONSULTADO, 'Este navegador no pudo comprobar la firma.');
            return;
        }
        // Con v1 firmado con una llave anterior daría "no válida" (no hay id_llave que detecte la rotación);
        // en producción no hay filas v1 (los datos reales entran por importación con contrato 2).
        if (veredicto === 'valida') {
            mostrarFirmado(resp);
            setStatus('ok', 'Firma válida', 'La firma de la resolución es auténtica y lo firmado no se alteró. Solo cubre lo que aparece en "Lo que cubre la firma"; los datos actuales del comprobante son los vigentes del sistema.');
        } else {
            setStatus('error', 'Firma no válida', 'La firma no corresponde a lo que se muestra. No se debe confiar en este comprobante.');
        }
    }
})();
