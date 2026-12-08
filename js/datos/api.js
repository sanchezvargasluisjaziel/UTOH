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

    function vaciar() {
        const s = window.appState;
        ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'registrationRequests', 'users'].forEach(k => { s[k] = []; });
        s.counters = {};
        s.signatureChain = { last: null, count: 0 };
        s.usuarioSesion = null;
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

    // Esqueleto: todavía sin sesión; arranca con el estado vacío.
    async function iniciar() {
        vaciar();
        return { ok: true };
    }

    window.datosApi = { iniciar, cargarTodo, recargar, vaciar, COLECCIONES_POR_OPERACION };

    // Task 6 le agrega la pantalla de entrar; por ahora solo borra los datos de negocio.
    window.alTerminarSesion = function() { window.datosApi.vaciar(); };
})();
