'use strict';
// Reglas del formulario oficial de importación (sin DOM) y su paso por la capa de datos de la demostración.
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');
const { formularioDe, archivo, pdf } = require('./formulario-valido');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const plano = v => JSON.parse(JSON.stringify(v));
const F = loadApp().formularioImportacion;
const con = (ruta, valor, modulo = '1') => {
    const f = formularioDe(modulo);
    const partes = ruta.split('.');
    const ultimo = partes.pop();
    partes.reduce((o, k) => o[k], f)[ultimo] = valor;
    return f;
};
const error = (f, modulo = '1', tm = 1) => F.preparar(f, modulo, tm).error || null;

test('formulario válido en los tres apartados', () => {
    for (const m of ['1', '2', '3']) assert.deepStrictEqual(plano(F.preparar(formularioDe(m), m, 1)), { form: formularioDe(m) });
});

test('cada campo vacío dice "Falta" con su etiqueta', () => {
    const casos = {
        'personaAutorizada': 'Nombre de la persona autorizada', 'dniAutorizada': 'DNI de la persona autorizada',
        'sustancia.tipo': 'Tipo de sustancia', 'sustancia.codigoAshrae': 'Código ASHRAE', 'sustancia.nombreQuimico': 'Nombre químico',
        'sustancia.nombreComercial': 'Nombre comercial', 'sustancia.tipoUso': 'Tipo de uso', 'sustancia.fabricante': 'Fabricante',
        'sustancia.paisFabricacion': 'País de fabricación', 'envases': 'Presentación (envases)', 'envases.0.tipo': 'Tipo de envase',
        'envases.0.cantidad': 'Cantidad de envases', 'envases.0.pesoKg': 'Peso neto por envase', 'paisProcedencia': 'País de procedencia',
        'proveedor.nombre': 'Proveedor', 'proveedor.direccion': 'Dirección del proveedor', 'proveedor.correo': 'Correo del proveedor',
        'proveedor.factura': 'Número de factura', 'transporte.medio': 'Medio de transporte', 'transporte.puertoEmbarque': 'Puerto de embarque',
        'ingreso.aduanaIngreso': 'Aduana de ingreso', 'ingreso.aduanaAforo': 'Aduana de aforo', 'ingreso.agenciaAduanera': 'Agencia aduanera',
        'ingreso.transitoInterno': 'Tránsito interno'
    };
    for (const [ruta, etiqueta] of Object.entries(casos)) {
        assert.strictEqual(error(con(ruta, ruta === 'envases' ? [] : '  ')), `Falta: ${etiqueta}.`, ruta);
    }
    // Sin formulario se pide el primer campo.
    assert.strictEqual(error(undefined), 'Falta: Nombre de la persona autorizada.');
});

test('valores incorrectos dicen "no es válido"', () => {
    const casos = [
        ['personaAutorizada', 'a'.repeat(151), 'Nombre de la persona autorizada'], ['dniAutorizada', '12 34 56', 'DNI de la persona autorizada'],
        ['dniAutorizada', '1234', 'DNI de la persona autorizada'], ['sustancia.tipo', 'toString', 'Tipo de sustancia'],
        ['sustancia.codigoAshrae', 'a'.repeat(51), 'Código ASHRAE'], ['envases.0.tipo', 'caja', 'Tipo de envase'],
        ['envases.0.cantidad', 1.5, 'Cantidad de envases'], ['envases.0.cantidad', 0, 'Cantidad de envases'], ['envases.0.cantidad', 1000001, 'Cantidad de envases'],
        ['envases.0.pesoKg', 0, 'Peso neto por envase'], ['envases.0.pesoKg', 13.625, 'Peso neto por envase'], ['envases.0.pesoKg', 100000.01, 'Peso neto por envase'],
        ['envases.0.pesoKg', 'abc', 'Peso neto por envase'], ['envases', Array(11).fill({ tipo: 'lata', cantidad: 1, pesoKg: 1 }), 'Presentación (envases)'],
        ['proveedor.correo', 'sin-arroba', 'Correo del proveedor'], ['proveedor.direccion', 'a'.repeat(301), 'Dirección del proveedor'],
        ['transporte.medio', 'tren', 'Medio de transporte'], ['ingreso.almacenFiscal', 'a'.repeat(151), 'Almacén fiscal']
    ];
    for (const [ruta, valor, etiqueta] of casos) assert.strictEqual(error(con(ruta, valor)), `${etiqueta} no es válido.`, `${ruta}=${valor}`.slice(0, 60));
});

