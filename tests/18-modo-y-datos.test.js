'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const nodeCrypto = require('node:crypto');
const { loadApp } = require('./harness');
const { crearFetchFalso } = require('./fetch-falso');
const { formularioDe } = require('./formulario-valido');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const CONFIG = 'GET /api/v1/config/cliente';

// ---------- detectarModo ----------

test('detectarModo: { modo: "api" } en JSON es api', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 200, cuerpo: { modo: 'api' } } });
    assert.strictEqual(await ctx.detectarModo(f), 'api');
    assert.deepStrictEqual(f.llamadas.map(l => `${l.metodo} ${l.url}`), [CONFIG]);
});

test('detectarModo: usa credentials same-origin', async () => {
    const ctx = loadApp();
    let opciones;
    const f = async (url, init) => { opciones = init; return new Response(JSON.stringify({ modo: 'api' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    assert.strictEqual(await ctx.detectarModo(f), 'api');
    assert.strictEqual(opciones.credentials, 'same-origin');
});

test('detectarModo: 404 con HTML (Pages) es demo', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 404, cuerpo: '<html>404</html>' } });
    assert.strictEqual(await ctx.detectarModo(f), 'demo');
});

test('detectarModo: 404 con JSON (la API viva sin la ruta) es sin-conexion, no demo', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 404, cuerpo: { error: 'No encontrado.' } } });
    assert.strictEqual(await ctx.detectarModo(f), 'sin-conexion');
    const g = crearFetchFalso({ [CONFIG]: { estado: 404, cuerpo: '{"error":"x"}', encabezados: { 'content-type': 'application/problem+json' } } });
    assert.strictEqual(await ctx.detectarModo(g), 'sin-conexion');
    // 404 sin tipo de contenido (servidor de archivos mínimo) sigue siendo la demostración
    const h = async () => new Response(null, { status: 404 });
    assert.strictEqual(await ctx.detectarModo(h), 'demo');
});

test('detectarModo: 200 con text/html es demo', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 200, cuerpo: '<html>hola</html>' } });
    assert.strictEqual(await ctx.detectarModo(f), 'demo');
});

test('detectarModo: { modo: "demo" } es demo', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 200, cuerpo: { modo: 'demo' } } });
    assert.strictEqual(await ctx.detectarModo(f), 'demo');
});

test('detectarModo: 2xx con JSON que no es la configuración es demo', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 200, cuerpo: '{"hola":1', encabezados: { 'content-type': 'application/json' } } });
    assert.strictEqual(await ctx.detectarModo(f), 'demo');
});

test('detectarModo: página abierta desde file: es demo sin llamar a fetch', async () => {
    const ctx = loadApp();
    ctx.location = { protocol: 'file:' };
    const f = crearFetchFalso({ [CONFIG]: { red: true } });
    assert.strictEqual(await ctx.detectarModo(f), 'demo');
    assert.strictEqual(f.llamadas.length, 0);
});

test('detectarModo: sin fetch (navegador muy viejo) es demo', async () => {
    const ctx = loadApp();
    assert.strictEqual(await ctx.detectarModo(undefined), 'demo');
});

test('detectarModo: error de red en http(s) es sin-conexion', async () => {
    const ctx = loadApp();
    ctx.location = { protocol: 'https:' };
    const f = crearFetchFalso({ [CONFIG]: { red: true } });
    assert.strictEqual(await ctx.detectarModo(f), 'sin-conexion');
});

for (const estado of [500, 502, 503, 429, 401, 403]) {
    test(`detectarModo: ${estado} es sin-conexion`, async () => {
        const ctx = loadApp();
        const f = crearFetchFalso({ [CONFIG]: { estado, cuerpo: { error: 'x' } } });
        assert.strictEqual(await ctx.detectarModo(f), 'sin-conexion');
    });
}

test('detectarModo: 503 con HTML del balanceador es sin-conexion', async () => {
    const ctx = loadApp();
    const f = crearFetchFalso({ [CONFIG]: { estado: 503, cuerpo: '<html>503</html>' } });
    assert.strictEqual(await ctx.detectarModo(f), 'sin-conexion');
});

test('detectarModo: una respuesta que nunca llega es sin-conexion en menos de 3500 ms', async () => {
    const ctx = loadApp();
    const inicio = Date.now();
    const modo = await ctx.detectarModo(() => new Promise(() => {}));
    assert.strictEqual(modo, 'sin-conexion');
    assert.ok(Date.now() - inicio < 3500, 'tardó demasiado');
});

// ---------- elegirDatos ----------

