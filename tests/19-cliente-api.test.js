'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');
const { crearFetchFalso } = require('./fetch-falso');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');

const CONFIRMAR_TEXTO = 'Confirma la firma con tu código del segundo factor.';
const RESOLVER = 'POST /api/v1/importaciones/1/resolver';
const CONFIRMAR = 'POST /api/v1/auth/confirmar';

function cargar(rutas) {
    const fetch = crearFetchFalso(rutas);
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    ctx.__terminadas = 0;
    ctx.alTerminarSesion = () => { ctx.__terminadas++; };
    return { ctx, fetch };
}
const llamadas = f => f.llamadas.map(l => `${l.metodo} ${l.url}`);

test('mensajes del cliente: textos fijos', () => {
    const { ctx } = cargar({});
    assert.strictEqual(ctx.clienteApi.MENSAJE_RED, 'No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.');
    assert.strictEqual(ctx.clienteApi.MENSAJE_SESION_TERMINADA, 'Tu sesión terminó. Vuelve a entrar.');
    assert.strictEqual(ctx.clienteApi.MENSAJE_EN_CURSO, 'La solicitud ya se está resolviendo.');
    assert.strictEqual(ctx.clienteApi.MENSAJE_CONFIRMACION_CANCELADA, 'Se canceló la confirmación.');
});

test('pedir: éxito devuelve ok, estado y datos; usa prefijo, credenciales y consulta', async () => {
    let init;
    const base = crearFetchFalso({ 'GET /api/v1/empresas': { estado: 200, cuerpo: [{ id: 'a' }] } });
    const fetch = (u, i) => { init = { u, ...i }; return base(u, i); };
    fetch.llamadas = base.llamadas;
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    const r = await ctx.clienteApi.pedir('GET', '/empresas', undefined, { consulta: { limite: 5, estado: 'activa' } });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.estado, 200);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.datos)), [{ id: 'a' }]);
    assert.strictEqual(init.u, '/api/v1/empresas?limite=5&estado=activa');
    assert.strictEqual(init.credentials, 'same-origin');
    assert.strictEqual(init.headers, undefined);
    assert.strictEqual(init.body, undefined);
});

test('pedir: con cuerpo envía JSON y Content-Type', async () => {
    let init;
    const fetch = (u, i) => { init = i; return Promise.resolve(new Response('{"ok":1}', { status: 201, headers: { 'content-type': 'application/json' } })); };
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    const r = await ctx.clienteApi.pedir('POST', '/anios', { anio: 2031 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(init.method, 'POST');
    assert.strictEqual(init.headers['Content-Type'], 'application/json');
    assert.strictEqual(init.body, JSON.stringify({ anio: 2031 }));
});

test('pedir: error de red es MENSAJE_RED con estado 0', async () => {
    const { ctx } = cargar({ 'GET /api/v1/empresas': { red: true } });
    const r = await ctx.clienteApi.pedir('GET', '/empresas');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, estado: 0, error: ctx.clienteApi.MENSAJE_RED });
});

test('pedir: 401 llama alTerminarSesion una vez y devuelve MENSAJE_SESION_TERMINADA', async () => {
    const { ctx } = cargar({ 'GET /api/v1/empresas': { estado: 401, cuerpo: { error: 'No autenticado.' } } });
    const r = await ctx.clienteApi.pedir('GET', '/empresas');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.estado, 401);
    assert.strictEqual(r.error, 'Tu sesión terminó. Vuelve a entrar.');
    assert.strictEqual(ctx.__terminadas, 1);
});

test('pedir: 401 con sinSesion no llama alTerminarSesion y deja el error de la API', async () => {
    const { ctx } = cargar({ 'POST /api/v1/auth/entrar': { estado: 401, cuerpo: { error: 'Usuario o contraseña incorrectos.' } } });
    const r = await ctx.clienteApi.pedir('POST', '/auth/entrar', { usuario: 'x', contrasena: 'y' }, { sinSesion: true });
    assert.strictEqual(r.estado, 401);
    assert.strictEqual(r.error, 'Usuario o contraseña incorrectos.');
    assert.strictEqual(ctx.__terminadas, 0);
});

