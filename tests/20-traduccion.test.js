'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');
const { crearFetchFalso } = require('./fetch-falso');

const plano = x => JSON.parse(JSON.stringify(x));
const ID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function cargar(rutas = {}) {
    const fetch = crearFetchFalso(rutas);
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    return { ctx, fetch };
}

test('empresa: campos de la API al estado de la aplicación', () => {
    const { ctx } = cargar();
    const api = {
        id: ID(1), nombre: 'Frío Prueba', rtn: '08011999123456', correo: 'a@x.hn', estado: 'activa', activo: true,
        bajaMotivo: null, bajaEn: null, creadaEn: '2026-12-01T10:00:00.000Z',
        representante: 'Ana Pérez', telefono: '9999-0000', direccion: 'Col. Centro'
    };
    assert.deepStrictEqual(plano(ctx.traduccion.empresa(api)), plano({
        id: ID(1), name: 'Frío Prueba', rtn: '08011999123456', email: 'a@x.hn', legalRep: 'Ana Pérez', phone: '9999-0000',
        address: 'Col. Centro', status: 'activa', active: true, createdAt: '2026-12-01T10:00:00.000Z', baja: undefined, assignments: []
    }));
});

test('empresa: nulos quedan como cadena vacía y la baja trae fecha y motivo', () => {
    const { ctx } = cargar();
    const api = {
        id: ID(2), nombre: 'Gas Prueba', rtn: '08011999654321', correo: null, estado: 'baja', activo: false,
        bajaMotivo: 'Cierre', bajaEn: '2026-12-02T08:00:00.000Z', creadaEn: '2026-11-01T10:00:00.000Z',
        representante: null, telefono: null, direccion: null
    };
    const e = plano(ctx.traduccion.empresa(api));
    assert.strictEqual(e.email, '');
    assert.strictEqual(e.legalRep, '');
    assert.strictEqual(e.phone, '');
    assert.strictEqual(e.address, '');
    assert.strictEqual(e.active, false);
    assert.deepStrictEqual(e.baja, { at: '2026-12-02T08:00:00.000Z', reason: 'Cierre' });
});

test('sustancia: confirmada, pendiente y equipo', () => {
    const { ctx } = cargar();
    const base = { id: ID(3), apartado: '1', fraccion: '2903.45.00.00', nombre: 'R-134a', pcg: 1430, pcgConfirmado: true, pcgNota: null, refrigerante: null, tipo: null, activo: true };
    assert.deepStrictEqual(plano(ctx.traduccion.sustancia(base)), plano({
        id: ID(3), name: 'R-134a', tariff: '2903.45.00.00', module: '1', gwp: 1430, gwpConfirmed: true, gwpPending: false,
        gwpNote: null, refrigerant: null, kind: undefined, active: true
    }));
    const pend = plano(ctx.traduccion.sustancia({ ...base, pcg: null, pcgConfirmado: false, pcgNota: 'Por confirmar con Honduras' }));
    assert.strictEqual(pend.gwpPending, true);
    assert.strictEqual(pend.gwpNote, 'Por confirmar con Honduras');
    // Con valor pero sin confirmar también queda por confirmar (botón "Confirmar PCG" del jefe).
    assert.strictEqual(plano(ctx.traduccion.sustancia({ ...base, pcg: 3985, pcgConfirmado: false })).gwpPending, true);
    // Los apartados 2 y 3 no llevan PCG que confirmar (como en la demo).
    assert.strictEqual(plano(ctx.traduccion.sustancia({ ...base, apartado: '2', pcg: null, pcgConfirmado: false })).gwpPending, false);
    const eq = plano(ctx.traduccion.sustancia({ ...base, apartado: '3', pcg: null, pcgConfirmado: false, refrigerante: 'R-410A', tipo: 'equipo' }));
    assert.strictEqual(eq.kind, 'equipo');
    assert.strictEqual(eq.refrigerant, 'R-410A');
    assert.strictEqual(eq.module, '3');
});

test('anio: id fy_AAAA y año', () => {
    const { ctx } = cargar();
    assert.deepStrictEqual(plano(ctx.traduccion.anio({ anio: 2031 })), { id: 'fy_2031', year: 2031 });
});