test('envase "otro" pide descripción; en los demás tipos la descripción queda en null', () => {
    assert.strictEqual(error(con('envases.0.tipo', 'otro')), 'Falta: Descripción del envase.');
    const f = con('envases.0.descripcion', 'sobra');
    assert.strictEqual(F.preparar(f, '1', 1).form.envases[0].descripcion, null);
});

test('tránsito interno pide destino final; sin tránsito el destino queda en null', () => {
    const f = con('ingreso.transitoInterno', true);
    assert.strictEqual(error(f), 'Falta: Destino final.');
    f.ingreso.destinoFinal = ' Choluteca ';
    assert.strictEqual(F.preparar(f, '1', 1).form.ingreso.destinoFinal, 'Choluteca');
    assert.strictEqual(F.preparar(con('ingreso.destinoFinal', 'x'), '1', 1).form.ingreso.destinoFinal, null);
});

test('la cantidad debe ser la suma de los envases, sin errores de punto flotante', () => {
    assert.strictEqual(error(formularioDe('1'), '1', 1.00001), 'La cantidad no coincide con los envases capturados.');
    assert.strictEqual(F.totalTM([{ cantidad: 25, pesoKg: 13.62 }]), 0.3405);
    assert.strictEqual(F.totalKg([{ cantidad: 3, pesoKg: 0.1 }, { cantidad: 1, pesoKg: 11.35 }]), 11.65);
    assert.strictEqual(F.totalTM([{ cantidad: '', pesoKg: 'x' }]), 0);
});

test('sugerencias de código ASHRAE a partir del catálogo', () => {
    const casos = { 'R-134a': 'R-134a', 'R-600a (Isobutano)': 'R-600a', 'R-410A': 'R-410A', 'HFO-1234yf': 'R-1234yf', 'Bromuro de metilo': '' };
    for (const [nombre, codigo] of Object.entries(casos)) assert.strictEqual(F.sugerencias(nombre).codigoAshrae, codigo, nombre);
});

test('archivos: tipo, tamaño, primeros bytes y máximo', async () => {
    const formato = 'El archivo debe ser PDF, JPG o PNG.';
    assert.strictEqual(await F.revisarArchivo(pdf(), 0), null);
    assert.strictEqual(await F.revisarArchivo(archivo('%PDF-1.7', 'a.pdf', ''), 0), null);
    assert.strictEqual(await F.revisarArchivo(archivo([0xff, 0xd8, 0xff, 1], 'a.jpg', 'image/jpeg'), 0), null);
    assert.strictEqual(await F.revisarArchivo(archivo('<html>', 'a.pdf', 'application/pdf'), 0), formato);
    assert.strictEqual(await F.revisarArchivo(archivo('hola', 'a.txt', 'text/plain'), 0), formato);
    assert.strictEqual(await F.revisarArchivo(archivo('', 'a.pdf', 'application/pdf'), 0), formato);
    assert.strictEqual(await F.revisarArchivo(pdf('g.pdf', 5 * 1024 * 1024), 0), 'El archivo no puede pesar más de 5 MB.');
    assert.strictEqual(await F.revisarArchivo(pdf(), 10), 'La solicitud ya tiene 10 documentos.');
    assert.strictEqual(F.nombreDe({ name: 'C:\\x\\' + 'a'.repeat(200) + '.pdf' }).length, 150);
    assert.strictEqual(F.nombreDe({ name: 'a\ud800.pdf' }), 'a.pdf');
});

test('los datos de demostración tienen formularios válidos cuya cantidad coincide', () => {
    const ctx = loadApp();
    const conFormulario = ctx.appState.imports.filter(i => i.form);
    assert.strictEqual(conFormulario.length, 3);
    conFormulario.forEach(i => assert.strictEqual(ctx.formularioImportacion.preparar(i.form, i.module, i.qty).error, undefined, i.id));
    assert.ok(!ctx.appState.imports.find(i => i.id === 'imp2').form);
});

// ---------- toneladas con 5 decimales ----------