test('pedir: 403 de confirmación pide código, confirma y repite una sola vez', async () => {
    const { ctx, fetch } = cargar({
        [RESOLVER]: [{ estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } }, { estado: 200, cuerpo: { id: '1' } }],
        [CONFIRMAR]: { estado: 200, cuerpo: { ok: true } }
    });
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return '123456'; };
    const r = await ctx.clienteApi.pedir('POST', '/importaciones/1/resolver', { decision: 'aprobada', motivo: 'ok' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(dialogos, 1);
    assert.deepStrictEqual(llamadas(fetch), [RESOLVER, CONFIRMAR, RESOLVER]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fetch.llamadas[1].cuerpo)), { codigoTotp: '123456' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fetch.llamadas[2].cuerpo)), { decision: 'aprobada', motivo: 'ok' });
});

test('pedir: el 403 se reconoce por codigo "confirmar_firma" aunque cambie el texto', async () => {
    const { ctx, fetch } = cargar({
        [RESOLVER]: [{ estado: 403, cuerpo: { error: 'Otro texto de confirmación.', codigo: 'confirmar_firma' } }, { estado: 200, cuerpo: { id: '1' } }],
        [CONFIRMAR]: { estado: 200, cuerpo: { ok: true } }
    });
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return { confirmado: true }; };
    const r = await ctx.clienteApi.pedir('POST', '/importaciones/1/resolver', { decision: 'aprobada', motivo: 'ok' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(dialogos, 1);
    assert.deepStrictEqual(llamadas(fetch), [RESOLVER, RESOLVER]);
});

test('pedir: un 403 con otro codigo no pide confirmación', async () => {
    const { ctx, fetch } = cargar({ [RESOLVER]: { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.', codigo: 'otro' } } });
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return { confirmado: true }; };
    const r = await ctx.clienteApi.pedir('POST', '/importaciones/1/resolver', { decision: 'aprobada', motivo: 'ok' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.estado, 403);
    assert.strictEqual(dialogos, 0);
    assert.deepStrictEqual(llamadas(fetch), [RESOLVER]);
});

test('pedir: código cancelado devuelve MENSAJE_CONFIRMACION_CANCELADA con una sola llamada', async () => {
    const { ctx, fetch } = cargar({ [RESOLVER]: { estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } } });
    ctx.pedirCodigoConfirmacion = async () => null;
    const r = await ctx.clienteApi.pedir('POST', '/importaciones/1/resolver', { decision: 'aprobada', motivo: 'ok' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'Se canceló la confirmación.');
    assert.strictEqual(fetch.llamadas.length, 1);
});

test('pedir: confirmar falla (400) devuelve ese error sin reintento', async () => {
    const { ctx, fetch } = cargar({
        [RESOLVER]: { estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } },
        [CONFIRMAR]: { estado: 400, cuerpo: { error: 'Código incorrecto.' } }
    });
    ctx.pedirCodigoConfirmacion = async () => '000000';
    const r = await ctx.clienteApi.pedir('POST', '/importaciones/1/resolver', { decision: 'aprobada', motivo: 'ok' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'Código incorrecto.');
    assert.deepStrictEqual(llamadas(fetch), [RESOLVER, CONFIRMAR]);
});

test('pedir: si el reintento vuelve a dar 403 se devuelve sin un segundo diálogo', async () => {
    const { ctx, fetch } = cargar({
        [RESOLVER]: { estado: 403, cuerpo: { error: CONFIRMAR_TEXTO } },
        [CONFIRMAR]: { estado: 200, cuerpo: { ok: true } }
    });
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return '123456'; };
    const r = await ctx.clienteApi.pedir('POST', '/importaciones/1/resolver', { decision: 'aprobada', motivo: 'ok' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.estado, 403);
    assert.strictEqual(r.error, CONFIRMAR_TEXTO);
    assert.strictEqual(dialogos, 1);
    assert.deepStrictEqual(llamadas(fetch), [RESOLVER, CONFIRMAR, RESOLVER]);
});

test('pedir: un 403 de permiso no abre el diálogo', async () => {
    const { ctx } = cargar({ 'GET /api/v1/bitacora': { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.' } } });
    let dialogos = 0;
    ctx.pedirCodigoConfirmacion = async () => { dialogos++; return '1'; };
    const r = await ctx.clienteApi.pedir('GET', '/bitacora');
    assert.strictEqual(r.error, 'No tienes permiso para esta acción.');
    assert.strictEqual(dialogos, 0);
});

test('pedir: 5xx con idPeticion agrega la referencia', async () => {
    const { ctx } = cargar({ 'GET /api/v1/empresas': { estado: 500, cuerpo: { error: 'Ocurrió un error. Intenta de nuevo.', idPeticion: 'abc' } } });
    const r = await ctx.clienteApi.pedir('GET', '/empresas');
    assert.strictEqual(r.estado, 500);
    assert.strictEqual(r.error, 'Ocurrió un error. Intenta de nuevo. (referencia abc)');
});

test('pedir: 409 devuelve el error de la API tal cual', async () => {
    const { ctx } = cargar({ 'POST /api/v1/cuotas': { estado: 409, cuerpo: { error: 'Hay otra operación en curso. Intenta de nuevo.' } } });
    const r = await ctx.clienteApi.pedir('POST', '/cuotas', {});
    assert.strictEqual(r.estado, 409);
    assert.strictEqual(r.error, 'Hay otra operación en curso. Intenta de nuevo.');
});

test('pedir: respuesta que no es JSON da el mensaje genérico', async () => {
    const { ctx } = cargar({ 'GET /api/v1/empresas': { estado: 502, cuerpo: '<html>Bad gateway</html>' } });
    const r = await ctx.clienteApi.pedir('GET', '/empresas');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.estado, 502);
    assert.strictEqual(r.error, 'Ocurrió un error. Intenta de nuevo.');
});

test('pedirTodo: 450 filas con límite 200 hace 3 peticiones con desplazamiento 0, 200 y 400', async () => {
    const consultas = [];
    const fetch = async (u) => {
        const q = new URL(u, 'http://x').searchParams;
        const d = Number(q.get('desplazamiento'));
        consultas.push(`${d}/${q.get('limite')}/${q.get('anio')}`);
        const n = Math.max(0, Math.min(200, 450 - d));
        return new Response(JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: d + i }))), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const ctx = loadApp(undefined, { modo: 'api', fetch });
    const r = await ctx.clienteApi.pedirTodo('/cuotas', 200, { anio: 2031 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.datos.length, 450);
    assert.deepStrictEqual(consultas, ['0/200/2031', '200/200/2031', '400/200/2031']);
});

test('pedirTodo: si una página falla devuelve ese error', async () => {
    const { ctx } = cargar({
        'GET /api/v1/cuotas': [
            { estado: 200, cuerpo: Array.from({ length: 200 }, (_, i) => ({ id: i })) },
            { estado: 500, cuerpo: { error: 'Ocurrió un error. Intenta de nuevo.', idPeticion: 'zz' } }
        ]
    });
    const r = await ctx.clienteApi.pedirTodo('/cuotas', 200);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'Ocurrió un error. Intenta de nuevo. (referencia zz)');
});

test('pedirArchivo: devuelve blob y nombre de content-disposition', async () => {
    const { ctx } = cargar({
        'GET /api/v1/exportar/respaldo': { estado: 200, cuerpo: 'datos', encabezados: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="respaldo-2026.xlsx"' } }
    });
    const r = await ctx.clienteApi.pedirArchivo('/exportar/respaldo');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.nombre, 'respaldo-2026.xlsx');
    assert.strictEqual(await r.blob.text(), 'datos');
});

test('pedirArchivo: error de la API y error de red', async () => {
    const a = cargar({ 'GET /api/v1/exportar/respaldo': { estado: 403, cuerpo: { error: 'No tienes permiso para esta acción.' } } });
    const r = await a.ctx.clienteApi.pedirArchivo('/exportar/respaldo');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'No tienes permiso para esta acción.' });
    const b = cargar({ 'GET /api/v1/exportar/respaldo': { red: true } });
    const r2 = await b.ctx.clienteApi.pedirArchivo('/exportar/respaldo');
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.error, b.ctx.clienteApi.MENSAJE_RED);
});

test('unaVez: la segunda llamada simultánea con la misma clave responde MENSAJE_EN_CURSO; al terminar corre de nuevo', async () => {
    const { ctx } = cargar({});
    let corridas = 0;
    let liberar;
    const espera = new Promise(r => { liberar = r; });
    const fn = async () => { corridas++; await espera; return { ok: true }; };
    const p1 = ctx.clienteApi.unaVez('k', fn);
    const r2 = await ctx.clienteApi.unaVez('k', fn);
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.error, 'La solicitud ya se está resolviendo.');
    assert.strictEqual(corridas, 1);
    const otra = ctx.clienteApi.unaVez('otra', async () => ({ ok: true }));
    assert.strictEqual((await otra).ok, true);
    liberar();
    assert.strictEqual((await p1).ok, true);
    const r3 = await ctx.clienteApi.unaVez('k', fn);
    assert.strictEqual(r3.ok, true);
    assert.strictEqual(corridas, 2);
});