test('cuota: nombres y saldo', () => {
    const { ctx } = cargar();
    const saldo = { usadoTm: 1, pendienteTm: 2, disponibleTm: 7, usadoTco2: null, pendienteTco2: null, disponibleTco2: null };
    const api = { id: ID(4), empresaId: ID(1), empresaNombre: 'Frío Prueba', sustanciaId: ID(3), sustanciaNombre: 'R-134a', anio: 2031, limiteTm: 10, limiteTco2: 14300, activo: true, saldo };
    assert.deepStrictEqual(plano(ctx.traduccion.cuota(api)), {
        id: ID(4), company: 'Frío Prueba', companyId: ID(1), substance: 'R-134a', substanceId: ID(3),
        limit: 10, limitCO2: 14300, year: 2031, active: true, saldo
    });
});

test('asignar: copia las empresas con sus asignaciones y no toca las originales', () => {
    const { ctx } = cargar();
    const empresas = [
        { id: ID(1), name: 'A', assignments: [] },
        { id: ID(2), name: 'B', assignments: [{ module: '2', substance: 'viejo' }] },
        { id: ID(5), name: 'C', assignments: [] }
    ];
    const asig = [
        { id: ID(10), empresaId: ID(1), empresaNombre: 'A', apartado: '2', sustanciaId: ID(3), sustanciaNombre: 'R-290', activo: true },
        { id: ID(11), empresaId: ID(1), empresaNombre: 'A', apartado: '3', sustanciaId: ID(6), sustanciaNombre: 'Split', activo: false }
    ];
    const r = ctx.traduccion.asignar(empresas, asig);
    assert.deepStrictEqual(plano(r[0].assignments), [
        { module: '2', substance: 'R-290', apiId: ID(10), active: true },
        { module: '3', substance: 'Split', apiId: ID(11), active: false }
    ]);
    assert.deepStrictEqual(plano(r[1].assignments), []);
    assert.deepStrictEqual(plano(r[2].assignments), []);
    assert.notStrictEqual(r[0], empresas[0]);
    assert.deepStrictEqual(plano(empresas[1].assignments), [{ module: '2', substance: 'viejo' }]);
});

const importacionApi = (extra = {}) => ({
    id: ID(20), folioSolicitud: 'SOL-IMP-2031-M1-0001', folioUtoh: null, codigoAutorizacion: null, empresaId: ID(1), empresaNombre: 'Frío Prueba',
    apartado: '1', sustanciaId: ID(3), sustanciaNombre: 'R-134a', fraccion: '2903.45.00.00', cantidad: 3.5, fechaOrden: '2031-03-01',
    fechaLlegada: null, anioFiscal: 2031, descripcion: null, estadoEquipo: null, tipoArticulo: null, marca: null, origen: null,
    gasSustanciaId: null, gasTexto: null, cargaGasKg: null, pcgAplicado: null, tco2: null, vigencia: null, estado: 'pendiente',
    creadaEn: '2031-03-01T15:00:00.000Z', resueltaEn: null, resueltaPor: null, anuladaEn: null, anuladaPor: null, motivoAnulacion: null,
    resolucion: null, anulacion: null, ...extra
});

test('importacion: solicitud pendiente de apartado 1', () => {
    const { ctx } = cargar();
    const r = plano(ctx.traduccion.importacion(importacionApi()));
    assert.deepStrictEqual(r, {
        id: ID(20), module: '1', company: 'Frío Prueba', companyId: ID(1), type: 'R-134a', tariff: '2903.45.00.00', qty: 3.5,
        orderDate: '2031-03-01', arrivalDate: '', fiscalYear: 2031, productDescription: '', status: 'pendiente',
        requestFolio: 'SOL-IMP-2031-M1-0001', requestedAt: '2031-03-01T15:00:00.000Z', form: null, adjuntos: []
    });
});