test('elegirDatos fija UTOH_MODO y datos', () => {
    const ctx = loadApp();
    ctx.elegirDatos('demo');
    assert.strictEqual(ctx.UTOH_MODO, 'demo');
    assert.strictEqual(ctx.datos, ctx.datosDemo);
    assert.strictEqual(ctx.esModoApi(), false);
    ctx.datosApi = { marca: 1 };
    ctx.elegirDatos('api');
    assert.strictEqual(ctx.UTOH_MODO, 'api');
    assert.strictEqual(ctx.datos, ctx.datosApi);
    assert.strictEqual(ctx.esModoApi(), true);
});

test('elegirDatos("api") sin datosApi no lanza (el arranque avisa)', () => {
    const ctx = loadApp();
    ctx.datosApi = undefined;
    assert.doesNotThrow(() => ctx.elegirDatos('api'));
    assert.strictEqual(ctx.datos, undefined);
});

// ---------- demo: solo se llama a fetch para detectar el modo ----------

test('en demo solo se llama a fetch para detectar el modo', async () => {
    const f = crearFetchFalso({ [CONFIG]: { estado: 404, cuerpo: '<html>404</html>' } });
    const ctx = loadApp(undefined, { now: NOW, fetch: f });
    assert.strictEqual(await ctx.detectarModo(), 'demo');
    await ctx.submitRegistration({
        name: 'Frio Nuevo S.A.', rtn: '08011999123456', legalRep: 'Ana Perez', email: 'ana@frionuevo.com',
        phone: '9999-0000', address: 'Tegucigalpa', password: 'Clave1234567', modules: ['1']
    });
    const entrada = await ctx.login('friomax.sa', 'Demo2026!');
    assert.strictEqual(entrada.ok, true);
    await ctx.submitImportRequest({ module: '1', substance: 'R-134a', tariff: '2903.39', qty: 10, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe('1', 10) });
    ctx.setSession('u_jefe');
    await ctx.saveQuotaToDB('FrioMax S.A.', 'R-22', 77, 2026, null);
    const cuota = ctx.appState.quotas.find(q => q.substance === 'R-22');
    await ctx.deactivateEntity('quota', cuota.id, 'Prueba');
    await ctx.addFiscalYear(2030);
    assert.deepStrictEqual(f.llamadas.map(l => `${l.metodo} ${l.url}`), [CONFIG]);
});

// ---------- delegadores ----------

const DELEGADOS = [
    'login', 'logout', 'switchDemoUser',
    'submitRegistration', 'requestAdditionalModule', 'cancelRegistrationRequest', 'resolveRegistration', 'reviewRequest', 'expireRegistrationRequests',
    'submitImportRequest', 'addImportDocuments', 'downloadImportDocument', 'cancelImportRequest', 'resolveImportRequest', 'annulImport',
    'saveQuotaToDB', 'editQuota', 'saveAssignmentToDB',
    'addSubstance', 'editSubstance', 'confirmSubstancePcg', 'addFiscalYear', 'editFiscalYear',
    'updateCompany', 'deactivateEntity', 'reactivateEntity',
    'exportToExcel', 'verifySignatureChain',
    'resetToDemoData', 'restoreUTOHCatalog', 'applyBackupState', 'retryLegacyMigration'
];

test('cada delegador llama a window.datos con su mismo nombre y argumentos', () => {
    const ctx = loadApp();
    const registro = [];
    ctx.datos = {};
    DELEGADOS.forEach(nombre => { ctx.datos[nombre] = (...a) => { registro.push([nombre, a]); return nombre; }; });
    DELEGADOS.forEach(nombre => {
        assert.strictEqual(typeof ctx[nombre], 'function', nombre);
        registro.length = 0;
        const r = ctx[nombre]('x', 2);
        assert.strictEqual(r, nombre);
        assert.deepStrictEqual(registro.map(([n]) => n), [nombre]);
        assert.deepStrictEqual(Array.from(registro[0][1]), ['x', 2]);
    });
});

test('datosDemo expone todas las operaciones y cada una devuelve una promesa', () => {
    const ctx = loadApp();
    [...DELEGADOS, 'iniciar'].forEach(nombre => assert.strictEqual(typeof ctx.datosDemo[nombre], 'function', nombre));
    ctx.setSession('u_jefe');
    assert.strictEqual(typeof ctx.datosDemo.addFiscalYear(2031).then, 'function');
});

// ---------- datosDemo conserva la lógica ----------

