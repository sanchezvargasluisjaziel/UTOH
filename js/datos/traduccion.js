/* Traducción de las respuestas de la API a la forma que usa el estado de la aplicación (appState).
   Funciones puras: no leen window.appState. */
(function() {
    const sinNulo = v => (v === null || v === undefined ? undefined : v);
    const texto = v => (v === null || v === undefined ? '' : v);

    function empresa(api) {
        return {
            id: api.id,
            name: api.nombre,
            rtn: api.rtn,
            email: texto(api.correo),
            legalRep: texto(api.representante),
            phone: texto(api.telefono),
            address: texto(api.direccion),
            status: api.estado,
            active: api.activo,
            createdAt: api.creadaEn,
            baja: api.bajaEn ? { at: api.bajaEn, reason: api.bajaMotivo } : undefined,
            assignments: []
        };
    }

    function sustancia(api) {
        return {
            id: api.id,
            name: api.nombre,
            tariff: api.fraccion,
            module: api.apartado,
            gwp: api.pcg,
            gwpConfirmed: api.pcgConfirmado,
            // Por confirmar: apartado 1 sin confirmar, tenga o no valor (como la marca de la demo).
            gwpPending: !api.pcgConfirmado && api.apartado === '1',
            gwpNote: api.pcgNota,
            refrigerant: api.refrigerante,
            kind: sinNulo(api.tipo),
            active: api.activo
        };
    }

    function anio(api) {
        return { id: 'fy_' + api.anio, year: api.anio };
    }

    function cuota(api) {
        return {
            id: api.id,
            company: api.empresaNombre,
            companyId: api.empresaId,
            substance: api.sustanciaNombre,
            substanceId: api.sustanciaId,
            limit: api.limiteTm,
            limitCO2: api.limiteTco2,
            year: api.anio,
            active: api.activo,
            saldo: api.saldo
        };
    }

    // Copia de las empresas con sus asignaciones (apartados 2 y 3); no modifica las originales.
    function asignar(empresas, asignacionesApi) {
        return (empresas || []).map(e => Object.assign({}, e, {
            assignments: (asignacionesApi || [])
                .filter(a => a.empresaId === e.id)
                .map(a => ({ module: a.apartado, substance: a.sustanciaNombre, apiId: a.id, active: a.activo }))
        }));
    }

    // { codigoCorto, decision, motivo, por, creadaEn, importada } -> forma de la demo
    function firma(api) {
        return { decision: api.decision, reason: api.motivo, by: api.por, at: api.creadaEn, short: api.codigoCorto, migrated: !!api.importada };
    }

    // Revisión del encargado del apartado: { dictamen, motivo, por, creadaEn } o null
    function revision(api) {
        return api ? { opinion: api.dictamen, reason: texto(api.motivo), by: api.por, at: api.creadaEn } : undefined;
    }

    function importacion(api) {
        const r = {
            id: api.id,
            module: api.apartado,
            company: api.empresaNombre,
            companyId: api.empresaId,
            type: api.sustanciaNombre,
            tariff: api.fraccion,
            qty: api.cantidad,
            orderDate: api.fechaOrden,
            arrivalDate: texto(api.fechaLlegada),
            fiscalYear: api.anioFiscal,
            productDescription: texto(api.descripcion),
            condition: sinNulo(api.estadoEquipo),
            itemKind: sinNulo(api.tipoArticulo),
            brand: sinNulo(api.marca),
            origin: sinNulo(api.origen),
            // Sin sustancia del catálogo pero con texto libre: la demo usa 'otro'.
            gasSubstanceId: api.gasSustanciaId === null || api.gasSustanciaId === undefined ? (api.gasTexto ? 'otro' : undefined) : api.gasSustanciaId,
            gasLabel: sinNulo(api.gasTexto),
            gasChargeKg: sinNulo(api.cargaGasKg),
            tco2: sinNulo(api.tco2),
            pcgAplicado: sinNulo(api.pcgAplicado),
            status: api.estado,
            requestFolio: api.folioSolicitud,
            trackingNumber: sinNulo(api.folioUtoh),
            authCode: sinNulo(api.codigoAutorizacion),
            validUntil: sinNulo(api.vigencia),
            requestedAt: api.creadaEn
        };
        // Mismo objeto que en la API; null en las solicitudes anteriores al formulario.
        r.form = api.formulario || null;
        r.adjuntos = Array.isArray(api.adjuntos) ? api.adjuntos : [];
        if (api.resolucion) r.resolution = firma(api.resolucion);
        if (api.anulacion) r.anulacion = firma(api.anulacion);
        if (api.revision) r.review = revision(api.revision);
        return r;
    }

    function solicitud(api) {
        return {
            id: api.id,
            folio: api.folio,
            companyId: api.empresaId,
            module: api.apartado,
            status: api.estado,
            createdAt: api.creadaEn,
            expiresAt: api.venceEn,
            resolution: api.resolucion ? firma(api.resolucion) : undefined,
            review: revision(api.revision),
            reutiliza: api.reutiliza,
            anterior: api.anterior,
            propuesta: api.propuesta
        };
    }

    const dos = n => String(n).padStart(2, '0');
    function horaLocal(iso) {
        const d = new Date(iso);
        return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}`;
    }

    function movimiento(api) {
        return {
            id: 'n' + api.n,
            timestamp: horaLocal(api.creadaEn),
            user: api.usuario || 'Sistema',
            module: api.apartado ? window.moduleName(api.apartado) : 'Sistema',
            moduleId: sinNulo(api.apartado),
            companyId: sinNulo(api.empresaId),
            action: api.accion,
            kind: api.tipo
        };
    }

    function usuarioSesion(api) {
        return { id: api.id, username: api.usuario, role: api.rol, companyId: api.empresaId, active: true };
    }

    window.traduccion = { empresa, sustancia, anio, cuota, asignar, importacion, solicitud, movimiento, usuarioSesion };
})();