test('importacion: el formulario y los documentos pasan tal como los manda la API', () => {
    const { ctx } = cargar();
    const formulario = { personaAutorizada: null, dniAutorizada: null, envases: null };
    const adjuntos = [{ id: ID(30), tipo: 'factura', nombre: 'f.pdf', mime: 'application/pdf', tamano: 10, creadoEn: '2031-03-01T15:00:00.000Z' }];
    const r = plano(ctx.traduccion.importacion(importacionApi({ formulario, adjuntos })));
    assert.deepStrictEqual(r.form, formulario);
    assert.deepStrictEqual(r.adjuntos, adjuntos);
});

test('importacion: aprobada con folio, código, vigencia y resolución', () => {
    const { ctx } = cargar();
    const api = importacionApi({
        estado: 'aprobada', folioUtoh: 'UTOH-2031-M1-0001', codigoAutorizacion: 'ABCD1234', vigencia: '2031-06-01', fechaLlegada: '2031-04-01',
        resolucion: { codigoCorto: 'FD-AB12', decision: 'aprobada', motivo: 'Cumple', por: 'jefe', creadaEn: '2031-03-02T09:00:00.000Z', importada: false }
    });
    const r = plano(ctx.traduccion.importacion(api));
    assert.strictEqual(r.trackingNumber, 'UTOH-2031-M1-0001');
    assert.strictEqual(r.authCode, 'ABCD1234');
    assert.strictEqual(r.validUntil, '2031-06-01');
    assert.strictEqual(r.arrivalDate, '2031-04-01');
    assert.deepStrictEqual(r.resolution, { decision: 'aprobada', reason: 'Cumple', by: 'jefe', at: '2031-03-02T09:00:00.000Z', short: 'FD-AB12', migrated: false });
    assert.strictEqual('anulacion' in r, false);
});

test('importacion: anulada e importada marcan migrated y llevan anulación', () => {
    const { ctx } = cargar();
    const api = importacionApi({
        estado: 'anulada',
        resolucion: { codigoCorto: 'FD-OLD1', decision: 'aprobada', motivo: 'Histórico', por: 'jefe', creadaEn: '2030-01-01T00:00:00.000Z', importada: true },
        anulacion: { codigoCorto: 'FD-AN01', decision: 'anulada', motivo: 'Error', por: 'jefe', creadaEn: '2031-03-05T09:00:00.000Z', importada: false }
    });
    const r = plano(ctx.traduccion.importacion(api));
    assert.strictEqual(r.resolution.migrated, true);
    assert.deepStrictEqual(r.anulacion, { decision: 'anulada', reason: 'Error', by: 'jefe', at: '2031-03-05T09:00:00.000Z', short: 'FD-AN01', migrated: false });
});

test('importacion: apartado 3 con equipo y gas', () => {
    const { ctx } = cargar();
    const api = importacionApi({
        apartado: '3', sustanciaNombre: 'Split System', cantidad: 2, descripcion: 'Equipos de oficina', estadoEquipo: 'nuevo', tipoArticulo: 'equipo',
        marca: 'MarcaX', origen: 'Japón', gasSustanciaId: ID(3), gasTexto: 'R-134a', cargaGasKg: 1.2
    });
    const r = plano(ctx.traduccion.importacion(api));
    assert.strictEqual(r.module, '3');
    assert.strictEqual(r.productDescription, 'Equipos de oficina');
    assert.strictEqual(r.condition, 'nuevo');
    assert.strictEqual(r.itemKind, 'equipo');
    assert.strictEqual(r.brand, 'MarcaX');
    assert.strictEqual(r.origin, 'Japón');
    assert.strictEqual(r.gasSubstanceId, ID(3));
    assert.strictEqual(r.gasLabel, 'R-134a');
    assert.strictEqual(r.gasChargeKg, 1.2);
});