// Secuencia fija; el SHA-256 de abajo se calculó con el código anterior al traslado (sin fechas ni azar reales).
// Desde que el registro admite un solo apartado, la segunda solicitud (la rechazada) es de otra empresa; el
// SHA-256 de esta secuencia se recalculó con el código anterior a ese cambio.
// Desde que la demo guarda tCO2 y pcgAplicado al aprobar (decisión 2.8 A) la huella cambió de nuevo: se
// comprobó que, al quitar esos dos campos de la única importación aprobada, el estado da la huella anterior
// (5e80e101…), así que la diferencia es solo lo que se guarda ahora al aprobar.
// Desde que la contraseña del registro pide de 12 a 128 caracteres la secuencia usa 'Clave1234567'; las dos
// huellas se recalcularon con el código anterior a ese cambio y la misma contraseña, y dan lo mismo.
async function secuencia(ctx) {
    vm.runInContext(`(() => { let s = 12345; Math.random = () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })()`, ctx);
    let n = 0;
    ctx.crypto = {
        subtle: nodeCrypto.webcrypto.subtle,
        getRandomValues: arr => { for (let i = 0; i < arr.length; i++) arr[i] = (++n * 37) % 256; return arr; }
    };
    const reg = await ctx.submitRegistration({
        name: 'Frio Nuevo S.A.', rtn: '08011999123456', legalRep: 'Ana Perez', email: 'ana@frionuevo.com',
        phone: '9999-0000', address: 'Tegucigalpa', password: 'Clave1234567', modules: ['1']
    });
    const rechazada = await ctx.submitRegistration({
        name: 'Equipos Sur S.A.', rtn: '08011999654321', legalRep: 'Luis Rivera', email: 'luis@equipossur.com',
        phone: '9999-1111', address: 'San Pedro Sula', password: 'Clave1234567', modules: ['2']
    });
    ctx.setSession('u_jefe');
    await ctx.resolveRegistration(reg.requests[0].id, 'aprobada', 'Cumple');
    await ctx.resolveRegistration(rechazada.requests[0].id, 'rechazada', 'No cumple');
    await ctx.login('friomax.sa', 'Demo2026!');
    const imp = await ctx.submitImportRequest({ module: '1', substance: 'R-134a', tariff: '2903.39', qty: 100, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe('1', 100) });
    const otra = await ctx.submitImportRequest({ module: '1', substance: 'R-134a', tariff: '2903.39', qty: 10, orderDate: '2026-06-16', arrivalDate: '2026-06-30', form: formularioDe('1', 10) });
    await ctx.cancelImportRequest(otra.imp.id);
    ctx.setSession('u_jefe');
    await ctx.resolveImportRequest(imp.imp.id, 'aprobada', 'Ok');
    await ctx.annulImport(imp.imp.id, 'Error de captura');
    ctx.setSession('u_jefe');
    await ctx.saveQuotaToDB('FrioMax S.A.', 'R-22', 77, 2026, null);
    await ctx.updateCompany('c1', { name: 'FrioMax Nueva', rtn: '08011990100001', legalRep: 'Rep', email: 'nuevo@friomax.demo', phone: '9', address: 'Dir' });
    const sub = ctx.appState.substances.find(s => String(s.module) === '2');
    await ctx.deactivateEntity('substance', sub.id, 'Ya no se regula');
    await ctx.reactivateEntity('substance', sub.id, 'Vuelve');
    await ctx.deactivateEntity('company', 'c2', 'A solicitud de la empresa');
    await ctx.reactivateEntity('company', 'c2', 'Regresa');
    await ctx.logout();
    await ctx.switchDemoUser('u_ing_sistemas');
    return huella(comoAntes(ctx.appState));
}
// Dos cambios posteriores que no son de los datos: la pestaña inicial ya no es 'quotas' (la pone el rol al dibujar) y
// los movimientos migrados llevan la hora local, que depende del equipo. Se regresan a como estaban.
const comoAntes = estado => ({
    ...estado, activeTab: 'quotas',
    auditLogs: estado.auditLogs.map(a => (a.id.startsWith('aud_mig_') ? { ...a, timestamp: new Date(NOW).toISOString().slice(0, 16).replace('T', ' ') } : a))
});
const huella = estado => nodeCrypto.createHash('sha256').update(JSON.stringify(estado)).digest('hex');

