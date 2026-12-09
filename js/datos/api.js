/* Capa de datos conectada a la API (esqueleto de la Etapa 3: carga y reemplazo de colecciones).
   No guarda nada en localStorage ni sessionStorage; el estado vive solo en window.appState. */
(function() {
    const COLECCIONES = ['empresas', 'sustancias', 'anios', 'cuotas', 'asignaciones', 'importaciones', 'solicitudes', 'bitacora'];

    // Qué colecciones se vuelven a pedir después de cada operación de escritura.
    const COLECCIONES_POR_OPERACION = {
        registro: ['solicitudes', 'empresas', 'bitacora'],
        solicitudes: ['solicitudes', 'empresas', 'bitacora'],
        importaciones: ['importaciones', 'cuotas', 'bitacora'],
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
            return r.ok ? { ok: true, datos: ((r.datos && r.datos.movimientos) || []).map(T().movimiento) } : r;
        }
    };

    const CLAVE_ESTADO = { empresas: 'companies', sustancias: 'substances', anios: 'fiscalYears', cuotas: 'quotas', importaciones: 'imports', solicitudes: 'registrationRequests', bitacora: 'auditLogs' };

    // Estado de la API cuando la sesión existe pero aún no está completa
    // ('falta_totp' | 'inscribir_totp' | 'cambiar_contrasena'); null si no hay sesión o ya es completa.
    let pendiente = null;

    function vaciar() {
        const s = window.appState;
        ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'registrationRequests', 'users'].forEach(k => { s[k] = []; });
        s.counters = {};
        s.signatureChain = { last: null, count: 0 };
        s.usuarioSesion = null;
        pendiente = null;
    }

    // Pide las colecciones y las reemplaza en appState solo si TODAS las peticiones pasaron.
    async function recargar(colecciones) {
        const pedir = COLECCIONES.filter(c => (colecciones || []).includes(c));
        const mias = {};
        pedir.forEach(c => { mias[c] = generacion[c] = (generacion[c] || 0) + 1; });
        const resultados = await Promise.all(pedir.map(c => PEDIDOS[c]()));
        const fallo = resultados.find(r => !r.ok);
        if (fallo) return { ok: false, estado: fallo.estado, error: fallo.error };
        const por = {};
        // Una llamada más vieja no pisa lo que ya aplicó una más nueva de la misma colección.
        pedir.forEach((c, i) => { if (generacion[c] === mias[c]) por[c] = resultados[i].datos; });
        const s = window.appState;
        const previas = new Map((s.companies || []).map(e => [e.id, e.assignments]));
        Object.keys(CLAVE_ESTADO).forEach(c => {
            if (por[c] !== undefined && por[c] !== null) s[CLAVE_ESTADO[c]] = por[c];
        });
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
    async function logout() {
        try {
            await window.clienteApi.pedir('POST', '/auth/salir', {}, { sinSesion: true });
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
    // Recarga lo que cambia la operación aunque haya fallado (un 409 deja la pantalla al día).
    async function conRecarga(operacion, r) {
        await recargar(COLECCIONES_POR_OPERACION[operacion]);
        return r;
    }

    async function submitRegistration(input) {
        const d = input || {};
        const texto = v => String(v === undefined || v === null ? '' : v).trim();
        const apartados = [...new Set((Array.isArray(d.modules) ? d.modules : []).map(String))];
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
        await conRecarga('registro', r);
        return r.ok ? { ok: true, request: T().solicitud(r.datos) } : { ok: false, error: r.error };
    }

    async function cancelRegistrationRequest(requestId) {
        const r = await window.clienteApi.pedir('POST', `/registro/solicitudes/${encodeURIComponent(requestId)}/cancelar`, {});
        await conRecarga('registro', r);
        return r.ok ? { ok: true, request: T().solicitud(r.datos) } : { ok: false, error: r.error };
    }

    async function resolveRegistration(requestId, decision, reason) {
        return window.clienteApi.unaVez('registro:' + requestId, async () => {
            const r = await window.clienteApi.pedir('POST', `/registro/solicitudes/${encodeURIComponent(requestId)}/resolver`, { decision, motivo: reason });
            await conRecarga('solicitudes', r);
            return r.ok ? { ok: true, codigoCorto: r.datos.codigoCorto } : { ok: false, error: r.error };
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

    async function submitImportRequest(input) {
        const d = input || {};
        const mod = String(d.module);
        const sustancias = window.appState.substances || [];
        const sustancia = sustancias.find(s => s.name === d.substance && String(s.module) === mod);
        if (!sustancia) return { ok: false, error: 'Selecciona una sustancia del catálogo.' };
        const cuerpo = {
            apartado: mod, sustanciaId: sustancia.id, fraccion: textoONulo(d.tariff), cantidad: d.qty,
            fechaOrden: String(d.orderDate || ''), fechaLlegada: textoONulo(d.arrivalDate),
            descripcion: null, estadoEquipo: null, tipoArticulo: null, marca: null, origen: null,
            gasSustanciaId: null, gasTexto: null, cargaGasKg: null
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
        const r = await window.clienteApi.pedir('POST', '/importaciones', cuerpo);
        await recargarImportaciones(r);
        return r.ok ? { ok: true, imp: T().importacion(r.datos) } : { ok: false, error: r.error };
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

    const resolveImportRequest = (impId, decision, reason) => firmarImportacion(impId, 'resolver', { decision, motivo: reason });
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
            if (r.estado === 409) window.renderAll();
            return false;
        }
        window.showToast(`Cuota guardada para ${company}`);
        window.renderAll();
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
            if (r.estado === 409) window.renderAll();
            return false;
        }
        window.showToast(`${company} asignada a "${window.moduleName(module)}"`);
        window.renderAll();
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
        if (!r.ok && r.estado === 409) window.renderAll();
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
                if (r.estado === 409) window.renderAll();
                return { ok: false, error: r.error };
            }
            return kind === 'company' ? { ok: true, codigoCorto: r.datos.codigoCorto } : { ok: true };
        };
        // La baja de una empresa se firma: una sola a la vez por empresa.
        return kind === 'company' ? window.clienteApi.unaVez('empresa:' + id, enviar) : enviar();
    }

    const deactivateEntity = (kind, id, reason) => cambiarEstadoBaja('/bajas', kind, id, reason);
    const reactivateEntity = (kind, id, reason) => cambiarEstadoBaja('/reactivaciones', kind, id, reason);

    window.datosApi = {
        iniciar, cargarTodo, recargar, vaciar, COLECCIONES_POR_OPERACION,
        login, enviarCodigoTotp, inscribirTotp, activarTotp, cambiarContrasena, logout, estadoPendiente,
        submitRegistration, requestAdditionalModule, cancelRegistrationRequest, resolveRegistration, expireRegistrationRequests,
        submitImportRequest, cancelImportRequest, resolveImportRequest, annulImport,
        saveQuotaToDB, editQuota, saveAssignmentToDB, addSubstance, editSubstance, addFiscalYear, editFiscalYear,
        updateCompany, deactivateEntity, reactivateEntity
    };

    // Por omisión solo borra los datos; js/views/sesion.js la reemplaza con la pantalla de entrar y el aviso.
    window.alTerminarSesion = function() { window.datosApi.vaciar(); };
})();
