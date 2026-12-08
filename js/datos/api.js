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

    window.datosApi = {
        iniciar, cargarTodo, recargar, vaciar, COLECCIONES_POR_OPERACION,
        login, enviarCodigoTotp, inscribirTotp, activarTotp, cambiarContrasena, logout, estadoPendiente,
        submitRegistration, requestAdditionalModule, cancelRegistrationRequest, resolveRegistration, expireRegistrationRequests,
        submitImportRequest, cancelImportRequest, resolveImportRequest, annulImport
    };

    // Por omisión solo borra los datos; js/views/sesion.js la reemplaza con la pantalla de entrar y el aviso.
    window.alTerminarSesion = function() { window.datosApi.vaciar(); };
})();