test('datosDemo conserva la lógica: el estado final coincide con el calculado antes del traslado', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    // Desde el paso del encargado, cada decisión del jefe sin esa revisión agrega un movimiento 'revision'. Aquí se
    // apartan antes de guardarse: todo lo demás debe dar las mismas huellas que antes de ese cambio.
    const logAudit = ctx.logAudit;
    const revisiones = [];
    ctx.logAudit = (texto, modulo, meta) => (meta && meta.kind === 'revision' ? revisiones.push(texto) : logAudit(texto, modulo, meta));
    const hash = await secuencia(ctx);
    assert.strictEqual(revisiones.length, 3);
    assert.ok(revisiones.every(t => t.startsWith('Decidió sin la revisión del encargado')));
    // Con el formulario oficial cada importación guarda además `form` y `adjuntos`; sin esos dos campos el
    // estado sigue dando la huella anterior.
    const sinFormulario = JSON.parse(JSON.stringify(comoAntes(ctx.appState)));
    sinFormulario.imports.forEach(i => { delete i.form; delete i.adjuntos; });
    assert.strictEqual(huella(sinFormulario), '38f1669ae7d355228e9ffe39db83fae0b5ca6e07d291cfbcf7467db9e13be233');
    assert.strictEqual(hash, 'fdb347ccc2f2824a4afa4c24abc8bb6d810e3a9615f10389dc77e490917569d5');
});

// ---------- operaciones extraídas de las vistas ----------

test('addFiscalYear valida, agrega y deja constancia en la bitácora', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_jefe');
    const antes = ctx.appState.fiscalYears.length;
    const mala = await ctx.addFiscalYear(1999);
    assert.strictEqual(mala.ok, false);
    assert.ok(mala.error);
    assert.strictEqual(ctx.appState.fiscalYears.length, antes);
    const buena = await ctx.addFiscalYear(2030);
    assert.strictEqual(buena.ok, true);
    assert.strictEqual(ctx.appState.fiscalYears.length, antes + 1);
    assert.ok(ctx.appState.fiscalYears.some(y => y.year === 2030));
    assert.ok(ctx.appState.auditLogs.some(l => l.action === 'Agregó Año Fiscal 2030'));
    assert.strictEqual((await ctx.addFiscalYear(2030)).ok, false);
});

test('editFiscalYear cambia el año y rechaza el que ya tiene cuotas', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_jefe');
    await ctx.addFiscalYear(2031);
    const y = ctx.appState.fiscalYears.find(x => x.year === 2031);
    const r = await ctx.editFiscalYear(y.id, 2032);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(y.year, 2032);
    assert.ok(ctx.appState.auditLogs.some(l => l.action === 'Editó Año Fiscal a 2032'));
    const usado = ctx.appState.fiscalYears.find(x => x.year === 2026);
    const bad = await ctx.editFiscalYear(usado.id, 2040);
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(usado.year, 2026);
});

test('addSubstance y editSubstance escriben el catálogo', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_jefe');
    const antes = ctx.appState.substances.length;
    const mala = await ctx.addSubstance({ name: '', tariff: '', module: '1', refrigerant: '', gwp: null });
    assert.strictEqual(mala.ok, false);
    assert.strictEqual(ctx.appState.substances.length, antes);
    const r = await ctx.addSubstance({ name: 'R-999 Prueba', tariff: '2903.99.00.00', module: '1', refrigerant: '', gwp: 10 });
    assert.strictEqual(r.ok, true, r.error);
    const s = ctx.appState.substances[0];
    assert.strictEqual(s.name, 'R-999 Prueba');
    const e = await ctx.editSubstance(s.id, { name: 'R-999 Nueva', tariff: '2903.99.00.00', module: '1', refrigerant: '', gwp: 20, confirmed: false });
    assert.strictEqual(e.ok, true, e.error);
    assert.strictEqual(s.name, 'R-999 Nueva');
    assert.strictEqual(s.gwp, 20);
    assert.strictEqual(s.gwpConfirmed, true);
    assert.ok(ctx.appState.auditLogs.some(l => l.action.startsWith('Editó sustancia/equipo "R-999 Nueva"')));
});

test('editQuota cambia el límite de una cuota y valida', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_jefe');
    const q = ctx.appState.quotas[0];
    const mala = await ctx.editQuota(q.id, -5, null);
    assert.strictEqual(mala.ok, false);
    const r = await ctx.editQuota(q.id, 123, null);
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(q.limit, 123);
    assert.ok(ctx.appState.auditLogs.some(l => l.action === `Modificó cuota de ${q.company} (${q.substance}) a 123 Ton`));
});

// ---------- modo API: nada en el navegador ----------

test('en modo API no se guarda nada en el navegador', () => {
    const ctx = loadApp(undefined, { modo: 'api' });
    assert.strictEqual(ctx.esModoApi(), true);
    const antes = ctx.appState.auditLogs.length;
    ctx.savePersistedState();
    ctx.logAudit('x');
    assert.strictEqual(ctx.loadPersistedState(), null);
    assert.strictEqual(ctx.localStorage.length, 0);
    assert.strictEqual(ctx.sessionStorage.length, 0);
    assert.strictEqual(ctx.appState.auditLogs.length, antes);
});