test('unaVez: libera la clave aunque fn lance', async () => {
    const { ctx } = cargar({});
    await assert.rejects(ctx.clienteApi.unaVez('k', async () => { throw new Error('x'); }));
    const r = await ctx.clienteApi.unaVez('k', async () => ({ ok: true }));
    assert.strictEqual(r.ok, true);
});

// ---------- modo API: sin almacenamiento del navegador ----------

test('modo API: ninguna operación escribe en localStorage ni sessionStorage', async () => {
    const vacio = { estado: 200, cuerpo: [] };
    const { ctx } = cargar({
        'GET /api/v1/empresas': vacio, 'GET /api/v1/sustancias': vacio, 'GET /api/v1/anios': vacio, 'GET /api/v1/cuotas': vacio,
        'GET /api/v1/asignaciones': vacio, 'GET /api/v1/importaciones': vacio, 'GET /api/v1/registro/solicitudes': vacio,
        'GET /api/v1/bitacora': { estado: 200, cuerpo: { movimientos: [], siguiente: null } },
        'POST /api/v1/auth/confirmar': { estado: 200, cuerpo: { ok: true } }
    });
    ctx.appState.usuarioSesion = { id: 'u', username: 'jefe', role: 'jefe', companyId: null, active: true };
    assert.strictEqual((await ctx.datosApi.cargarTodo()).ok, true);
    ctx.setSession('u');
    assert.strictEqual(ctx.currentUser().username, 'jefe');
    ctx.logAudit('algo');
    await ctx.datosApi.iniciar();
    await ctx.clienteApi.pedir('GET', '/empresas');
    ctx.alTerminarSesion();
    assert.strictEqual(ctx.localStorage.length, 0);
    assert.strictEqual(ctx.sessionStorage.length, 0);
});