test('solicitud: solicitud de registro', () => {
    const { ctx } = cargar();
    const api = {
        id: ID(30), folio: 'SOL-REG-2031-0001', empresaId: ID(1), empresaNombre: 'Frío Prueba', apartado: '2', estado: 'pendiente',
        creadaEn: '2031-03-01T10:00:00.000Z', venceEn: '2031-03-04T10:00:00.000Z', resueltaEn: null, motivo: null,
        reutiliza: false, anterior: null, propuesta: null
    };
    assert.deepStrictEqual(plano(ctx.traduccion.solicitud(api)), plano({
        id: ID(30), folio: 'SOL-REG-2031-0001', companyId: ID(1), module: '2', status: 'pendiente', createdAt: '2031-03-01T10:00:00.000Z',
        expiresAt: '2031-03-04T10:00:00.000Z', resolution: undefined, reutiliza: false, anterior: null, propuesta: null
    }));
});

test('solicitud: resuelta lleva la resolución con la forma de la demo', () => {
    const { ctx } = cargar();
    const api = {
        id: ID(31), folio: 'SOL-REG-2031-0002', empresaId: ID(1), empresaNombre: 'Frío Prueba', apartado: '1', estado: 'rechazada',
        creadaEn: '2031-03-01T10:00:00.000Z', venceEn: '2031-03-04T10:00:00.000Z', resueltaEn: '2031-03-02T10:00:00.000Z', motivo: 'Falta documentación',
        reutiliza: true, anterior: { nombre: 'A', correo: null, rtn: '1', representante: null, telefono: null, direccion: null },
        propuesta: { nombre: 'B', correo: null, rtn: '1', representante: null, telefono: null, direccion: null },
        resolucion: { codigoCorto: 'FD-RE01', decision: 'rechazada', motivo: 'Falta documentación', por: 'jefe', creadaEn: '2031-03-02T10:00:00.000Z', importada: false }
    };
    const r = plano(ctx.traduccion.solicitud(api));
    assert.deepStrictEqual(r.resolution, { decision: 'rechazada', reason: 'Falta documentación', by: 'jefe', at: '2031-03-02T10:00:00.000Z', short: 'FD-RE01', migrated: false });
    assert.strictEqual(r.reutiliza, true);
    assert.strictEqual(r.anterior.nombre, 'A');
    assert.strictEqual(r.propuesta.nombre, 'B');
});

test('movimiento: hora local, apartado y usuario', () => {
    const { ctx } = cargar();
    const fecha = new Date(2031, 2, 5, 14, 7, 30);
    const api = { n: 12, creadaEn: fecha.toISOString(), usuario: 'jefe', empresaId: ID(1), empresaNombre: 'Frío Prueba', apartado: '2', tipo: 'resolucion', accion: 'Aprobó algo' };
    assert.deepStrictEqual(plano(ctx.traduccion.movimiento(api)), {
        id: 'n12', timestamp: '2031-03-05 14:07', user: 'jefe', module: 'Sustancias reguladas sin cuota', moduleId: '2',
        companyId: ID(1), action: 'Aprobó algo', kind: 'resolucion'
    });
});

test('movimiento: sin usuario ni apartado es Sistema', () => {
    const { ctx } = cargar();
    const api = { n: 3, creadaEn: new Date(2031, 0, 2, 3, 4).toISOString(), usuario: null, empresaId: null, empresaNombre: null, apartado: null, tipo: 'general', accion: 'Algo' };
    const m = plano(ctx.traduccion.movimiento(api));
    assert.strictEqual(m.user, 'Sistema');
    assert.strictEqual(m.module, 'Sistema');
    assert.strictEqual(m.moduleId, undefined);
    assert.strictEqual(m.companyId, undefined);
    assert.strictEqual(m.timestamp, '2031-01-02 03:04');
});

test('usuarioSesion: forma del estado', () => {
    const { ctx } = cargar();
    assert.deepStrictEqual(plano(ctx.traduccion.usuarioSesion({ id: ID(40), usuario: 'jefe', rol: 'jefe', empresaId: null })),
        { id: ID(40), username: 'jefe', role: 'jefe', companyId: null, active: true });
});

test('las funciones de traducción no leen appState', () => {
    const { ctx } = cargar();
    ctx.appState = undefined;
    assert.doesNotThrow(() => ctx.traduccion.anio({ anio: 2031 }));
});

// ---------- datosApi ----------

