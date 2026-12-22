'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { loadApp, DEFAULT_FILES, ROOT } = require('./harness');
const { cargarConDom } = require('./dom');
const { crearFetchFalso } = require('./fetch-falso');

const NUCLEO = ['js/core/helpers.js', 'js/core/canonico.js', 'js/core/verificacion.js'];
const A = '/api/v1';
const CODIGO_URL = 'FD-A1F3-9C0E-77B2-04DD';

// El mismo objeto y el mismo literal que el vector compartido de backend/test/firma-contrato.test.ts.
const VECTOR_OBJETO = {
    v: 2,
    folio: 'SOL-IMP-2026-M1-000003',
    objeto: '00000000-0000-4000-8000-000000000001',
    tipo_objeto: 'importacion',
    decision: 'aprobada',
    motivo: 'Cumple «requisitos»',
    usuario: 'jefe',
    empresa_id: '00000000-0000-4000-8000-000000000002',
    apartado: '1',
    fecha: '2026-12-08T15:00:00.000Z',
    hash_anterior: '0'.repeat(64),
    id_llave: '0123456789abcdef'
};
const VECTOR_LITERAL = '{"apartado":"1","decision":"aprobada","empresa_id":"00000000-0000-4000-8000-000000000002","fecha":"2026-12-08T15:00:00.000Z","folio":"SOL-IMP-2026-M1-000003","hash_anterior":"'
    + '0'.repeat(64) + '","id_llave":"0123456789abcdef","motivo":"Cumple «requisitos»","objeto":"00000000-0000-4000-8000-000000000001","tipo_objeto":"importacion","usuario":"jefe","v":2}';

function cargarNucleo() {
    return loadApp([...DEFAULT_FILES, 'js/core/canonico.js', 'js/core/verificacion.js']);
}

function llaveNueva() {
    const { privateKey, publicKey } = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pem = publicKey.export({ type: 'spki', format: 'pem' });
    const idLlave = nodeCrypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
    return { privateKey, pem, idLlave };
}