test('saldos y totales de toneladas no redondean a 2 decimales', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_c1');
    const form = formularioDe('1', 1, { envases: [{ tipo: 'cilindro', descripcion: null, cantidad: 25, pesoKg: 13.62 }] });
    const pedir = () => ctx.submitImportRequest({ module: '1', substance: 'R-134a', tariff: 'x', qty: 0.3405, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form });
    for (let i = 0; i < 3; i++) assert.strictEqual((await pedir()).ok, true);
    const b = ctx.getQuotaBalance('FrioMax S.A.', 'R-134a', 2026);
    assert.strictEqual(b.pendingTM, 1.0215);
    assert.strictEqual(b.availTM, 448.9785);
    assert.strictEqual(ctx.fmtTM(b.availTM), '448.9785');
    assert.strictEqual(ctx.fmtTM(2), '2.00');
    assert.strictEqual(ctx.validateQty(0.00001, '1'), null);
    assert.strictEqual(ctx.validateQty(0.000001, '1'), 'La cantidad admite máximo 5 decimales.');
});

// ---------- demostración ----------

test('demo: valida el formulario y la fecha de llegada, y no guarda nada si falla', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_c1');
    const antes = ctx.appState.imports.length;
    const base = { module: '1', substance: 'R-134a', tariff: 'x', qty: 1, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe('1') };
    assert.strictEqual((await ctx.submitImportRequest({ ...base, arrivalDate: '' })).error, 'Falta: Fecha prevista de llegada al país.');
    assert.strictEqual((await ctx.submitImportRequest({ ...base, form: undefined })).error, 'Falta: Nombre de la persona autorizada.');
    assert.strictEqual((await ctx.submitImportRequest({ ...base, qty: 2 })).error, 'La cantidad no coincide con los envases capturados.');
    assert.strictEqual((await ctx.submitImportRequest({ ...base, documentos: [{ tipo: 'factura', archivo: archivo('x', 'a.txt', 'text/plain') }] })).error, 'El archivo debe ser PDF, JPG o PNG.');
    assert.strictEqual(ctx.appState.imports.length, antes);
});

test('demo: agrega documentos solo a solicitudes pendientes propias, guarda metadatos y respeta el máximo', async () => {
    const ctx = loadApp(undefined, { now: NOW });
    ctx.setSession('u_c1');
    const { imp } = await ctx.submitImportRequest({ module: '1', substance: 'R-134a', tariff: 'x', qty: 1, orderDate: '2026-06-15', arrivalDate: '2026-06-30', form: formularioDe('1'), documentos: [{ tipo: 'factura', archivo: pdf() }] });
    assert.deepStrictEqual(Object.keys(plano(imp.adjuntos[0])), ['id', 'tipo', 'nombre', 'mime', 'tamano', 'creadoEn']);
    assert.deepStrictEqual(plano(ctx.formularioImportacion.documentosFaltantes(imp)), ['Ficha de seguridad']);
    const nuevos = n => Array.from({ length: n }, () => ({ tipo: 'otro', archivo: pdf() }));
    assert.strictEqual((await ctx.addImportDocuments(imp.id, nuevos(10))).error, 'La solicitud ya tiene 10 documentos.');
    assert.strictEqual(imp.adjuntos.length, 1);
    assert.strictEqual((await ctx.addImportDocuments(imp.id, nuevos(9))).ok, true);
    assert.strictEqual((await ctx.addImportDocuments('imp1', nuevos(1))).error, 'Solo se pueden agregar documentos a una solicitud pendiente.');
    assert.strictEqual((await ctx.addImportDocuments('imp3', nuevos(1))).error, 'No se encontró la solicitud.');
    assert.match((await ctx.downloadImportDocument(imp.id, imp.adjuntos[0].id)).error, /demostración no guarda/);
});

test('respaldo: acepta importaciones con y sin formulario y rechaza un formulario alterado', () => {
    const ctx = loadApp();
    const copia = plano(ctx.appState);
    assert.strictEqual(ctx.buildStateFromBackup(copia).error, undefined);
    copia.imports.find(i => i.form && i.form.envases).form.envases[0] = null;
    assert.match(ctx.buildStateFromBackup(copia).error, /"form" no es válido/);
});

test('exportación: columnas del formulario, sin persona autorizada ni DNI', () => {
    const ctx = loadApp();
    const hojas = ctx.buildExportSheets(ctx.appState.users.find(u => u.username === 'jefe'));
    const fila = hojas['Sin cuota'][0];
    assert.strictEqual(fila['Proveedor'], 'Proveedor Ficticio Dos');
    assert.strictEqual(fila['Número de factura'], 'F-55821');
    assert.strictEqual(fila['Medio de transporte'], 'Terrestre');
    assert.strictEqual(fila['Aduana de ingreso'], 'Agua Caliente');
    assert.doesNotMatch(JSON.stringify(hojas), /Persona Ficticia|0000-0000-0000/);
});