const cuotaApi = (n, extra = {}) => ({
    id: ID(100 + n), empresaId: ID(1), empresaNombre: 'Frío Prueba', sustanciaId: ID(3), sustanciaNombre: 'R-134a', anio: 2031, limiteTm: n, limiteTco2: null, activo: true,
    saldo: { usadoTm: 0, pendienteTm: 0, disponibleTm: n, usadoTco2: null, pendienteTco2: null, disponibleTco2: null }, ...extra
});

test('recargar: reemplaza la colección cuando todas las peticiones pasan', async () => {
    const { ctx, fetch } = cargar({
        'GET /api/v1/cuotas': [{ estado: 200, cuerpo: Array.from({ length: 200 }, (_, i) => cuotaApi(i + 1)) }, { estado: 200, cuerpo: [cuotaApi(201)] }]
    });
    const r = await ctx.datosApi.recargar(['cuotas']);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(ctx.appState.quotas.length, 201);
    assert.strictEqual(ctx.appState.quotas[0].company, 'Frío Prueba');
    assert.strictEqual(fetch.llamadas.length, 2);
});

test('recargar: con la segunda página en error deja appState.quotas igual y devuelve el error', async () => {
    const { ctx } = cargar({
        'GET /api/v1/cuotas': [
            { estado: 200, cuerpo: Array.from({ length: 200 }, (_, i) => cuotaApi(i + 1)) },
            { estado: 500, cuerpo: { error: 'Ocurrió un error. Intenta de nuevo.', idPeticion: 'q1' } }
        ]
    });
    const antes = ctx.appState.quotas;
    const copia = JSON.stringify(antes);
    const r = await ctx.datosApi.recargar(['cuotas']);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'Ocurrió un error. Intenta de nuevo. (referencia q1)');
    assert.strictEqual(ctx.appState.quotas, antes);
    assert.strictEqual(JSON.stringify(ctx.appState.quotas), copia);
});

test('recargar: si una de varias colecciones falla no se cambia ninguna', async () => {
    const { ctx } = cargar({
        'GET /api/v1/importaciones': { estado: 200, cuerpo: [importacionApi()] },
        'GET /api/v1/cuotas': { estado: 500, cuerpo: { error: 'Ocurrió un error. Intenta de nuevo.' } }
    });
    const antes = ctx.appState.imports;
    const r = await ctx.datosApi.recargar(['importaciones', 'cuotas']);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ctx.appState.imports, antes);
});

test('recargar: empresas con límite 500, sustancias 1000, años una sola vez sin paginar', async () => {
    const { ctx, fetch } = cargar({
        'GET /api/v1/empresas': { estado: 200, cuerpo: [] },
        'GET /api/v1/sustancias': { estado: 200, cuerpo: [] },
        'GET /api/v1/anios': { estado: 200, cuerpo: [{ anio: 2031 }, { anio: 2032 }] }
    });
    const r = await ctx.datosApi.recargar(['empresas', 'sustancias', 'anios']);
    assert.strictEqual(r.ok, true);
    const params = u => fetch.llamadas.filter(l => l.url === u).length;
    assert.strictEqual(params('/api/v1/empresas'), 1);
    assert.strictEqual(params('/api/v1/sustancias'), 1);
    assert.strictEqual(params('/api/v1/anios'), 1);
    assert.deepStrictEqual(plano(ctx.appState.fiscalYears), [{ id: 'fy_2031', year: 2031 }, { id: 'fy_2032', year: 2032 }]);
});

test('recargar: asignaciones se aplican sobre las empresas; recargar empresas conserva las asignaciones', async () => {
    const empresa = { id: ID(1), nombre: 'A', rtn: '1', correo: null, estado: 'activa', activo: true, bajaMotivo: null, bajaEn: null, creadaEn: '2031-01-01T00:00:00.000Z', representante: null, telefono: null, direccion: null };
    const { ctx } = cargar({
        'GET /api/v1/empresas': { estado: 200, cuerpo: [empresa] },
        'GET /api/v1/asignaciones': { estado: 200, cuerpo: [{ id: ID(10), empresaId: ID(1), empresaNombre: 'A', apartado: '2', sustanciaId: ID(3), sustanciaNombre: 'R-290', activo: true }] }
    });
    assert.strictEqual((await ctx.datosApi.recargar(['empresas', 'asignaciones'])).ok, true);
    assert.strictEqual(ctx.appState.companies[0].assignments.length, 1);
    assert.strictEqual((await ctx.datosApi.recargar(['empresas'])).ok, true);
    assert.strictEqual(ctx.appState.companies[0].assignments.length, 1);
    assert.strictEqual(ctx.appState.companies[0].assignments[0].substance, 'R-290');
});

