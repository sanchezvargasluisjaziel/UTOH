/* Reglas del formulario oficial de solicitud de importación (sin DOM).
   El objeto que se valida tiene la misma forma que `formulario` en la API; en memoria se guarda como `imp.form`
   y los documentos como `imp.adjuntos`. La API es la autoridad: aquí se aplican las mismas reglas y mensajes. */
(function () {
    const ETIQUETAS = {
        personaAutorizada: 'Nombre de la persona autorizada',
        dniAutorizada: 'DNI de la persona autorizada',
        tipoSustancia: 'Tipo de sustancia',
        codigoAshrae: 'Código ASHRAE',
        nombreQuimico: 'Nombre químico',
        nombreComercial: 'Nombre comercial',
        tipoUso: 'Tipo de uso',
        fabricante: 'Fabricante',
        paisFabricacion: 'País de fabricación',
        envases: 'Presentación (envases)',
        envaseTipo: 'Tipo de envase',
        envaseDescripcion: 'Descripción del envase',
        envaseCantidad: 'Cantidad de envases',
        envasePeso: 'Peso neto por envase',
        paisProcedencia: 'País de procedencia',
        proveedor: 'Proveedor',
        proveedorDireccion: 'Dirección del proveedor',
        proveedorCorreo: 'Correo del proveedor',
        factura: 'Número de factura',
        medio: 'Medio de transporte',
        puertoEmbarque: 'Puerto de embarque',
        aduanaIngreso: 'Aduana de ingreso',
        aduanaAforo: 'Aduana de aforo',
        almacenFiscal: 'Almacén fiscal',
        agenciaAduanera: 'Agencia aduanera',
        transitoInterno: 'Tránsito interno',
        destinoFinal: 'Destino final',
        fechaLlegada: 'Fecha prevista de llegada al país'
    };

    const TIPOS_SUSTANCIA = { pura: 'Sustancia pura', mezcla: 'Mezcla' };
    const TIPOS_ENVASE = { lata: 'Lata desechable', cilindro: 'Cilindro desechable', barril: 'Barril o dron', otro: 'Otro' };
    const MEDIOS = { maritimo: 'Marítimo', terrestre: 'Terrestre', aereo: 'Aéreo' };
    const PESOS_SUGERIDOS = [0.8, 6.8, 11.35, 13.6, 22.7];

    const TIPOS_ADJUNTO = {
        factura: 'Factura o proforma',
        ficha: 'Ficha de seguridad',
        taller: 'Constancia de taller',
        contrato: 'Contrato de servicios técnicos',
        poder: 'Poder e identidad de la persona autorizada',
        otro: 'Otro documento'
    };
    const ESPERADOS = ['factura', 'ficha'];
    const MIMES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

    const MAX_ENVASES = 10;
    const MAX_ADJUNTOS = 10;
    const MAX_BYTES = 5 * 1024 * 1024;
    const MAX_NOMBRE = 150;

    const MENSAJES = {
        cantidad: 'La cantidad no coincide con los envases capturados.',
        formato: 'El archivo debe ser PDF, JPG o PNG.',
        tamano: 'El archivo no puede pesar más de 5 MB.',
        maximo: 'La solicitud ya tiene 10 documentos.',
        noPendiente: 'Solo se pueden agregar documentos a una solicitud pendiente.',
        demoSinArchivo: 'La demostración no guarda los archivos, solo su nombre, tipo y tamaño. En el sistema conectado sí se pueden descargar.'
    };

    const CORREO_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const DNI_RE = /^[0-9A-Za-z-]{5,20}$/;

    const tiene = (obj, clave) => Object.prototype.hasOwnProperty.call(obj, clave);
    const objeto = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const texto = v => (v === undefined || v === null ? '' : String(v).trim());
    const textoONulo = v => texto(v) || null;
    // Vacío -> null; lo que no es número queda como NaN para que la validación lo rechace.
    const numero = v => (v === undefined || v === null || texto(v) === '' ? null : Number(v));

    // Deja el formulario con la forma exacta del contrato: sin espacios en los extremos ni campos de más.
    function normalizar(form, modulo) {
        const f = objeto(form);
        const conSustancia = String(modulo) !== '3';
        const s = objeto(f.sustancia);
        const p = objeto(f.proveedor);
        const t = objeto(f.transporte);
        const i = objeto(f.ingreso);
        const transito = typeof i.transitoInterno === 'boolean' ? i.transitoInterno : null;
        return {
            personaAutorizada: texto(f.personaAutorizada),
            dniAutorizada: texto(f.dniAutorizada),
            sustancia: conSustancia ? {
                tipo: texto(s.tipo), codigoAshrae: texto(s.codigoAshrae), nombreQuimico: texto(s.nombreQuimico),
                nombreComercial: texto(s.nombreComercial), tipoUso: texto(s.tipoUso), fabricante: texto(s.fabricante),
                paisFabricacion: texto(s.paisFabricacion)
            } : null,
            envases: conSustancia ? (Array.isArray(f.envases) ? f.envases : []).map(e => {
                const x = objeto(e);
                const tipo = texto(x.tipo);
                return { tipo, descripcion: tipo === 'otro' ? textoONulo(x.descripcion) : null, cantidad: numero(x.cantidad), pesoKg: numero(x.pesoKg) };
            }) : null,
            paisProcedencia: texto(f.paisProcedencia),
            proveedor: { nombre: texto(p.nombre), direccion: texto(p.direccion), correo: texto(p.correo), factura: texto(p.factura) },
            transporte: { medio: texto(t.medio), puertoEmbarque: texto(t.puertoEmbarque) },
            ingreso: {
                aduanaIngreso: texto(i.aduanaIngreso), aduanaAforo: texto(i.aduanaAforo), almacenFiscal: textoONulo(i.almacenFiscal),
                agenciaAduanera: texto(i.agenciaAduanera), transitoInterno: transito,
                destinoFinal: transito === true ? textoONulo(i.destinoFinal) : null
            }
        };
    }

    // Valida un formulario ya normalizado, en el orden del diseño.
    // Devuelve null o { campo, fila, mensaje } (fila: índice del renglón de envases, si aplica).
    function revisar(f, modulo) {
        const falta = (campo, fila) => ({ campo, fila, mensaje: `Falta: ${ETIQUETAS[campo]}.` });
        const invalido = (campo, fila) => ({ campo, fila, mensaje: `${ETIQUETAS[campo]} no es válido.` });
        const txt = (campo, v, max, fila) => (!v ? falta(campo, fila) : (v.length > max ? invalido(campo, fila) : null));
        const opcion = (campo, v, opciones, fila) => (!v ? falta(campo, fila) : (tiene(opciones, v) ? null : invalido(campo, fila)));
        const num = (campo, v, ok, fila) => (v === null ? falta(campo, fila) : (Number.isFinite(v) && ok(v) ? null : invalido(campo, fila)));

        const pasos = [
            () => txt('personaAutorizada', f.personaAutorizada, 150),
            () => (!f.dniAutorizada ? falta('dniAutorizada') : (DNI_RE.test(f.dniAutorizada) ? null : invalido('dniAutorizada')))
        ];
        if (String(modulo) !== '3') {
            const s = f.sustancia;
            pasos.push(
                () => opcion('tipoSustancia', s.tipo, TIPOS_SUSTANCIA),
                () => txt('codigoAshrae', s.codigoAshrae, 50),
                () => txt('nombreQuimico', s.nombreQuimico, 150),
                () => txt('nombreComercial', s.nombreComercial, 150),
                () => txt('tipoUso', s.tipoUso, 100),
                () => txt('fabricante', s.fabricante, 150),
                () => txt('paisFabricacion', s.paisFabricacion, 100),
                () => (f.envases.length === 0 ? falta('envases') : (f.envases.length > MAX_ENVASES ? invalido('envases') : null))
            );
            f.envases.forEach((e, n) => pasos.push(
                () => opcion('envaseTipo', e.tipo, TIPOS_ENVASE, n),
                () => (e.tipo === 'otro' ? txt('envaseDescripcion', e.descripcion, 100, n) : null),
                () => num('envaseCantidad', e.cantidad, v => Number.isInteger(v) && v >= 1 && v <= 1000000, n),
                () => num('envasePeso', e.pesoKg, v => v > 0 && v <= 100000 && Math.abs(Number(v.toFixed(2)) - v) < 1e-9, n)
            ));
        }
        const p = f.proveedor;
        const i = f.ingreso;
        pasos.push(
            () => txt('paisProcedencia', f.paisProcedencia, 100),
            () => txt('proveedor', p.nombre, 150),
            () => txt('proveedorDireccion', p.direccion, 300),
            () => txt('proveedorCorreo', p.correo, 150) || (CORREO_RE.test(p.correo) ? null : invalido('proveedorCorreo')),
            () => txt('factura', p.factura, 100),
            () => opcion('medio', f.transporte.medio, MEDIOS),
            () => txt('puertoEmbarque', f.transporte.puertoEmbarque, 150),
            () => txt('aduanaIngreso', i.aduanaIngreso, 150),
            () => txt('aduanaAforo', i.aduanaAforo, 150),
            () => (i.almacenFiscal && i.almacenFiscal.length > 150 ? invalido('almacenFiscal') : null),
            () => txt('agenciaAduanera', i.agenciaAduanera, 150),
            () => (i.transitoInterno === null ? falta('transitoInterno') : null),
            () => (i.transitoInterno ? txt('destinoFinal', i.destinoFinal, 200) : null)
        );
        for (const paso of pasos) {
            const error = paso();
            if (error) return error;
        }
        return null;
    }

    // ---- Totales: se suman centésimas de kg como enteros para no arrastrar errores de punto flotante ----
    function centesimasDe(e) {
        const cantidad = Number(e && e.cantidad);
        const peso = Number(e && e.pesoKg);
        return Number.isFinite(cantidad) && Number.isFinite(peso) ? cantidad * Math.round(peso * 100) : 0;
    }
    const centesimas = envases => (Array.isArray(envases) ? envases : []).reduce((a, e) => a + centesimasDe(e), 0);
    const totalKg = envases => centesimas(envases) / 100;
    const totalTM = envases => centesimas(envases) / 100000;
    const pesoRenglonKg = envase => centesimasDe(envase) / 100;

    // Normaliza y valida todo (incluida la cantidad en los apartados 1 y 2).
    // Devuelve { form } o { error, campo, fila }.
    function preparar(form, modulo, cantidad) {
        const f = normalizar(form, modulo);
        const e = revisar(f, modulo);
        if (e) return { error: e.mensaje, campo: e.campo, fila: e.fila };
        if (String(modulo) !== '3' && !(Math.abs(totalTM(f.envases) - Number(cantidad)) <= 1e-6)) {
            return { error: MENSAJES.cantidad, campo: 'envases' };
        }
        return { form: f };
    }

    // ---- Sugerencias a partir del nombre del catálogo (la empresa puede cambiarlas) ----
    function sugerencias(nombreCatalogo) {
        const n = texto(nombreCatalogo);
        const r = /\bR-?(\d{2,4}(?:-\d{2}[a-z]+|[A-Za-z]*))/.exec(n) || /\bHFO-(\d{2,4}[A-Za-z]*)/.exec(n);
        return { codigoAshrae: r ? 'R-' + r[1] : '', nombreComercial: n };
    }

    // ---- Documentos ----
    const nombreAdjunto = (tipo, modulo) => (tipo === 'ficha' && String(modulo) === '3' ? 'Ficha técnica' : (TIPOS_ADJUNTO[tipo] || String(tipo)));
    const documentosDe = modulo => (String(modulo) === '3' ? ['factura', 'ficha', 'taller', 'contrato', 'poder', 'otro'] : ['factura', 'ficha', 'poder', 'otro']);

    function mimeDe(archivo) {
        const declarado = texto(archivo && archivo.type).toLowerCase();
        if (declarado) return declarado;
        // Algunos equipos no informan el tipo: se deduce de la extensión.
        const m = /\.([a-z0-9]+)$/i.exec(texto(archivo && archivo.name));
        return (m && MIMES[m[1].toLowerCase()]) || '';
    }

    // Nombre sin rutas ni caracteres de control; si es muy largo se recorta y conserva la extensión.
    function nombreDe(archivo) {
        const n = texto(texto(archivo && archivo.name).replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f]/g, '')) || 'documento';
        const ext = (/\.[a-z0-9]{1,5}$/i.exec(n) || [''])[0];
        const corto = n.length <= MAX_NOMBRE ? n : n.slice(0, MAX_NOMBRE - ext.length) + ext;
        // Medio par sustituto (nombre dañado o recorte a la mitad de un emoji): no se puede poner en una URL.
        return corto.replace(/\p{Surrogate}/gu, '');
    }

    const FIRMAS = {
        'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
        'image/jpeg': [0xff, 0xd8, 0xff],
        'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    };

    // Revisa tipo, tamaño y primeros bytes de un archivo. yaTiene: documentos que ya tiene la solicitud.
    async function revisarArchivo(archivo, yaTiene) {
        if (Number(yaTiene) >= MAX_ADJUNTOS) return MENSAJES.maximo;
        const firma = FIRMAS[mimeDe(archivo)];
        if (!firma || !(archivo.size > 0)) return MENSAJES.formato;
        if (archivo.size > MAX_BYTES) return MENSAJES.tamano;
        const inicio = typeof archivo.slice === 'function' ? archivo.slice(0, 8) : null;
        if (inicio && typeof inicio.arrayBuffer === 'function') {
            let bytes;
            try { bytes = new Uint8Array(await inicio.arrayBuffer()); } catch (err) { return MENSAJES.formato; }
            if (firma.some((b, n) => bytes[n] !== b)) return MENSAJES.formato;
        }
        return null;
    }

    // Etiquetas de los documentos esperados que faltan. Las solicitudes anteriores al formulario no llevan aviso.
    function documentosFaltantes(imp) {
        if (!imp || !imp.form) return [];
        const hay = new Set((imp.adjuntos || []).map(a => a.tipo));
        return ESPERADOS.filter(t => !hay.has(t)).map(t => nombreAdjunto(t, imp.module));
    }

    function tamanoLegible(bytes) {
        const n = Number(bytes) || 0;
        return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
    }

    // ---- Secciones para mostrar (detalle y comprobante) ----
    // Con sensibles:false no se incluyen el nombre ni el DNI de la persona autorizada; con ocultos:true, solo el aviso.
    // Cada sección es { titulo, filas: [[etiqueta, valor]], envases? }.
    function secciones(imp, { sensibles = false, ocultos = false } = {}) {
        const f = imp && imp.form;
        if (!f || typeof f !== 'object') return [];
        const s = f.sustancia;
        const p = objeto(f.proveedor);
        const t = objeto(f.transporte);
        const i = objeto(f.ingreso);
        const de = (mapa, v) => (tiene(mapa, v) ? mapa[v] : texto(v));
        const salida = [];
        if (sensibles) {
            const oculto = ocultos || f.personaAutorizada === null || f.personaAutorizada === undefined;
            salida.push({ titulo: 'Persona autorizada', filas: oculto ? [['Datos de la persona', 'No visibles para tu usuario']] : [['Nombre', f.personaAutorizada], ['DNI', f.dniAutorizada]] });
        }
        if (s) {
            salida.push({ titulo: 'Datos de la sustancia', filas: [
                ['Tipo de sustancia', de(TIPOS_SUSTANCIA, s.tipo)], ['Código ASHRAE', s.codigoAshrae], ['Nombre químico', s.nombreQuimico],
                ['Nombre comercial', s.nombreComercial], ['Tipo de uso', s.tipoUso], ['Fabricante', s.fabricante], ['País de fabricación', s.paisFabricacion]
            ] });
        }
        if (Array.isArray(f.envases) && f.envases.length) {
            salida.push({ titulo: 'Presentación y cantidad', filas: [], envases: f.envases.map(e => ({
                nombre: de(TIPOS_ENVASE, e.tipo) + (e.descripcion ? `: ${e.descripcion}` : ''),
                cantidad: Number(e.cantidad), pesoKg: Number(e.pesoKg), totalKg: pesoRenglonKg(e)
            })), totalKg: totalKg(f.envases) });
        }
        salida.push({ titulo: 'Proveedor', filas: [
            ['Proveedor', p.nombre], ['Dirección', p.direccion], ['Correo', p.correo], ['Número de factura', p.factura]
        ] });
        salida.push({ titulo: 'Transporte', filas: [
            ['País de procedencia', f.paisProcedencia], ['Medio de transporte', de(MEDIOS, t.medio)], ['Puerto de embarque', t.puertoEmbarque]
        ] });
        const ingreso = [
            ['Fecha prevista de llegada', imp.arrivalDate], ['Aduana de ingreso', i.aduanaIngreso], ['Aduana de aforo', i.aduanaAforo],
            ['Almacén fiscal', i.almacenFiscal], ['Agencia aduanera', i.agenciaAduanera], ['Tránsito interno', i.transitoInterno ? 'Sí' : 'No']
        ];
        if (i.transitoInterno) ingreso.push(['Destino final', i.destinoFinal]);
        salida.push({ titulo: 'Ingreso al país', filas: ingreso });
        return salida;
    }

    window.formularioImportacion = {
        ETIQUETAS, TIPOS_SUSTANCIA, TIPOS_ENVASE, MEDIOS, PESOS_SUGERIDOS, TIPOS_ADJUNTO, ESPERADOS, MENSAJES, MAX_ENVASES, MAX_ADJUNTOS,
        normalizar, revisar, preparar, totalKg, totalTM, pesoRenglonKg, sugerencias,
        documentosDe, nombreAdjunto, mimeDe, nombreDe, revisarArchivo, documentosFaltantes, tamanoLegible, secciones
    };
})();