test('en demo savePersistedState y logAudit sí escriben', () => {
    const ctx = loadApp();
    const antes = ctx.appState.auditLogs.length;
    ctx.logAudit('x');
    assert.strictEqual(ctx.appState.auditLogs.length, antes + 1);
    assert.strictEqual(ctx.savePersistedState(), true);
    assert.ok(ctx.localStorage.length > 0);
});

// ---------- arranque en un DOM real ----------

const fs = require('node:fs');
const path = require('node:path');
const { cargarConDom, ROOT } = require('./dom.js');

function scriptsDe(html) {
    return [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map(m => m[1]).filter(s => !s.startsWith('vendor/'));
}

test('arranque de index.html sin API: elige demo, hidrata y dibuja el acceso', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const { window, document } = cargarConDom(html, scriptsDe(html));
    try {
        const f = crearFetchFalso({ [CONFIG]: { estado: 404, cuerpo: '<html>404</html>' } });
        window.fetch = f;
        for (let i = 0; i < 50 && !window.datos; i++) await new Promise(r => setTimeout(r, 10));
        await new Promise(r => setTimeout(r, 50));
        assert.strictEqual(window.UTOH_MODO, 'demo');
        assert.strictEqual(window.datos, window.datosDemo);
        assert.ok(window.appState.users.length > 0);
        assert.strictEqual(document.getElementById('auth-screen').classList.contains('hidden'), false);
        assert.strictEqual(document.getElementById('demo-band').classList.contains('hidden'), false);
        assert.deepStrictEqual(f.llamadas.map(l => `${l.metodo} ${l.url}`), [CONFIG]);
    } finally {
        window.close();
    }
});

test('index.html: la banda de demostración empieza oculta (sin destello en el origen de la API)', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const m = /<div id="demo-band" class="([^"]*)"/.exec(html);
    assert.ok(m, 'no se encontró la banda');
    assert.ok(m[1].split(/\s+/).includes('hidden'));
});

async function esperar(cond) {
    for (let i = 0; i < 100 && !cond(); i++) await new Promise(r => setTimeout(r, 10));
}

test('arranque con la API caída: aviso de conexión con Reintentar, sin demo ni almacenamiento', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const { window, document } = cargarConDom(html, scriptsDe(html));
    try {
        let estado = 503;
        const f = crearFetchFalso({ [CONFIG]: () => (estado === 404 ? { estado: 404, cuerpo: '<html>404</html>' } : { estado, cuerpo: { error: 'x' } }) });
        window.fetch = f;
        await esperar(() => document.querySelector('[data-accion="reintentarConexion"]'));
        const auth = document.getElementById('auth-screen');
        assert.ok(auth.textContent.includes(window.clienteApi.MENSAJE_RED));
        const boton = document.querySelector('[data-accion="reintentarConexion"]');
        assert.ok(boton, 'falta el botón Reintentar');
        assert.strictEqual(boton.textContent.trim(), 'Reintentar');
        assert.strictEqual(window.datos, undefined);
        assert.notStrictEqual(window.UTOH_MODO, 'demo');
        assert.strictEqual(window.appState.users.length, 0);
        assert.strictEqual(window.localStorage.length, 0);
        assert.strictEqual(window.sessionStorage.length, 0);
        assert.strictEqual(document.getElementById('demo-band').classList.contains('hidden'), true);
        assert.ok(!auth.innerHTML.includes('Demo2026!'));

        // Reintentar con la API todavía caída: vuelve a preguntar y sigue el aviso.
        boton.click();
        const otroBoton = () => { const b = document.querySelector('[data-accion="reintentarConexion"]'); return b && b !== boton ? b : null; };
        await esperar(otroBoton);
        assert.strictEqual(f.llamadas.length, 2);
        assert.ok(document.querySelector('[data-accion="reintentarConexion"]'));

        // Reintentar cuando el servidor ya contesta como sitio estático: entra a la demostración.
        estado = 404;
        otroBoton().click();
        await esperar(() => window.UTOH_MODO === 'demo' && window.appState.users.length > 0);
        await new Promise(r => setTimeout(r, 50));
        assert.strictEqual(f.llamadas.length, 3);
        assert.strictEqual(window.datos, window.datosDemo);
        assert.strictEqual(document.querySelector('[data-accion="reintentarConexion"]'), null);
        assert.strictEqual(document.getElementById('demo-band').classList.contains('hidden'), false);
    } finally {
        window.close();
    }
});