test('recargar: la bitácora solo se pide con viewAudit y una sola página de 200', async () => {
    const mov = { n: 1, creadaEn: '2031-03-05T10:00:00.000Z', usuario: 'jefe', empresaId: null, empresaNombre: null, apartado: null, tipo: 'general', accion: 'Algo' };
    const { ctx, fetch } = cargar({ 'GET /api/v1/bitacora': { estado: 200, cuerpo: { movimientos: [mov], siguiente: 1 } } });
    ctx.appState.usuarioSesion = { id: ID(40), username: 'x', role: 'empresa', companyId: ID(1), active: true };
    assert.strictEqual((await ctx.datosApi.recargar(['bitacora'])).ok, true);
    assert.strictEqual(fetch.llamadas.length, 0);
    ctx.appState.usuarioSesion = { id: ID(41), username: 'jefe', role: 'jefe', companyId: null, active: true };
    assert.strictEqual((await ctx.datosApi.recargar(['bitacora'])).ok, true);
    assert.strictEqual(fetch.llamadas.length, 1);
    assert.strictEqual(ctx.appState.auditLogs.length, 1);
    assert.strictEqual(ctx.appState.auditLogs[0].id, 'n1');
});

test('vaciar: deja vacías las colecciones y usuarioSesion en null', () => {
    const { ctx } = cargar();
    ctx.appState.usuarioSesion = { id: 'x' };
    ctx.datosApi.vaciar();
    for (const k of ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'registrationRequests', 'users']) {
        assert.deepStrictEqual(plano(ctx.appState[k]), [], k);
    }
    assert.strictEqual(ctx.appState.usuarioSesion, null);
});

test('alTerminarSesion por omisión vacía los datos', () => {
    const { ctx } = cargar();
    // sin la sustitución de la prueba: se vuelve a cargar solo con el archivo real
    const ctx2 = loadApp(undefined, { modo: 'api', fetch: crearFetchFalso({}) });
    ctx2.appState.quotas.push({ id: 'q' });
    ctx2.alTerminarSesion();
    assert.strictEqual(ctx2.appState.quotas.length, 0);
    assert.ok(ctx);
});

test('COLECCIONES_POR_OPERACION: cada operación pide lo que cambia', () => {
    const { ctx } = cargar();
    const c = plano(ctx.datosApi.COLECCIONES_POR_OPERACION);
    assert.deepStrictEqual(c.registro, ['solicitudes', 'empresas', 'bitacora']);
    assert.deepStrictEqual(c.solicitudes, ['solicitudes', 'empresas', 'cuotas', 'importaciones', 'bitacora']);
    assert.deepStrictEqual(c.importaciones, ['importaciones', 'cuotas', 'anios', 'bitacora']);
    assert.deepStrictEqual(c.cuotas, ['cuotas', 'bitacora']);
    assert.deepStrictEqual(c.asignaciones, ['asignaciones', 'bitacora']);
    assert.deepStrictEqual(c.sustancias, ['sustancias', 'bitacora']);
    assert.deepStrictEqual(c.anios, ['anios', 'bitacora']);
    assert.deepStrictEqual(c.editarEmpresa, ['empresas', 'bitacora']);
    assert.deepStrictEqual(c.bajaEmpresa, ['empresas', 'sustancias', 'cuotas', 'asignaciones', 'importaciones', 'solicitudes', 'bitacora']);
    assert.deepStrictEqual(c.bajaSustancia, ['sustancias', 'cuotas', 'asignaciones', 'bitacora']);
    assert.deepStrictEqual(c.bajaCuota, ['cuotas', 'bitacora']);
    assert.deepStrictEqual(c.bajaAsignacion, ['asignaciones', 'bitacora']);
});