function codigoDe(texto) {
    const hex = nodeCrypto.createHash('sha256').update(Buffer.from(texto)).digest('hex').slice(0, 16).toUpperCase();
    return `FD-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function ordenado(v) {
    if (Array.isArray(v)) return v.map(ordenado);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, ordenado(v[k])]));
    return v;
}

// Respuesta armada como la de GET /verificar/:codigo, firmada con la llave dada.
function respuestaFirmada(llave, extra = {}, contrato = 2) {
    const firmado = contrato === 2
        ? { ...VECTOR_OBJETO, id_llave: llave.idLlave }
        : { folio: 'SOL-IMP-2026-M1-000003', objeto: VECTOR_OBJETO.objeto, decision: 'aprobada', motivo: 'Cumple', usuario: 'jefe', fecha: VECTOR_OBJETO.fecha, hash_anterior: '0'.repeat(64) };
    const texto = JSON.stringify(ordenado(firmado));
    const firma = nodeCrypto.sign('sha256', Buffer.from(texto), { key: llave.privateKey, dsaEncoding: 'der' });
    return {
        codigoCorto: codigoDe(texto),
        contrato,
        importada: false,
        firmado,
        firma: firma.toString('base64'),
        idLlave: contrato === 2 ? llave.idLlave : null,
        fechaOriginal: null,
        comprobante: {
            folio: 'UTOH-2026-M1-000001', folioSolicitud: firmado.folio, empresa: 'Empresa de prueba', apartado: '1', sustancia: 'HCFC-22', fraccion: '2903.71',
            cantidad: 2.5, tco2: 4.5, fechaOrden: '2026-12-01', anioFiscal: 2026, descripcion: null, decision: 'aprobada', estadoActual: 'aprobada'
        },
        ...extra
    };
}

test('canonico da el literal del vector compartido con el backend', () => {
    const c = cargarNucleo();
    assert.strictEqual(c.canonico(VECTOR_OBJETO), VECTOR_LITERAL);
});

test('canonico rechaza lo que JSON.stringify cambiaría en silencio', () => {
    const c = cargarNucleo();
    assert.throws(() => c.canonico(undefined), { name: 'TypeError' });
    assert.throws(() => c.canonico({ a: undefined }), { name: 'TypeError' });
    assert.throws(() => c.canonico(NaN), { name: 'TypeError' });
    assert.throws(() => c.canonico(Infinity), { name: 'TypeError' });
    assert.throws(() => c.canonico(new Date()), { name: 'TypeError' });
    assert.throws(() => c.canonico(new Map()), { name: 'TypeError' });
    assert.throws(() => c.canonico(() => 1), { name: 'TypeError' });
    assert.throws(() => c.canonico(10n), { name: 'TypeError' });
    assert.throws(() => c.canonico({ [Symbol('x')]: 1 }), { name: 'TypeError' });
    const circular = { a: 1 };
    circular.yo = circular;
    assert.throws(() => c.canonico(circular), { name: 'TypeError' });
    // Una misma referencia repetida sin ciclo sí es válida.
    const comun = { x: 1 };
    assert.strictEqual(c.canonico({ a: comun, b: [comun] }), '{"a":{"x":1},"b":[{"x":1}]}');
});

test('derAP1363 coincide con ieee-p1363 de Node, incluidos r y s con cero de signo y cortos', () => {
    const c = cargarNucleo();
    const llave = llaveNueva();
    let conCero = 0;
    for (let i = 0; i < 1500; i++) {
        const datos = Buffer.from(`mensaje ${i} ${nodeCrypto.randomUUID()}`);
        const der = nodeCrypto.sign('sha256', datos, { key: llave.privateKey, dsaEncoding: 'der' });
        const p1363 = nodeCrypto.sign('sha256', datos, { key: llave.privateKey, dsaEncoding: 'ieee-p1363' });
        // La firma es aleatoria: se comprueba que el P1363 convertido verifica con Node (ieee-p1363).
        const convertida = Buffer.from(c.derAP1363(new Uint8Array(der)));
        assert.strictEqual(convertida.length, 64);
        assert.ok(nodeCrypto.verify('sha256', datos, { key: nodeCrypto.createPublicKey(llave.pem), dsaEncoding: 'ieee-p1363' }, convertida));
        assert.strictEqual(p1363.length, 64);
        if (der[3] === 0x21 && der[4] === 0x00) conCero++;
    }
    assert.ok(conCero > 0, 'la muestra debe incluir r con cero de signo');
    // Los r y s cortos (probabilidad baja por firma) se cubren sin azar con el DER armado a mano de la prueba siguiente.
});

test('derAP1363 con DER armado a mano: relleno, cero de signo y rechazo de lo mal formado', () => {
    const c = cargarNucleo();
    const entero = (bytes) => [0x02, bytes.length, ...bytes];
    const der = (r, s) => {
        const cuerpo = [...entero(r), ...entero(s)];
        return new Uint8Array([0x30, cuerpo.length, ...cuerpo]);
    };
    const r32 = Array.from({ length: 32 }, (_, i) => 0x80 + i);
    // r de 32 bytes con el bit alto: DER agrega 0x00. s corto de 3 bytes.
    const salida = c.derAP1363(der([0, ...r32], [1, 2, 3]));
    assert.deepStrictEqual(Array.from(salida.slice(0, 32)), r32);
    assert.deepStrictEqual(Array.from(salida.slice(32)), [...new Array(29).fill(0), 1, 2, 3]);
    // r corto y s con cero de signo
    const salida2 = c.derAP1363(der([0x7f], [0, ...r32]));
    assert.deepStrictEqual(Array.from(salida2.slice(0, 32)), [...new Array(31).fill(0), 0x7f]);
    assert.deepStrictEqual(Array.from(salida2.slice(32)), r32);
    // Mal formados
    assert.throws(() => c.derAP1363(new Uint8Array([])));
    assert.throws(() => c.derAP1363(new Uint8Array([0x31, 6, 2, 1, 1, 2, 1, 1])), /SEQUENCE/);
    assert.throws(() => c.derAP1363(der([0x80], [1])), /negativo/);
    assert.throws(() => c.derAP1363(der([0, 1], [1])), /no mínimo/);
    assert.throws(() => c.derAP1363(der([0], [1])), /cero/);
    assert.throws(() => c.derAP1363(der([1, ...r32], [1])), /rango/);
    const bueno = der([1], [2]);
    assert.throws(() => c.derAP1363(bueno.slice(0, bueno.length - 1)));
    assert.throws(() => c.derAP1363(new Uint8Array([...bueno, 0])), /Longitud/);
    assert.throws(() => c.derAP1363(new Uint8Array([0x30, 6, 2, 1, 1, 3, 1, 1])), /INTEGER/);
});

test('idDeLlave da lo mismo que el id del backend', async () => {
    const c = cargarNucleo();
    const llave = llaveNueva();
    assert.strictEqual(await c.idDeLlave(llave.pem), llave.idLlave);
});

test('verificarComprobante: válida, alterada, llave distinta, importada y contrato 1', async () => {
    const c = cargarNucleo();
    const llave = llaveNueva();
    const l = { pem: llave.pem, idLlave: llave.idLlave };

    assert.strictEqual(await c.verificarComprobante(respuestaFirmada(llave), l), 'valida');

    const alterada = respuestaFirmada(llave);
    alterada.firmado.motivo = 'Otro motivo';
    assert.strictEqual(await c.verificarComprobante(alterada, l), 'no_valida');

    assert.strictEqual(await c.verificarComprobante(respuestaFirmada(llave), { pem: llave.pem, idLlave: '0123456789abcdef' }), 'no_valida');

    const otra = llaveNueva();
    assert.strictEqual(await c.verificarComprobante(respuestaFirmada(llave), { pem: otra.pem, idLlave: otra.idLlave }), 'no_valida');

    assert.strictEqual(await c.verificarComprobante({ ...respuestaFirmada(llave), importada: true, firmado: null, firma: null, idLlave: null }, l), 'historico');

    assert.strictEqual(await c.verificarComprobante(respuestaFirmada(llave, {}, 1), l), 'valida');
});

test('verificarComprobante: el comprobante vivo no puede contradecir lo firmado y el código debe coincidir', async () => {
    const c = cargarNucleo();
    const llave = llaveNueva();
    const l = { pem: llave.pem, idLlave: llave.idLlave };

    const otroFolio = respuestaFirmada(llave);
    otroFolio.comprobante.folioSolicitud = 'SOL-IMP-2026-M1-999999';
    assert.strictEqual(await c.verificarComprobante(otroFolio, l), 'no_valida');

    const otraDecision = respuestaFirmada(llave);
    otraDecision.comprobante.decision = 'rechazada';
    assert.strictEqual(await c.verificarComprobante(otraDecision, l), 'no_valida');

    const otroCodigo = respuestaFirmada(llave);
    otroCodigo.codigoCorto = CODIGO_URL;
    assert.strictEqual(await c.verificarComprobante(otroCodigo, l), 'no_valida');

    // Las cantidades vivas cambian sin invalidar la firma.
    const cantidades = respuestaFirmada(llave);
    cantidades.comprobante.cantidad = 99;
    cantidades.comprobante.estadoActual = 'anulada';
    assert.strictEqual(await c.verificarComprobante(cantidades, l), 'valida');

    // Sin firma en una fila no importada no hay nada que dar por válido.
    assert.strictEqual(await c.verificarComprobante({ ...respuestaFirmada(llave), firma: null }, l), 'no_valida');
});

test('requiereOtraLlave detecta la rotación sin confundirla con una alteración', () => {
    const c = cargarNucleo();
    const llave = llaveNueva();
    const resp = respuestaFirmada(llave);
    assert.strictEqual(c.requiereOtraLlave(resp, { pem: llave.pem, idLlave: llave.idLlave }), false);
    assert.strictEqual(c.requiereOtraLlave(resp, { pem: llave.pem, idLlave: 'ffffffffffffffff' }), true);
    assert.strictEqual(c.requiereOtraLlave({ ...resp, idLlave: 'aaaaaaaaaaaaaaaa' }, { pem: llave.pem, idLlave: 'ffffffffffffffff' }), false);
    assert.strictEqual(c.requiereOtraLlave({ ...resp, importada: true }, { pem: llave.pem, idLlave: 'ffffffffffffffff' }), false);
});

test('buildVerifyUrl: en modo API lleva ?c= con el código corto; en demo conserva ?d=', () => {
    const imp = {
        trackingNumber: 'UTOH-2026-M1-000001', company: 'Empresa', module: '1', type: 'HCFC-22', qty: 1, orderDate: '2026-12-01', fiscalYear: 2026,
        resolution: { short: CODIGO_URL }
    };
    const demo = loadApp();
    demo.window.location = { href: 'http://localhost:3000/index.html' };
    assert.match(demo.buildVerifyUrl(imp), /verificar\.html\?d=/);
    const api = loadApp(DEFAULT_FILES, { modo: 'api' });
    api.window.location = { href: 'http://localhost:3000/index.html' };
    assert.ok(api.buildVerifyUrl(imp).endsWith('verificar.html?c=' + CODIGO_URL), api.buildVerifyUrl(imp));
});

// --- Página verificar.html ---
const HTML = fs.readFileSync(path.join(ROOT, 'verificar.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
const SCRIPTS = ['js/core/acciones.js', 'js/core/storage.js', 'js/core/helpers.js', 'js/core/tco2.js', 'js/core/receipt-link.js', 'js/core/canonico.js', 'js/core/verificacion.js', 'js/datos/modo.js', 'js/verificar.js'];

async function abrir(query, rutas) {
    const fetch = crearFetchFalso(rutas);
    const prefijo = SCRIPTS.slice(0, -1);
    const { window, document } = cargarConDom(HTML, prefijo, { url: 'http://localhost/verificar.html' + query });
    window.fetch = fetch;
    window.eval(fs.readFileSync(path.join(ROOT, 'js/verificar.js'), 'utf8'));
    if (window.verificacionLista) await window.verificacionLista;
    return { window, document, fetch };
}

const titulo = (document) => document.querySelector('#status .font-bold').textContent;

function rutasPagina(llave, respuesta) {
    return {
        [`GET ${A}/verificar/${CODIGO_URL}`]: { estado: 200, cuerpo: respuesta },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    };
}

test('verificar.js: Firma válida muestra lo firmado y separa los datos actuales', async () => {
    const llave = llaveNueva();
    const real = respuestaFirmada(llave);
    const rutas = {
        [`GET ${A}/verificar/${real.codigoCorto}`]: { estado: 200, cuerpo: real },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    };
    const { document, fetch } = await abrir('?c=' + real.codigoCorto, rutas);
    assert.strictEqual(titulo(document), 'Firma válida');
    assert.strictEqual(fetch.llamadas.length, 2);
    const firmado = document.getElementById('fields-firmado').textContent;
    assert.match(firmado, /SOL-IMP-2026-M1-000003/);
    assert.match(firmado, /Cumple «requisitos»/);
    assert.match(firmado, /jefe/);
    assert.match(firmado, /2026-12-08T15:00:00\.000Z/);
    const vivo = document.getElementById('fields').textContent;
    assert.match(vivo, /HCFC-22/);
    assert.match(vivo, /Empresa de prueba/);
    assert.doesNotMatch(firmado, /HCFC-22/);
    assert.match(document.getElementById('titulo-actual').textContent, /no los cubre la firma/i);
    assert.ok(document.getElementById('status-warning').classList.contains('hidden'));
});

test('verificar.js: Firma no válida con un motivo alterado', async () => {
    const llave = llaveNueva();
    const real = respuestaFirmada(llave);
    real.firmado.motivo = 'Alterado';
    const rutas = {
        [`GET ${A}/verificar/${real.codigoCorto}`]: { estado: 200, cuerpo: real },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    };
    const { document } = await abrir('?c=' + real.codigoCorto, rutas);
    assert.strictEqual(titulo(document), 'Firma no válida');
});

test('verificar.js: el código de la URL debe ser el de lo firmado', async () => {
    const llave = llaveNueva();
    const real = respuestaFirmada(llave);
    // La API contesta, con el código pedido, el comprobante de otra resolución.
    const rutas = {
        [`GET ${A}/verificar/${CODIGO_URL}`]: { estado: 200, cuerpo: real },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    };
    const { document } = await abrir('?c=' + CODIGO_URL, rutas);
    assert.strictEqual(titulo(document), 'Firma no válida');
});

test('verificar.js: Comprobante histórico no es ni válida ni falsificada', async () => {
    const llave = llaveNueva();
    const hist = {
        codigoCorto: CODIGO_URL, contrato: 1, importada: true, firmado: null, firma: null, idLlave: null,
        fechaOriginal: '2020-03-04T00:00:00.000Z',
        comprobante: { folio: 'UTOH-2020-M1-000001', folioSolicitud: 'SOL-IMP-2020-M1-000001', empresa: 'Empresa de prueba', apartado: '1', sustancia: 'HCFC-22', fraccion: '2903.71', cantidad: 1, tco2: 1.8, fechaOrden: '2020-03-04', anioFiscal: 2020, descripcion: null, decision: 'aprobada', estadoActual: 'aprobada' }
    };
    const { document } = await abrir('?c=' + CODIGO_URL, rutasPagina(llave, hist));
    assert.strictEqual(titulo(document), 'Comprobante histórico');
    assert.match(document.getElementById('status').textContent, /Comprobante histórico importado, sin firma verificable\./);
});

test('verificar.js: llave rotada muestra un estado propio, no "no válida"', async () => {
    const llave = llaveNueva();
    const real = respuestaFirmada(llave);
    const rutas = {
        [`GET ${A}/verificar/${real.codigoCorto}`]: { estado: 200, cuerpo: real },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: 'ffffffffffffffff' } }
    };
    const { document } = await abrir('?c=' + real.codigoCorto, rutas);
    assert.strictEqual(titulo(document), 'No se puede verificar con la llave actual');
    assert.match(document.getElementById('status').textContent, /en el navegador con la llave actual/);
});

test('verificar.js: 404 y error de red', async () => {
    const llave = llaveNueva();
    const r404 = await abrir('?c=' + CODIGO_URL, {
        [`GET ${A}/verificar/${CODIGO_URL}`]: { estado: 404, cuerpo: { error: 'No se encontró el comprobante.' } },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    });
    assert.strictEqual(titulo(r404.document), 'No se encontró el comprobante.');
    const red = await abrir('?c=' + CODIGO_URL, { [`GET ${A}/verificar/${CODIGO_URL}`]: { red: true } });
    assert.strictEqual(titulo(red.document), 'No se pudo consultar el comprobante.');
    const limite = await abrir('?c=' + CODIGO_URL, { [`GET ${A}/verificar/${CODIGO_URL}`]: { estado: 429, cuerpo: { error: 'Demasiadas consultas. Intenta de nuevo en un minuto.' } } });
    assert.strictEqual(titulo(limite.document), 'No se pudo consultar el comprobante.');
    assert.match(limite.document.getElementById('status').textContent, /Demasiadas consultas/);
});

test('verificar.js: un código con forma inválida no consulta la API', async () => {
    const { document, fetch } = await abrir('?c=../../admin', {});
    assert.strictEqual(fetch.llamadas.length, 0);
    assert.strictEqual(titulo(document), 'QR no válido');
});

test('verificar.js: el estado actual distinto al firmado avisa y todo se inserta como texto', async () => {
    const llave = llaveNueva();
    const real = respuestaFirmada(llave);
    real.comprobante.estadoActual = 'anulada';
    real.comprobante.empresa = '<img src=x onerror=alert(1)>';
    const rutas = {
        [`GET ${A}/verificar/${real.codigoCorto}`]: { estado: 200, cuerpo: real },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    };
    const { document } = await abrir('?c=' + real.codigoCorto, rutas);
    assert.strictEqual(titulo(document), 'Firma válida');
    const aviso = document.getElementById('status-warning');
    assert.ok(!aviso.classList.contains('hidden'));
    assert.match(aviso.textContent, /El estado cambió después de emitirse/);
    assert.strictEqual(document.querySelectorAll('img').length, 0);
    assert.match(document.getElementById('fields').textContent, /<img src=x onerror=alert\(1\)>/);
});

test('verificar.js: un motivo con HTML aparece como texto', async () => {
    const llave = llaveNueva();
    const motivo = '<img src=x onerror=alert(1)>';
    const firmado = { ...VECTOR_OBJETO, id_llave: llave.idLlave, motivo };
    const texto = JSON.stringify(ordenado(firmado));
    const real = respuestaFirmada(llave);
    real.firmado = firmado;
    real.codigoCorto = codigoDe(texto);
    real.firma = nodeCrypto.sign('sha256', Buffer.from(texto), { key: llave.privateKey, dsaEncoding: 'der' }).toString('base64');
    const rutas = {
        [`GET ${A}/verificar/${real.codigoCorto}`]: { estado: 200, cuerpo: real },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: { pem: llave.pem, idLlave: llave.idLlave } }
    };
    const { document } = await abrir('?c=' + real.codigoCorto, rutas);
    assert.strictEqual(titulo(document), 'Firma válida');
    assert.strictEqual(document.querySelectorAll('img').length, 0);
    assert.ok(document.getElementById('fields-firmado').textContent.includes(motivo));
});

const CONFIG_CLIENTE = `GET ${A}/config/cliente`;
function paramDemo(extra = {}) {
    const c = loadApp();
    const imp = { trackingNumber: 'UTOH-2026-M1-000001', company: 'Empresa', module: '1', type: 'HCFC-22', qty: 1, tariff: '2903.71', orderDate: '2026-12-01', fiscalYear: 2026, ...extra };
    return c.encodeReceiptPayload(imp);
}

test('verificar.js: con ?d= en la demostración (404 de un sitio estático) conserva la verificación de la demo', async () => {
    const { document, fetch } = await abrir('?d=' + paramDemo(), { [CONFIG_CLIENTE]: { estado: 404, cuerpo: '<html>404</html>' } });
    assert.deepStrictEqual(fetch.llamadas.map(l => `${l.metodo} ${l.url}`), [CONFIG_CLIENTE]);
    assert.strictEqual(document.getElementById('folio').textContent, 'UTOH-2026-M1-000001');
    assert.strictEqual(titulo(document), 'Datos del comprobante');
    assert.strictEqual(document.getElementById('details').classList.contains('hidden'), false);
});

test('verificar.js: con ?d= en el sistema conectado o sin conexión es QR no válido y no muestra los datos', async () => {
    const falso = paramDemo({ status: 'aprobada', resolution: { short: 'FD-AAAA-BBBB-CCCC-DDDD' } });
    const casos = [
        { [CONFIG_CLIENTE]: { estado: 200, cuerpo: { modo: 'api' } } },
        { [CONFIG_CLIENTE]: { red: true } },
        { [CONFIG_CLIENTE]: { estado: 404, cuerpo: { error: 'No encontrado.' } } }
    ];
    for (const rutas of casos) {
        const { document, fetch } = await abrir('?d=' + falso, rutas);
        assert.strictEqual(titulo(document), 'QR no válido', JSON.stringify(rutas));
        assert.strictEqual(document.getElementById('details').classList.contains('hidden'), true);
        assert.strictEqual(document.getElementById('folio').textContent, '');
        assert.ok(!document.body.textContent.includes('FD-AAAA-BBBB-CCCC-DDDD'));
        assert.ok(!document.getElementById('fields').textContent.includes('Firma digital'));
        assert.ok(fetch.llamadas.every(l => l.url === `${A}/config/cliente`));
    }
});

test('verificar.js: un ?d= mal formado es QR no válido sin consultar nada', async () => {
    const { document, fetch } = await abrir('?d=no-es-un-qr', {});
    assert.strictEqual(titulo(document), 'QR no válido');
    assert.strictEqual(fetch.llamadas.length, 0);
});

test('verificar.js: llave rotada con lo firmado alterado es Firma no válida; con lo firmado intacto, el estado de rotación', async () => {
    const llave = llaveNueva();
    const rotada = { pem: llave.pem, idLlave: 'ffffffffffffffff' };
    const intacta = respuestaFirmada(llave);
    const rutasDe = (resp) => ({
        [`GET ${A}/verificar/${intacta.codigoCorto}`]: { estado: 200, cuerpo: resp },
        [`GET ${A}/llave-publica`]: { estado: 200, cuerpo: rotada }
    });
    const alterada = respuestaFirmada(llave);
    alterada.firmado.motivo = 'Alterado';
    const a = await abrir('?c=' + intacta.codigoCorto, rutasDe(alterada));
    assert.strictEqual(titulo(a.document), 'Firma no válida');
    assert.ok(a.document.getElementById('firmado').classList.contains('hidden'));

    const b = await abrir('?c=' + intacta.codigoCorto, rutasDe(intacta));
    assert.strictEqual(titulo(b.document), 'No se puede verificar con la llave actual');
    assert.ok(b.document.getElementById('firmado').classList.contains('hidden'));
});

test('buildVerifyUrl: en modo API sin código corto no hay liga', () => {
    const api = loadApp(DEFAULT_FILES, { modo: 'api' });
    api.window.location = { href: 'http://localhost:3000/index.html' };
    assert.strictEqual(api.buildVerifyUrl({ trackingNumber: 'UTOH-2026-M1-000001', module: '1', qty: 1, type: 'HCFC-22' }), null);
});

test('mostrarQrComprobante: sin liga oculta la caja, borra la liga y el dibujo anteriores', () => {
    const html = '<div id="rec_qr_box" class="hidden"><canvas id="receipt-qr-canvas" width="180" height="180"></canvas><a id="rec_qr_link" href="#"></a></div>';
    const { window, document } = cargarConDom(html, ['js/core/acciones.js', 'js/modals/receipt.js']);
    const dibujos = [];
    window.dibujarQr = (canvas, texto) => { dibujos.push(texto); return true; };
    const limpiezas = [];
    document.getElementById('receipt-qr-canvas').getContext = () => ({ clearRect: (...a) => limpiezas.push(a) });
    const caja = document.getElementById('rec_qr_box');
    const enlace = document.getElementById('rec_qr_link');

    window.mostrarQrComprobante('http://localhost/verificar.html?c=' + CODIGO_URL);
    assert.ok(!caja.classList.contains('hidden'));
    assert.strictEqual(enlace.getAttribute('href'), 'http://localhost/verificar.html?c=' + CODIGO_URL);
    assert.strictEqual(dibujos.length, 1);

    window.mostrarQrComprobante(null);
    assert.ok(caja.classList.contains('hidden'));
    assert.strictEqual(enlace.hasAttribute('href'), false);
    assert.strictEqual(dibujos.length, 1);
    assert.strictEqual(limpiezas.length, 1);
});
