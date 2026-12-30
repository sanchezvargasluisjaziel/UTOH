/* Capa de datos conectada a la API (esqueleto de la Etapa 3: carga y reemplazo de colecciones).
   No guarda nada en localStorage ni sessionStorage; el estado vive solo en window.appState. */
(function() {
    const COLECCIONES = ['empresas', 'sustancias', 'anios', 'cuotas', 'asignaciones', 'importaciones', 'solicitudes', 'bitacora'];

    // Qué colecciones se vuelven a pedir después de cada operación de escritura.
    const COLECCIONES_POR_OPERACION = {
        registro: ['solicitudes', 'empresas', 'bitacora'],
        solicitudes: ['solicitudes', 'empresas', 'cuotas', 'importaciones', 'bitacora'],
        importaciones: ['importaciones', 'cuotas', 'anios', 'bitacora'],
        documentos: ['importaciones', 'bitacora'],
        cuotas: ['cuotas', 'bitacora'],
        asignaciones: ['asignaciones', 'bitacora'],
        sustancias: ['sustancias', 'bitacora'],
        anios: ['anios', 'bitacora'],
        editarEmpresa: ['empresas', 'bitacora'],
        bajaEmpresa: ['empresas', 'sustancias', 'cuotas', 'asignaciones', 'importaciones', 'solicitudes', 'bitacora'],
        bajaSustancia: ['sustancias', 'cuotas', 'asignaciones', 'bitacora'],
        bajaCuota: ['cuotas', 'bitacora'],
        bajaAsignacion: ['asignaciones', 'bitacora']
    };

    const generacion = {};
    const T = () => window.traduccion;
    const lista = r => (Array.isArray(r.datos) ? r.datos : []);

    // Cada pedido devuelve { ok, datos } con los datos ya traducidos, o el error.
    const PEDIDOS = {
        empresas: async () => { const r = await window.clienteApi.pedirTodo('/empresas', 500); return r.ok ? { ok: true, datos: lista(r).map(T().empresa) } : r; },
        sustancias: async () => { const r = await window.clienteApi.pedirTodo('/sustancias', 1000); return r.ok ? { ok: true, datos: lista(r).map(T().sustancia) } : r; },
        // GET /anios no recibe limite ni desplazamiento: una sola petición.
        anios: async () => { const r = await window.clienteApi.pedir('GET', '/anios'); return r.ok ? { ok: true, datos: lista(r).map(T().anio) } : r; },
        cuotas: async () => { const r = await window.clienteApi.pedirTodo('/cuotas', 200); return r.ok ? { ok: true, datos: lista(r).map(T().cuota) } : r; },
        asignaciones: async () => { const r = await window.clienteApi.pedirTodo('/asignaciones', 200); return r.ok ? { ok: true, datos: lista(r) } : r; },
        importaciones: async () => { const r = await window.clienteApi.pedirTodo('/importaciones', 200); return r.ok ? { ok: true, datos: lista(r).map(T().importacion) } : r; },
        // La API responde 403 a quien no ve solicitudes (p. ej. ing): ahí la colección se queda vacía.
        solicitudes: async () => {
            const usuario = window.appState.usuarioSesion;
            if (!usuario || !(usuario.role === 'empresa' || window.can(usuario, 'viewRequests'))) return { ok: true, datos: null };
            const r = await window.clienteApi.pedirTodo('/registro/solicitudes', 200); return r.ok ? { ok: true, datos: lista(r).map(T().solicitud) } : r;
        },
        // Solo la primera página (los 200 movimientos más recientes) y solo con permiso de auditoría.
        bitacora: async () => {
            const usuario = window.appState.usuarioSesion;
            if (!usuario || !window.can(usuario, 'viewAudit')) return { ok: true, datos: null };
            const r = await window.clienteApi.pedir('GET', '/bitacora', undefined, { consulta: { limite: 200 } });
            return r.ok ? { ok: true, datos: ((r.datos && r.datos.movimientos) || []).map(T().movimiento), siguiente: sinNulo(r.datos && r.datos.siguiente) } : r;
        }
    };
    const sinNulo = v => (v === undefined ? null : v);

    const CLAVE_ESTADO = { empresas: 'companies', sustancias: 'substances', anios: 'fiscalYears', cuotas: 'quotas', importaciones: 'imports', solicitudes: 'registrationRequests', bitacora: 'auditLogs' };

    // Estado de la API cuando la sesión existe pero aún no está completa
    // ('falta_totp' | 'inscribir_totp' | 'cambiar_contrasena'); null si no hay sesión o ya es completa.
    let pendiente = null;

    // Cambia con cada vaciar() (salir, sesión terminada, nuevo arranque): una recarga que empezó con
    // la sesión anterior descarta lo que traiga.
    let epoca = 0;

    function vaciar() {
        epoca++;
        const s = window.appState;
        ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'registrationRequests', 'users'].forEach(k => { s[k] = []; });
        s.counters = {};
        s.signatureChain = { last: null, count: 0 };
        s.historial = {};
        s.bitacoraSiguiente = null;
        s.usuariosHerramientas = null;
        s.usuariosHerramientasError = null;
        s.usuarioSesion = null;
        pendiente = null;
        window.quitarFiltros();
    }

    // Vuelve a dibujar solo si sigue habiendo sesión: tras un 401 la pantalla de entrar ya está puesta.
    function dibujar() {
        if (window.appState.usuarioSesion) window.renderAll();
    }

    // Pide las colecciones y las reemplaza en appState solo si TODAS las peticiones pasaron.
    async function recargar(colecciones) {
        const pedir = COLECCIONES.filter(c => (colecciones || []).includes(c));
        const mias = {};
        pedir.forEach(c => { mias[c] = generacion[c] = (generacion[c] || 0) + 1; });
        const miEpoca = epoca;
        const resultados = await Promise.all(pedir.map(c => PEDIDOS[c]()));
        // La sesión terminó mientras se cargaba (vaciar): no es un éxito, se lee como sesión terminada.
        if (epoca !== miEpoca) return { ok: false, estado: 401, descartada: true };
        const fallo = resultados.find(r => !r.ok);
        if (fallo) return { ok: false, estado: fallo.estado, error: fallo.error };
        const por = {};
        // Una llamada más vieja no pisa lo que ya aplicó una más nueva de la misma colección.
        const cursores = {};
        pedir.forEach((c, i) => { if (generacion[c] === mias[c]) { por[c] = resultados[i].datos; cursores[c] = resultados[i].siguiente; } });
        const s = window.appState;
        const previas = new Map((s.companies || []).map(e => [e.id, e.assignments]));
        Object.keys(CLAVE_ESTADO).forEach(c => {
            if (por[c] !== undefined && por[c] !== null) s[CLAVE_ESTADO[c]] = por[c];
        });
        if (por.bitacora !== undefined && por.bitacora !== null) {
            s.bitacoraSiguiente = sinNulo(cursores.bitacora);
            // Lo que había del historial por empresa quedó viejo.
            s.historial = {};
        }
        if (por.empresas) {
            if (por.asignaciones) {
                s.companies = T().asignar(por.empresas, por.asignaciones);
            } else {
                // Las asignaciones no se pidieron: se conservan las que ya había.
                s.companies = por.empresas.map(e => Object.assign({}, e, { assignments: previas.get(e.id) || [] }));
            }
        } else if (por.asignaciones) {
            s.companies = T().asignar(s.companies, por.asignaciones);
        }
        return { ok: true };
    }

    async function cargarTodo() {
        return recargar(COLECCIONES);
    }

    // ---- Sesión ----
    const fallo = r => ({ ok: false, reason: 'api', error: r.error });

    // Interpreta una respuesta { estado, usuario } de la API. Con 'completa' fija el usuario y carga todo.
    async function aplicarSesion(r) {
        if (!r.ok) return fallo(r);
        const d = r.datos || {};
        if (d.estado !== 'completa') {
            pendiente = d.estado;
            return { ok: true, estado: d.estado };
        }
        const habiaSesion = !!window.appState.usuarioSesion;
        pendiente = null;
        window.appState.usuarioSesion = T().usuarioSesion(d.usuario);
        // Con la sesión ya cargada (cambio voluntario de contraseña) no se vuelve a pedir todo.
        if (habiaSesion) return { ok: true, estado: 'completa', user: window.appState.usuarioSesion };
        const carga = await cargarTodo();
        // 401: alTerminarSesion ya mostró la pantalla de entrar con su aviso; no se avisa dos veces.
        if (!carga.ok && carga.estado === 401) return { ok: false, reason: 'sesion_terminada' };
        if (!carga.ok) {
            // Sin datos no se entra: se cierra la sesión recién abierta.
            vaciar();
            await window.clienteApi.pedir('POST', '/auth/salir', {}, { sinSesion: true });
            return { ok: false, reason: 'api', error: carga.error };
        }
        return { ok: true, estado: 'completa', user: window.appState.usuarioSesion };
    }

    const sesion = (ruta, cuerpo) => async () => aplicarSesion(await window.clienteApi.pedir('POST', ruta, cuerpo));

    async function login(identificador, contrasena) {
        return aplicarSesion(await window.clienteApi.pedir('POST', '/auth/entrar', { usuario: identificador, contrasena }, { sinSesion: true }));
    }

    async function enviarCodigoTotp(codigo) { return sesion('/auth/totp', { codigoTotp: codigo })(); }
    async function activarTotp(codigo) { return sesion('/auth/totp/activar', { codigoTotp: codigo })(); }
    async function cambiarContrasena(actual, nueva) {
        return sesion('/auth/contrasena', { contrasenaActual: actual, contrasenaNueva: nueva })();
    }

    // El secreto solo viaja hasta quien lo pidió: aquí no se guarda ni se registra.
    async function inscribirTotp() {
        const r = await window.clienteApi.pedir('POST', '/auth/totp/inscribir', {});
        if (!r.ok) return fallo(r);
        return { ok: true, secreto: r.datos.secreto, uri: r.datos.uri };
    }

    // Se vacía el estado aunque la petición falle; un 401 aquí no es "sesión terminada" (ya se quería salir).
    // Si el servidor no confirmó el cierre, la sesión sigue abierta allá: se devuelve el error para avisar.
    async function logout() {
        try {
            const r = await window.clienteApi.pedir('POST', '/auth/salir', {}, { sinSesion: true });
            return r.ok || r.estado === 401 ? { ok: true } : { ok: false, error: r.error };
        } finally {
            vaciar();
        }
    }

    async function iniciar() {
        vaciar();
        const r = await window.clienteApi.pedir('GET', '/auth/yo', undefined, { sinSesion: true });
        if (r.ok) return aplicarSesion(r);
        if (r.estado === 401) return { ok: true, estado: null };
        return fallo(r);
    }

    const estadoPendiente = () => pendiente;

    // ---- Registro de empresas y solicitudes de registro ----
    // Recarga solo si salió bien o hubo conflicto (409, como en el resto de los módulos); tras un 409
    // vuelve a dibujar para que la pantalla muestre el estado real.
    async function recargarRegistro(colecciones, r) {
        await recargarTras(colecciones, r);
        if (!r.ok && r.estado === 409) dibujar();
        return r;
    }

    async function submitRegistration(input) {
        const d = input || {};
        const texto = v => String(v === undefined || v === null ? '' : v).trim();
        const apartados = [...new Set((Array.isArray(d.modules) ? d.modules : []).map(String))];
        // El servidor también lo rechaza (400); aquí se evita el viaje con el mismo mensaje.
        if (apartados.length > 1) return { ok: false, error: window.MENSAJE_UN_APARTADO };
        const cuerpo = {
            nombre: texto(d.name).replace(/\s+/g, ' '), rtn: texto(d.rtn), correo: texto(d.email),
            representante: texto(d.legalRep), telefono: texto(d.phone), direccion: texto(d.address),
            contrasena: String(d.password || ''), apartados
        };
        // Sin sesión: un 401 aquí no es "sesión terminada".
        const r = await window.clienteApi.pedir('POST', '/registro', cuerpo, { sinSesion: true });
        if (!r.ok) return { ok: false, error: r.error };
        const datos = r.datos || {};
        return { ok: true, folios: datos.folios || [], usuario: datos.usuario === undefined ? null : datos.usuario, mensaje: datos.mensaje };
    }

    async function requestAdditionalModule(companyId, modulo) {
        const r = await window.clienteApi.pedir('POST', '/registro/apartados', { apartado: String(modulo) });
        await recargarRegistro(COLECCIONES_POR_OPERACION.registro, r);
        return r.ok ? { ok: true, request: T().solicitud(r.datos) } : { ok: false, error: r.error };
    }

    async function cancelRegistrationRequest(requestId) {
        const r = await window.clienteApi.pedir('POST', `/registro/solicitudes/${encodeURIComponent(requestId)}/cancelar`, {});
        await recargarRegistro(COLECCIONES_POR_OPERACION.registro, r);
        return r.ok ? { ok: true, request: T().solicitud(r.datos) } : { ok: false, error: r.error };
    }

    // revisionVista: si en la pantalla ya estaba la revisión del encargado; la API avisa (409) si llegó una después.
    async function resolveRegistration(requestId, decision, reason, revisionVista) {
        return window.clienteApi.unaVez('registro:' + requestId, async () => {
            const r = await window.clienteApi.pedir('POST', `/registro/solicitudes/${encodeURIComponent(requestId)}/resolver`, { decision, motivo: reason, revisionVista });
            await recargarRegistro(COLECCIONES_POR_OPERACION.solicitudes, r);
            return r.ok ? { ok: true, codigoCorto: r.datos.codigoCorto } : { ok: false, error: r.error };
        });
    }

    // El encargado del apartado revisa (kind: 'registro' | 'importacion'); la solicitud sigue pendiente para el jefe.
    async function reviewRequest(kind, id, opinion, reason) {
        const registro = kind === 'registro';
        return window.clienteApi.unaVez(`${kind}:${id}`, async () => {
            const r = await window.clienteApi.pedir('POST', `/${registro ? 'registro/solicitudes' : 'importaciones'}/${encodeURIComponent(id)}/revisar`,
                { dictamen: opinion, motivo: textoONulo(reason) });
            await recargarTras([registro ? 'solicitudes' : 'importaciones', 'bitacora'], r);
            return r.ok ? { ok: true } : { ok: false, error: r.error };
        });
    }

    // La API vence sola: aquí solo se vuelven a pedir las solicitudes. Devuelve 0 (nada vencido en el cliente).
    async function expireRegistrationRequests() {
        await recargar(['solicitudes']);
        return 0;
    }

    // ---- Importaciones ----
    // Tras una escritura se recarga si salió bien o si hubo conflicto (409); con un error de red o de
    // servidor no se toca nada del estado.
    async function recargarImportaciones(r) {
        if (r.ok || r.estado === 409) await recargar(COLECCIONES_POR_OPERACION.importaciones);
        return r;
    }

    const textoONulo = v => {
        const t = String(v === undefined || v === null ? '' : v).trim();
        return t === '' ? null : t;
    };

    const F = () => window.formularioImportacion;

    // Sube los documentos uno por uno. Uno que falla no detiene a los demás; si la sesión termina ya no se intenta.
    // Devuelve { subidos: [adjunto], fallidos: [{ tipo, nombre, error }], conflicto }.
    async function subirDocumentos(impId, documentos) {
        const miEpoca = epoca;
        const subidos = [];
        const fallidos = [];
        let conflicto = false;
        let sinSesion = false;
        for (const d of documentos) {
            const nombre = F().nombreDe(d.archivo);
            let r = { ok: false, estado: 401, error: window.clienteApi.MENSAJE_SESION_TERMINADA };
            if (!sinSesion) {
                r = await window.clienteApi.subirArchivo(`/importaciones/${encodeURIComponent(impId)}/adjuntos`, d.archivo, F().mimeDe(d.archivo), { tipo: d.tipo, nombre });
            }
            if (r.ok) subidos.push(r.datos);
            else fallidos.push({ tipo: d.tipo, nombre, error: r.error });
            if (r.estado === 409) conflicto = true;
            if (r.estado === 401 || epoca !== miEpoca) sinSesion = true;
        }
        return { subidos, fallidos, conflicto, sinSesion };
    }

    // Misma revisión que hace el servidor, antes de enviar nada. Devuelve un mensaje o null.
    async function revisarDocumentos(documentos, yaTiene) {
        for (let i = 0; i < documentos.length; i++) {
            const error = await F().revisarArchivo(documentos[i].archivo, yaTiene + i);
            if (error) return error;
        }
        return null;
    }

    async function submitImportRequest(input) {
        const d = input || {};
        const documentos = d.documentos || [];
        const mod = String(d.module);
        const sustancias = window.appState.substances || [];
        const sustancia = sustancias.find(s => s.name === d.substance && String(s.module) === mod);
        if (!sustancia) return { ok: false, error: 'Selecciona una sustancia del catálogo.' };
        const cuerpo = {
            apartado: mod, sustanciaId: sustancia.id, fraccion: textoONulo(d.tariff), cantidad: d.qty,
            fechaOrden: String(d.orderDate || ''), fechaLlegada: textoONulo(d.arrivalDate),
            descripcion: null, estadoEquipo: null, tipoArticulo: null, marca: null, origen: null,
            gasSustanciaId: null, gasTexto: null, cargaGasKg: null,
            formulario: d.form ? F().normalizar(d.form, mod) : null
        };
        if (mod === '3') {
            cuerpo.descripcion = textoONulo(d.productDescription);
            cuerpo.estadoEquipo = textoONulo(d.condition);
            cuerpo.tipoArticulo = textoONulo(d.itemKind);
            cuerpo.marca = textoONulo(d.brand);
            cuerpo.origen = textoONulo(d.origin);
            const gas = d.gasSubstanceId && d.gasSubstanceId !== 'otro' ? sustancias.find(s => s.id === d.gasSubstanceId) : null;
            if (gas) cuerpo.gasSustanciaId = gas.id;
            else cuerpo.gasTexto = textoONulo(d.gasLabel);
            cuerpo.cargaGasKg = textoONulo(d.gasChargeKg);
        }
        const errorDocumento = await revisarDocumentos(documentos, 0);
        if (errorDocumento) return { ok: false, error: errorDocumento };
        const miEpoca = epoca;
        const r = await window.clienteApi.pedir('POST', '/importaciones', cuerpo);
        if (!r.ok) {
            await recargarImportaciones(r);
            return { ok: false, error: r.error };
        }
        // La solicitud ya existe: si un documento falla se avisa, pero el resultado sigue siendo un envío correcto.
        const imp = T().importacion(r.datos);
        const docs = await subirDocumentos(imp.id, documentos);
        imp.adjuntos = imp.adjuntos.concat(docs.subidos);
        if (epoca === miEpoca) await recargarImportaciones(r);
        return { ok: true, imp, documentosFallidos: docs.fallidos };
    }

    // Agrega documentos a una solicitud pendiente: { ok, error?, subidos, fallidos }.
    async function addImportDocuments(impId, documentos) {
        const lista = documentos || [];
        const actual = (window.appState.imports || []).find(i => i.id === impId);
        const error = await revisarDocumentos(lista, actual ? (actual.adjuntos || []).length : 0);
        if (error) return { ok: false, error, subidos: 0, fallidos: [] };
        const docs = await subirDocumentos(impId, lista);
        if (!docs.sinSesion && (docs.subidos.length || docs.conflicto)) await recargar(COLECCIONES_POR_OPERACION.documentos);
        const r = { ok: docs.fallidos.length === 0, subidos: docs.subidos.length, fallidos: docs.fallidos };
        if (!r.ok) r.error = docs.fallidos[0].error;
        return r;
    }

    // Descarga un documento con la sesión abierta.
    async function downloadImportDocument(impId, adjuntoId) {
        const r = await window.clienteApi.pedirArchivo(`/importaciones/${encodeURIComponent(impId)}/adjuntos/${encodeURIComponent(adjuntoId)}`);
        if (!r.ok) return { ok: false, error: r.error };
        const imp = (window.appState.imports || []).find(i => i.id === impId);
        const adjunto = imp && (imp.adjuntos || []).find(a => a.id === adjuntoId);
        descargarBlob(r.blob, adjunto ? adjunto.nombre : r.nombre);
        return { ok: true };
    }

    async function cancelImportRequest(impId) {
        const r = await window.clienteApi.pedir('POST', `/importaciones/${encodeURIComponent(impId)}/cancelar`, {});
        await recargarImportaciones(r);
        return r.ok ? { ok: true, imp: T().importacion(r.datos) } : { ok: false, error: r.error };
    }

    function firmarImportacion(impId, accion, cuerpo) {
        return window.clienteApi.unaVez('importacion:' + impId, async () => {
            const r = await window.clienteApi.pedir('POST', `/importaciones/${encodeURIComponent(impId)}/${accion}`, cuerpo);
            await recargarImportaciones(r);
            return r.ok ? { ok: true, imp: T().importacion(r.datos), codigoCorto: r.datos.codigoCorto } : { ok: false, error: r.error };
        });
    }

    const resolveImportRequest = (impId, decision, reason, revisionVista) => firmarImportacion(impId, 'resolver', { decision, motivo: reason, revisionVista });
    const annulImport = (impId, reason) => firmarImportacion(impId, 'anular', { motivo: reason });

    // ---- Cuotas, asignaciones, catálogo y años fiscales ----
    // Recarga si la escritura salió bien o hubo conflicto (409); con red, 400, 403 o 500 no se toca nada.
    async function recargarTras(colecciones, r) {
        if (r.ok || r.estado === 409) await recargar(colecciones);
        return r;
    }

    // Un número que no es finito se manda como texto para que la API responda su mensaje de validación.
    const numeroOTexto = v => (typeof v === 'number' && !isFinite(v) ? String(v) : v);

    function avisarFallo(titulo, r) {
        window.customAlert(titulo, r.error);
        return false;
    }

    async function saveQuotaToDB(company, substance, limit, year, limitCO2 = null) {
        const titulo = 'No se pudo guardar la cuota';
        if (!window.can(window.currentUser(), 'editQuotas', '1')) {
            window.customAlert('Sin permiso', 'Tu rol no puede asignar cuotas.', 'warning');
            return false;
        }
        const s = window.appState;
        const empresa = s.companies.find(c => c.name === company);
        const sustancia = s.substances.find(x => x.name === substance && String(x.module) === '1');
        if (!empresa) return avisarFallo(titulo, { error: 'Seleccione una empresa registrada.' });
        if (!sustancia) return avisarFallo(titulo, { error: 'Seleccione una sustancia regulada sujeta a cuota.' });
        if (year === null || year === undefined || !Number.isInteger(Number(year))) return avisarFallo(titulo, { error: 'Selecciona un año fiscal activo.' });
        const existente = s.quotas.find(q => q.company === company && q.substance === substance && Number(q.year) === Number(year));
        if (existente && !window.isActive(existente)) {
            return avisarFallo(titulo, { error: 'Ya existe una cuota dada de baja para esa empresa, sustancia y año. Reactívela en lugar de crear otra.' });
        }
        const limites = { limiteTm: numeroOTexto(limit), limiteTco2: limitCO2 === undefined ? undefined : numeroOTexto(limitCO2) };
        const r = existente
            ? await window.clienteApi.pedir('PATCH', `/cuotas/${encodeURIComponent(existente.id)}`, limites)
            : await window.clienteApi.pedir('POST', '/cuotas', Object.assign({ empresaId: empresa.id, sustanciaId: sustancia.id, anio: Number(year) }, limites));
        await recargarTras(COLECCIONES_POR_OPERACION.cuotas, r);
        if (!r.ok) {
            avisarFallo(titulo, r);
            if (r.estado === 409) dibujar();
            return false;
        }
        window.showToast(`Cuota guardada para ${company}`);
        dibujar();
        return true;
    }

    async function editQuota(quotaId, limit, limitCO2) {
        const q = window.appState.quotas.find(x => x.id === quotaId);
        if (!q) return { ok: true, sinCambio: true };
        const r = await window.clienteApi.pedir('PATCH', `/cuotas/${encodeURIComponent(quotaId)}`,
            { limiteTm: numeroOTexto(limit), limiteTco2: limitCO2 === undefined ? undefined : numeroOTexto(limitCO2) });
        await recargarTras(COLECCIONES_POR_OPERACION.cuotas, r);
        return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    async function saveAssignmentToDB(company, module, substance) {
        const titulo = 'No se pudo asignar';
        if (!window.can(window.currentUser(), 'editQuotas', String(module))) {
            window.customAlert('Sin permiso', 'Tu rol no puede asignar en ese apartado.', 'warning');
            return false;
        }
        const s = window.appState;
        const empresa = s.companies.find(c => c.name === company);
        const sustancia = s.substances.find(x => x.name === substance && String(x.module) === String(module));
        if (!empresa) return avisarFallo(titulo, { error: 'Seleccione una empresa registrada.' });
        if (!sustancia) return avisarFallo(titulo, { error: 'Seleccione una sustancia o equipo del catálogo.' });
        const r = await window.clienteApi.pedir('POST', '/asignaciones', { empresaId: empresa.id, apartado: String(module), sustanciaId: sustancia.id });
        await recargarTras(COLECCIONES_POR_OPERACION.asignaciones, r);
        if (!r.ok) {
            avisarFallo(titulo, r);
            if (r.estado === 409) dibujar();
            return false;
        }
        window.showToast(`${company} asignada a "${window.moduleName(module)}"`);
        dibujar();
        return true;
    }

    // Lo que cambia una sustancia (nombre, apartado, factor) toca también cuotas, asignaciones e importaciones.
    const COLECCIONES_EDICION_SUSTANCIA = ['sustancias', 'cuotas', 'asignaciones', 'importaciones', 'bitacora'];

    async function addSubstance(campos) {
        const c = campos || {};
        const r = await window.clienteApi.pedir('POST', '/sustancias', {
            nombre: c.name, fraccion: c.tariff, apartado: c.module, pcg: numeroOTexto(c.gwp), refrigerante: c.refrigerant
        });
        await recargarTras(COLECCIONES_EDICION_SUSTANCIA, r);
        return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    async function editSubstance(subId, campos) {
        const s = window.appState.substances.find(x => x.id === subId);
        if (!s) return { ok: true, sinCambio: true };
        const c = campos || {};
        const cuerpo = {};
        const gwpNuevo = String(c.module) === '3' || c.gwp === undefined ? null : c.gwp;
        const gwpActual = s.gwp === undefined || s.gwp === '' ? null : s.gwp;
        if (c.name !== s.name) cuerpo.nombre = c.name;
        if (c.tariff !== s.tariff) cuerpo.fraccion = c.tariff;
        if (String(c.module) !== String(s.module)) cuerpo.apartado = String(c.module);
        if ((c.refrigerant || '') !== (s.refrigerant || '')) cuerpo.refrigerante = c.refrigerant || '';
        if (gwpNuevo !== gwpActual && !(typeof gwpNuevo === 'number' && gwpNuevo === Number(gwpActual))) cuerpo.pcg = numeroOTexto(gwpNuevo);
        if (Object.keys(cuerpo).length === 0) return { ok: true, sinCambio: true };
        const r = await window.clienteApi.pedir('PATCH', `/sustancias/${encodeURIComponent(subId)}`, cuerpo);
        await recargarTras(COLECCIONES_EDICION_SUSTANCIA, r);
        return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    // Botón "Confirmar PCG" (solo el jefe): la API pide el segundo factor; una sola vez por sustancia.
    async function confirmSubstancePcg(subId) {
        return window.clienteApi.unaVez('sustancia:' + subId, async () => {
            const r = await window.clienteApi.pedir('POST', `/sustancias/${encodeURIComponent(subId)}/confirmar-pcg`, {});
            await recargarTras(COLECCIONES_POR_OPERACION.sustancias, r);
            return r.ok ? { ok: true } : { ok: false, error: r.error };
        });
    }

    async function addFiscalYear(year) {
        const r = await window.clienteApi.pedir('POST', '/anios', { anio: typeof year === 'number' && !isFinite(year) ? String(year) : year });
        await recargarTras(COLECCIONES_POR_OPERACION.anios, r);
        return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    // La API no tiene ruta para editar un año: se agrega el correcto.
    async function editFiscalYear() {
        return { ok: false, error: 'Los años fiscales no se editan. Agrega el año correcto.' };
    }

    // ---- Empresas y bajas ----
    const norm = v => String(v === undefined || v === null ? '' : v).trim();

    async function updateCompany(id, fields) {
        const c = window.appState.companies.find(x => x.id === id);
        if (!c) return { ok: false, error: 'No se encontró la empresa.' };
        const f = fields || {};
        const cuerpo = {};
        // Un campo que la API entregó degradado (null) llega como '' y no cuenta como cambio.
        const poner = (clave, nuevo, actual) => { if (nuevo !== undefined && nuevo !== norm(actual)) cuerpo[clave] = nuevo; };
        poner('nombre', f.name === undefined ? undefined : norm(f.name).replace(/\s+/g, ' '), c.name);
        poner('rtn', f.rtn === undefined ? undefined : norm(f.rtn), c.rtn);
        poner('correo', f.email === undefined ? undefined : norm(f.email), c.email);
        poner('representante', f.legalRep === undefined ? undefined : norm(f.legalRep), c.legalRep);
        poner('telefono', f.phone === undefined ? undefined : norm(f.phone), c.phone);
        poner('direccion', f.address === undefined ? undefined : norm(f.address), c.address);
        if (Object.keys(cuerpo).length === 0) return { ok: true, sinCambio: true };
        const r = await window.clienteApi.pedir('PATCH', `/empresas/${encodeURIComponent(id)}`, cuerpo);
        // Cuotas, importaciones y solicitudes se enlazan por el nombre de la empresa: al renombrar se vuelven a pedir.
        const colecciones = cuerpo.nombre !== undefined
            ? COLECCIONES_POR_OPERACION.editarEmpresa.concat(['cuotas', 'importaciones', 'solicitudes'])
            : COLECCIONES_POR_OPERACION.editarEmpresa;
        await recargarTras(colecciones, r);
        if (!r.ok && r.estado === 409) dibujar();
        return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    const TIPO_BAJA = { company: 'empresa', substance: 'sustancia', quota: 'cuota', assignment: 'asignacion' };
    const OPERACION_BAJA = { company: 'bajaEmpresa', substance: 'bajaSustancia', quota: 'bajaCuota', assignment: 'bajaAsignacion' };

    // Para una asignación la clave de la demo (empresa|apartado|sustancia) se cambia por su apiId.
    function idDeBaja(kind, id) {
        if (kind !== 'assignment') return id;
        const [empresaId, apartado, ...resto] = String(id).split('|');
        const empresa = window.appState.companies.find(c => c.id === empresaId);
        const a = empresa && (empresa.assignments || []).find(x => String(x.module) === apartado && x.substance === resto.join('|'));
        return a ? a.apiId : null;
    }

    async function cambiarEstadoBaja(ruta, kind, id, reason) {
        const tipo = TIPO_BAJA[kind];
        if (!tipo) return { ok: false, error: 'Tipo no válido.' };
        const apiId = idDeBaja(kind, id);
        if (!apiId) return { ok: false, error: 'No se encontró el registro.' };
        const enviar = async () => {
            const r = await window.clienteApi.pedir('POST', ruta, { tipo, id: apiId, motivo: norm(reason) });
            await recargarTras(COLECCIONES_POR_OPERACION[OPERACION_BAJA[kind]], r);
            if (!r.ok) {
                if (r.estado === 409) dibujar();
                return { ok: false, error: r.error };
            }
            return kind === 'company' ? { ok: true, codigoCorto: r.datos.codigoCorto } : { ok: true };
        };
        // La baja de una empresa se firma: una sola a la vez por empresa.
        return kind === 'company' ? window.clienteApi.unaVez('empresa:' + id, enviar) : enviar();
    }

    const deactivateEntity = (kind, id, reason) => cambiarEstadoBaja('/bajas', kind, id, reason);
    const reactivateEntity = (kind, id, reason) => cambiarEstadoBaja('/reactivaciones', kind, id, reason);

    // ---- Historial, bitácora, exportación y herramientas ----
    const LIMITE_PAGINA = 200;

    // Identifica los filtros con los que se pidió el historial (la vista compara contra esto).
    const claveHistorial = f => JSON.stringify([(f && f.kind) || 'todos', (f && f.from) || '', (f && f.to) || '']);

    function firmaHistorial(f) {
        return { folio: f.folio || '', label: f.tipo, decision: f.decision, at: f.creadaEn, short: f.codigoCorto, reason: f.motivo };
    }

    // Con antesDe pide la página siguiente y la agrega (sin repetir) a lo ya cargado con los mismos filtros.
    async function cargarHistorial(companyId, filtros) {
        const f = filtros || {};
        const clave = claveHistorial(f);
        const pagina = f.antesDe !== undefined && f.antesDe !== null;
        const consulta = {};
        if (f.kind && f.kind !== 'todos') consulta.tipo = f.kind;
        if (f.from) consulta.desde = f.from;
        if (f.to) consulta.hasta = f.to;
        if (pagina) consulta.antesDe = f.antesDe;
        consulta.limite = LIMITE_PAGINA;
        const llave = 'historial:' + companyId;
        const mia = generacion[llave] = (generacion[llave] || 0) + 1;
        const r = await window.clienteApi.pedir('GET', `/historial/empresas/${encodeURIComponent(companyId)}`, undefined, { consulta });
        // Una respuesta más vieja no pisa a una más nueva; con la sesión terminada ya no hay dónde guardar.
        if (generacion[llave] !== mia || r.estado === 401) return r.ok ? { ok: true } : { ok: false, estado: r.estado, error: r.error };
        const s = window.appState;
        if (!s.historial) s.historial = {};
        if (!r.ok) {
            // Un error al pedir más páginas no borra lo ya cargado.
            if (!pagina) s.historial[companyId] = { clave, movimientos: [], firmas: [], siguiente: null, error: r.error };
            return { ok: false, estado: r.estado, error: r.error };
        }
        const d = r.datos || {};
        const nuevos = (d.movimientos || []).map(T().movimiento);
        const previo = s.historial[companyId];
        if (pagina && previo && previo.clave === clave) {
            const ya = new Set(previo.movimientos.map(a => a.id));
            previo.movimientos = previo.movimientos.concat(nuevos.filter(a => !ya.has(a.id)));
            previo.siguiente = sinNulo(d.siguiente);
        } else {
            s.historial[companyId] = { clave, movimientos: nuevos, firmas: (d.firmas || []).map(firmaHistorial), siguiente: sinNulo(d.siguiente), error: null };
        }
        return { ok: true };
    }

    // Una página de la bitácora. Con antesDe se agrega a lo ya cargado; sin él reemplaza lo cargado.
    async function cargarBitacora(filtros) {
        const f = filtros || {};
        const consulta = { tipo: f.tipo, desde: f.desde, hasta: f.hasta, apartado: f.apartado, antesDe: f.antesDe, limite: LIMITE_PAGINA };
        // Una recarga de la primera página (recargar) que empezó después invalida esta respuesta.
        const base = generacion.bitacora || 0;
        const r = await window.clienteApi.pedir('GET', '/bitacora', undefined, { consulta });
        if (!r.ok) return { ok: false, estado: r.estado, error: r.error };
        if ((generacion.bitacora || 0) !== base) return { ok: true, descartada: true };
        const s = window.appState;
        const nuevos = ((r.datos && r.datos.movimientos) || []).map(T().movimiento);
        if (f.antesDe !== undefined && f.antesDe !== null) {
            const ya = new Set((s.auditLogs || []).map(a => a.id));
            s.auditLogs = (s.auditLogs || []).concat(nuevos.filter(a => !ya.has(a.id)));
        } else {
            s.auditLogs = nuevos;
        }
        s.bitacoraSiguiente = sinNulo(r.datos && r.datos.siguiente);
        return { ok: true };
    }

    // Descarga el archivo con un enlace temporal (la CSP no permite abrir data: ni window.open).
    function descargarBlob(blob, nombre) {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = nombre;
        a.className = 'hidden';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    }

    // El libro lo arma el servidor; en modo API no se llama a XLSX.
    async function exportToExcel() {
        if (!window.can(window.currentUser(), 'export')) return;
        const r = await window.clienteApi.pedirArchivo('/exportar/respaldo');
        if (!r.ok) {
            // Con 401 la sesión ya terminó y alTerminarSesion avisó.
            if (r.error !== window.clienteApi.MENSAJE_SESION_TERMINADA) window.customAlert('No se pudo exportar', r.error, 'error');
            return;
        }
        descargarBlob(r.blob, r.nombre);
        if (typeof window.showToast === 'function') window.showToast('Respaldo descargado');
    }

    // La API devuelve { tablas: [{ tabla, problemas }] }; aquí se aplana. registros va vacío (no hay firmas en el cliente).
    async function verifySignatureChain() {
        const r = await window.clienteApi.pedir('POST', '/herramientas/cadenas/verificar', {});
        if (!r.ok) return { ok: false, error: r.error, tablas: [], problemas: [], registros: [] };
        const tablas = (r.datos && r.datos.tablas) || [];
        const problemas = [];
        tablas.forEach(t => (t.problemas || []).forEach(p => problemas.push({ tabla: t.tabla, n: p.n, problema: p.problema })));
        return { ok: problemas.length === 0, tablas, problemas, registros: [] };
    }

    async function cargarUsuarios() {
        const r = await window.clienteApi.pedir('GET', '/herramientas/usuarios');
        const s = window.appState;
        if (!r.ok) {
            if (r.estado !== 401) s.usuariosHerramientasError = r.error;
            return { ok: false, estado: r.estado, error: r.error };
        }
        s.usuariosHerramientasError = null;
        s.usuariosHerramientas = Array.isArray(r.datos) ? r.datos : [];
        return { ok: true };
    }

    function copiarTexto(texto, aviso) {
        const listo = () => { if (typeof window.showToast === 'function') window.showToast(aviso); };
        const alterno = () => { if (typeof window.copyTextFallback === 'function') window.copyTextFallback(texto, listo); };
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(String(texto)).then(listo, alterno);
        else alterno();
    }

    // La contraseña temporal solo vive en esta función y en el aviso: no se guarda en appState.
    async function mostrarTemporal(usuario, temporal) {
        if (!window.Swal) {
            window.alert(`Contraseña temporal de ${usuario}: ${temporal}\n\nSe muestra una sola vez.`);
            return;
        }
        const caja = document.createElement('div');
        const texto = document.createElement('p');
        texto.className = 'text-sm text-gray-600 mb-3';
        texto.textContent = `Contraseña temporal de ${usuario}. Se muestra una sola vez; la persona deberá cambiarla al entrar.`;
        const codigo = document.createElement('code');
        codigo.className = 'block p-3 rounded-lg bg-gray-100 font-mono text-base font-bold break-all';
        codigo.textContent = temporal;
        caja.appendChild(texto);
        caja.appendChild(codigo);
        await window.Swal.fire({
            titleText: 'Contraseña restablecida',
            html: caja,
            icon: 'success',
            showCancelButton: true,
            confirmButtonText: 'Copiar contraseña',
            cancelButtonText: 'Cerrar',
            allowOutsideClick: false,
            preConfirm: () => { copiarTexto(temporal, 'Contraseña copiada'); return false; }
        });
    }

    async function restablecerContrasena(userId) {
        return window.clienteApi.unaVez('restablecer:' + userId, async () => {
            const r = await window.clienteApi.pedir('POST', `/herramientas/usuarios/${encodeURIComponent(userId)}/restablecer-contrasena`, {});
            if (!r.ok) return { ok: false, error: r.error };
            const fila = (window.appState.usuariosHerramientas || []).find(u => u.id === userId);
            await recargar(['bitacora']);
            await mostrarTemporal(fila ? fila.usuario : 'la persona usuaria', String(r.datos && r.datos.temporal));
            return { ok: true };
        });
    }

    async function restablecerTotp(userId) {
        return window.clienteApi.unaVez('restablecer:' + userId, async () => {
            const r = await window.clienteApi.pedir('POST', `/herramientas/usuarios/${encodeURIComponent(userId)}/restablecer-totp`, {});
            if (!r.ok) return { ok: false, error: r.error };
            await recargar(['bitacora']);
            return { ok: true, sesionesCerradas: r.datos && r.datos.sesionesCerradas };
        });
    }

    window.datosApi = {
        iniciar, cargarTodo, recargar, vaciar, COLECCIONES_POR_OPERACION,
        login, enviarCodigoTotp, inscribirTotp, activarTotp, cambiarContrasena, logout, estadoPendiente,
        submitRegistration, requestAdditionalModule, cancelRegistrationRequest, resolveRegistration, reviewRequest, expireRegistrationRequests,
        submitImportRequest, addImportDocuments, downloadImportDocument, cancelImportRequest, resolveImportRequest, annulImport,
        saveQuotaToDB, editQuota, saveAssignmentToDB, addSubstance, editSubstance, confirmSubstancePcg, addFiscalYear, editFiscalYear,
        updateCompany, deactivateEntity, reactivateEntity,
        cargarHistorial, claveHistorial, cargarBitacora, exportToExcel, verifySignatureChain,
        cargarUsuarios, restablecerContrasena, restablecerTotp
    };

    // Por omisión solo borra los datos; js/views/sesion.js la reemplaza con la pantalla de entrar y el aviso.
    window.alTerminarSesion = function() { window.datosApi.vaciar(); };
})();