// ---------- correcciones de la revisión ----------

test('cargarTodo con rol ing: no pide las solicitudes de registro y pasa', async () => {
    const vacio = { estado: 200, cuerpo: [] };
    const { ctx, fetch } = cargar({
        'GET /api/v1/empresas': vacio, 'GET /api/v1/sustancias': vacio, 'GET /api/v1/anios': vacio, 'GET /api/v1/cuotas': vacio,
        'GET /api/v1/asignaciones': vacio, 'GET /api/v1/importaciones': vacio,
        'GET /api/v1/registro/solicitudes': { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.' } },
        'GET /api/v1/bitacora': { estado: 200, cuerpo: { movimientos: [], siguiente: null } }
    });
    ctx.appState.usuarioSesion = { id: 'u', username: 'ing.sistemas', role: 'ing', companyId: null, active: true };
    const r = await ctx.datosApi.cargarTodo();
    assert.strictEqual(r.ok, true);
    assert.ok(!fetch.llamadas.some(l => l.url === '/api/v1/registro/solicitudes'));
});

test('cargarTodo: la empresa y el jefe sí piden las solicitudes', async () => {
    for (const role of ['empresa', 'jefe']) {
        const { ctx, fetch } = cargar({ 'GET /api/v1/registro/solicitudes': { estado: 200, cuerpo: [] } });
        ctx.appState.usuarioSesion = { id: 'u', username: 'x', role, companyId: null, active: true };
        assert.strictEqual((await ctx.datosApi.recargar(['solicitudes'])).ok, true);
        assert.strictEqual(fetch.llamadas.length, 1, role);
    }
});

test('vaciar: también reinicia counters y signatureChain', () => {
    const { ctx } = cargar();
    ctx.appState.counters = { x: 3 };
    ctx.appState.signatureChain = { last: 'abc', count: 4 };
    ctx.datosApi.vaciar();
    assert.deepStrictEqual(plano(ctx.appState.counters), {});
    assert.deepStrictEqual(plano(ctx.appState.signatureChain), { last: null, count: 0 });
});

test('siete 401 en paralelo terminan la sesión una sola vez; tras un éxito vuelve a poder terminarla', async () => {
    const no = { estado: 401, cuerpo: { error: 'No autenticado.' } };
    const { ctx } = cargar({ 'GET /api/v1/empresas': no, 'GET /api/v1/sustancias': no, 'GET /api/v1/anios': no, 'GET /api/v1/cuotas': no,
        'GET /api/v1/asignaciones': no, 'GET /api/v1/importaciones': no, 'GET /api/v1/bitacora': { estado: 200, cuerpo: {} } });
    ctx.__terminadas = 0;
    ctx.alTerminarSesion = () => { ctx.__terminadas++; };
    ctx.appState.usuarioSesion = { id: 'u', username: 'jefe', role: 'jefe', companyId: null, active: true };
    const r = await ctx.datosApi.recargar(['empresas', 'sustancias', 'anios', 'cuotas', 'asignaciones', 'importaciones']);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ctx.__terminadas, 1);
    await ctx.clienteApi.pedir('GET', '/bitacora');
    await ctx.clienteApi.pedir('GET', '/empresas');
    assert.strictEqual(ctx.__terminadas, 2);
});

test('recargar: una llamada vieja que termina después no pisa a la más nueva', async () => {
    let n = 0;
    const lento = [];
    const fetch = async () => {
        const mio = ++n;
        if (mio === 1) await new Promise(r => lento.push(r));
        return new Response(JSON.stringify([{ anio: mio === 1 ? 2001 : 2002 }]), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    const vieja = ctx.datosApi.recargar(['anios']);
    const nueva = await ctx.datosApi.recargar(['anios']);
    assert.strictEqual(nueva.ok, true);
    lento[0]();
    await vieja;
    assert.deepStrictEqual(plano(ctx.appState.fiscalYears), [{ id: 'fy_2002', year: 2002 }]);
});