test('modo demo: setSession sigue usando sessionStorage', () => {
    const ctx = loadApp();
    ctx.setSession('u1');
    assert.strictEqual(ctx.sessionStorage.getItem(ctx.SESSION_KEY), 'u1');
});

test('renderAll en modo API no vence solicitudes (lo hace el servidor); en demo sí', () => {
    const ARCHIVOS = [...DEFAULT_FILES, 'js/core/app.js'];
    const api = loadApp(ARCHIVOS, { modo: 'api', fetch: crearFetchFalso({}) });
    let llamadas = 0;
    api.expireRegistrationRequests = () => { llamadas++; return 0; };
    api.renderAll();
    assert.strictEqual(llamadas, 0);
    const demo = loadApp(ARCHIVOS);
    let llamadasDemo = 0;
    demo.expireRegistrationRequests = () => { llamadasDemo++; return 0; };
    demo.renderAll();
    assert.strictEqual(llamadasDemo, 1);
});

test('arranque: si no hay capa de datos para el modo, se ve un aviso y no una página en blanco', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script[^>]* src="([^"?]+)/g)].map(m => m[1]).filter(s => !s.startsWith('vendor/'));
    const { window, document } = cargarConDom(html, scripts);
    const silencio = window.console.error;
    window.console.error = () => {};
    window.fetch = crearFetchFalso({ 'GET /api/v1/config/cliente': { estado: 200, cuerpo: { modo: 'api' } } });
    window.datosApi = undefined;
    window.dispatchEvent(new window.Event('DOMContentLoaded'));
    for (let i = 0; i < 40 && !/No se pudo iniciar/.test(document.getElementById('auth-screen').textContent); i++) await new Promise(r => setTimeout(r, 25));
    window.console.error = silencio;
    const auth = document.getElementById('auth-screen');
    assert.ok(!auth.classList.contains('hidden'));
    assert.match(auth.textContent, /No se pudo iniciar el sistema/);
    window.close();
});
