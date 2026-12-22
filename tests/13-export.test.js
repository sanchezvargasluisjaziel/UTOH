'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, DEFAULT_FILES } = require('./harness');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const load = (opts = {}) => loadApp(DEFAULT_FILES, { now: NOW, ...opts });
const user = (ctx, name) => ctx.appState.users.find(u => u.username === name);
const ORDER = ['Empresas', 'Solicitudes de registro', 'Cuotas', 'Sujetas a cuota', 'Sin cuota', 'Equipos', 'Usuarios', 'Historial'];
const NEW_CO = { name: 'Frio Nuevo S.A.', rtn: '08011999123456', legalRep: 'Ana', email: 'a@x.com', phone: '1', address: 'TGU', password: 'Clave1234567', modules: ['1'] };

test('sanitizeCell neutralizes formulas and keeps numbers', () => {
    const ctx = load();
    assert.equal(ctx.sanitizeCell('=HYPERLINK("x")'), "'=HYPERLINK(\"x\")");
    assert.equal(ctx.sanitizeCell(-5), -5);
    assert.equal(ctx.sanitizeCell('-5'), "'-5");
    assert.equal(ctx.sanitizeCell('+1'), "'+1");
    assert.equal(ctx.sanitizeCell('@x'), "'@x");
    assert.equal(ctx.sanitizeCell('\tx'), "'\tx");
    assert.equal(ctx.sanitizeCell('\rx'), "'\rx");
    assert.equal(ctx.sanitizeCell('normal'), 'normal');
    assert.equal(ctx.sanitizeCell(true), true);
    assert.equal(ctx.sanitizeCell(null), '');
    assert.equal(ctx.sanitizeCell(undefined), '');
});

test('jefe gets the 8 sheets in order; Usuarios has no hashes', () => {
    const ctx = load();
    const sheets = ctx.buildExportSheets(user(ctx, 'jefe'));
    assert.deepEqual(Object.keys(sheets), ORDER);
    assert.ok(sheets.Usuarios.length > 0);
    sheets.Usuarios.forEach(r => {
        assert.ok(!('passwordHash' in r) && !('salt' in r));
        assert.deepEqual(Object.keys(r), ['Usuario', 'Correo', 'Rol', 'Empresa', 'Activo', 'Alta', 'Último acceso']);
    });
    assert.equal(sheets.Usuarios[0].Rol, 'Jefe UTOH');
    assert.deepEqual(Object.keys(sheets.Empresas[0]), ['Razón social', 'RTN', 'Representante legal', 'Correo', 'Teléfono', 'Dirección', 'Estado', 'Motivo de baja', 'Fecha de alta']);
});

test('admins only get their apartado', () => {
    const ctx = load();
    assert.deepEqual(Object.keys(ctx.buildExportSheets(user(ctx, 'admin.sincuota'))), ['Empresas', 'Sin cuota']);
    assert.deepEqual(Object.keys(ctx.buildExportSheets(user(ctx, 'admin.cuota'))), ['Empresas', 'Cuotas', 'Sujetas a cuota']);
    assert.deepEqual(Object.keys(ctx.buildExportSheets(user(ctx, 'admin.equipos'))), ['Empresas', 'Equipos']);
    assert.deepEqual(Object.keys(ctx.buildExportSheets(user(ctx, 'ing.sistemas'))), ORDER);
});

test('empresa exports nothing', () => {
    const ctx = load();
    const emp = ctx.appState.users.find(u => u.role === 'empresa');
    assert.deepEqual(Object.keys(ctx.buildExportSheets(emp)), []);
    assert.deepEqual(Object.keys(ctx.buildExportSheets(null)), []);
});

test('formula-like company name is prefixed; bajas are included with Estado', () => {
    const ctx = load();
    ctx.appState.companies.push({ id: 'c_x', name: '=HYPERLINK("x")', rtn: '0801-1990-100001', status: 'baja', baja: { at: 'x', by: 'jefe', reason: '+cmd' } });
    const row = ctx.buildExportSheets(user(ctx, 'jefe')).Empresas.find(r => r['Razón social'].includes('HYPERLINK'));
    assert.equal(row['Razón social'], "'=HYPERLINK(\"x\")");
    assert.equal(row.Estado, 'Baja');
    assert.equal(row['Motivo de baja'], "'+cmd");
});

test('imports sheets have Spanish headers; Equipos adds mod-3 columns', () => {
    const ctx = load();
    const sheets = ctx.buildExportSheets(user(ctx, 'jefe'));
    assert.deepEqual(Array.from(sheets['Sin cuota'].headers), ['Folio solicitud', 'Folio UTOH', 'Empresa', 'Sustancia/Equipo', 'Fracción', 'Cantidad', 'Unidad', 'Fecha orden', 'Fecha llegada', 'AF', 'Estado', 'Motivo', 'Resuelto por', 'Fecha resolución', 'Firma (FD)', 'Vigente hasta', 'Proveedor', 'Número de factura', 'Medio de transporte', 'Aduana de ingreso']);
    assert.deepEqual(Array.from(sheets.Equipos.headers).slice(-7), ['Condición', 'Tipo', 'Marca', 'Origen', 'Gas', 'Carga kg', 'Clasificación']);
    sheets['Sujetas a cuota'].forEach(r => assert.equal(r.Unidad, 'TM'));
    sheets.Equipos.forEach(r => assert.equal(r.Unidad, 'Unidades'));
});

function fakeXLSX(log) {
    return {
        utils: {
            book_new: () => ({ sheets: [] }),
            json_to_sheet: (rows, o) => ({ rows, o }),
            book_append_sheet: (wb, ws, name) => wb.sheets.push(name)
        },
        writeFile: (wb, name) => log.push({ wb, name })
    };
}

test('exportToExcel writes file, logs audit; alerts without XLSX; blocks empresa', async () => {
    const ctx = load();
    ctx.setSession('u_jefe');
    await ctx.exportToExcel();
    assert.ok(ctx.__swalCalls.find(c => c.method === 'fire' && c.args[0].titleText === 'No se pudo exportar'));
    const log = [];
    ctx.XLSX = fakeXLSX(log);
    await ctx.exportToExcel();
    assert.equal(log.length, 1);
    assert.match(log[0].name, /^UTOH_respaldo_\d{4}-\d{2}-\d{2}\.xlsx$/);
    assert.deepEqual(log[0].wb.sheets, ORDER);
    assert.equal(ctx.appState.auditLogs[0].action, 'Exportó respaldo a Excel');
    assert.equal(ctx.appState.auditLogs[0].kind, 'exportacion');
    assert.equal(JSON.parse(ctx.localStorage.getItem('utoh_state_v2')).auditLogs[0].action, 'Exportó respaldo a Excel');
    const emp = ctx.appState.users.find(u => u.role === 'empresa');
    ctx.setSession(emp.id);
    await ctx.exportToExcel();
    assert.equal(log.length, 1);
});

test('resetToDemoData is for ing only; in the demo the jefe has no tools to use', async () => {
    const ctx = load();
    ctx.setSession('u_jefe');
    await ctx.resetToDemoData();
    assert.ok(ctx.__swalCalls.some(c => c.method === 'fire' && c.args[0].titleText === 'Sin permiso'));
    const jefe = ctx.renderTools();
    assert.match(jefe, /En la demostración no hay accesos del personal que restablecer/);
    assert.ok(!jefe.includes('Restablecer acceso'));
    ['Cargar respaldo', 'Exportar a Excel', 'Restaurar datos de demostración', 'Verificar cadena de firmas', 'Reintentar migración'].forEach(t => assert.ok(!jefe.includes(t), t));
    assert.ok(!/data-accion="(openImportDBModal|exportToExcel|verifySignatureChainUI|resetToDemoData|retryLegacyMigration)"/.test(jefe));
    ctx.setSession('u_admin_cuota');
    assert.match(ctx.renderTools(), /solo para Ing\. en Sistemas y el Jefe/);
    ctx.setSession('u_ing_sistemas');
    const html = ctx.renderTools();
    ['Cargar respaldo (JSON)', 'Exportar a Excel', 'Restaurar datos de demostración', 'Verificar cadena de firmas'].forEach(t => assert.ok(html.includes(t), t));
});

test('verifySignatureChainUI: ok, mismatch and broken are reported', async () => {
    const ctx = load();
    const lastAlert = () => ctx.__swalCalls.filter(c => c.method === 'fire').pop().args[0];
    ctx.setSession('u_ing_sistemas');
    await ctx.verifySignatureChainUI();
    assert.equal(lastAlert().titleText, 'Cadena de firmas íntegra');
    const migrated = ctx.appState.registrationRequests.filter(r => r.migrated).length + ctx.appState.imports.filter(i => i.migrated).length;
    assert.ok(migrated > 0);
    assert.ok(lastAlert().text.includes(`(${migrated} registros migrados sin firma no se incluyen)`), lastAlert().text);
    await ctx.submitRegistration(NEW_CO);
    ctx.setSession('u_jefe');
    const co = ctx.appState.companies.find(c => c.name === NEW_CO.name);
    const req = ctx.appState.registrationRequests.find(r => r.companyId === co.id && r.status === 'pendiente');
    const res = await ctx.resolveRegistration(req.id, 'aprobada', 'Cumple');
    assert.equal(res.ok, true);
    ctx.setSession('u_ing_sistemas');
    await ctx.verifySignatureChainUI();
    assert.equal(lastAlert().titleText, 'Cadena de firmas íntegra');
    ctx.appState.signatureChain.count += 1;
    await ctx.verifySignatureChainUI();
    assert.equal(lastAlert().titleText, 'La cadena no coincide');
    ctx.appState.signatureChain.count -= 1;
    req.resolution.reason = 'Alterado';
    await ctx.verifySignatureChainUI();
    assert.equal(lastAlert().titleText, 'Cadena de firmas rota');
    assert.ok(lastAlert().text.includes(req.folio));
});

test('verifySignatureChainUI explains missing crypto', async () => {
    const ctx = load();
    ctx.setSession('u_ing_sistemas');
    ctx.appState.imports.push({ id: 'z', resolution: { signature: 'a', prev: 'GENESIS', folio: 'F', requestId: 'r', decision: 'aprobada', reason: 'x', by: 'u', at: 't' } });
    Object.defineProperty(ctx.crypto, 'subtle', { value: undefined, configurable: true });
    await ctx.verifySignatureChainUI();
    assert.equal(ctx.__swalCalls.filter(c => c.method === 'fire').pop().args[0].titleText, 'No se puede verificar');
});

test('backup: v2 roundtrip, v1 migrates, bad shape rejected, rtn not rejected', async () => {
    const ctx = load();
    ctx.setSession('u_ing_sistemas');
    const v2 = JSON.parse(JSON.stringify(ctx.appState));
    assert.ok(ctx.buildStateFromBackup({ ...v2, counters: [] }).error);
    const dirty = JSON.parse(JSON.stringify(v2));
    dirty.companies[0].rtn = 'no es un rtn';
    const r = ctx.buildStateFromBackup(dirty);
    assert.equal(r.version, 2);
    assert.equal(r.state.companies[0].rtnInvalid, true);
    ctx.renderAll = () => {};
    await ctx.applyBackupState(r.state, 2);
    assert.equal(ctx.appState.auditLogs[0].kind, 'respaldo');
    const m = ctx.buildStateFromBackup({ companies: JSON.parse(JSON.stringify(ctx.DEMO_COMPANIES)), quotas: [], imports: [] });
    assert.equal(m.version, 1);
    assert.ok(m.state.users.length > 0 && m.state.registrationRequests.length > 0);
    assert.ok(ctx.buildStateFromBackup({ foo: 1 }).error);
});

test('backup rejects partial v1, v2 without users, and non-ing guards', async () => {
    const ctx = load();
    ctx.setSession('u_ing_sistemas');
    assert.match(ctx.buildStateFromBackup({ companies: [] }).error, /incompleto/);
    const v2 = JSON.parse(JSON.stringify(ctx.appState));
    assert.ok(ctx.buildStateFromBackup({ ...v2, users: [] }).error);
    assert.ok(ctx.buildStateFromBackup({ ...v2, users: v2.users.filter(u => u.role !== 'jefe') }).error);
    assert.ok(ctx.buildStateFromBackup({ ...v2, users: [{ id: 'x', username: 'a', role: 'rey' }, ...v2.users] }).error);
    assert.equal(ctx.buildStateFromBackup(v2).version, 2);
    // Guardas de rol
    ctx.setSession('u_jefe');
    const before = ctx.appState.substances.length;
    ctx.appState.substances.pop();
    await ctx.restoreUTOHCatalog();
    assert.equal(ctx.appState.substances.length, before - 1);
    assert.equal(ctx.__swalCalls.filter(c => c.method === 'fire' && c.args[0].titleText === 'Sin permiso').length, 1);
    ctx.processRealDatabaseUpload();
    assert.equal(ctx.__swalCalls.filter(c => c.method === 'fire' && c.args[0].titleText === 'Sin permiso').length, 2);
});

test('restoreUTOHCatalog as ing audits and saves', async () => {
    const ctx = load();
    ctx.setSession('u_ing_sistemas');
    ctx.renderAll = () => {};
    ctx.closeImportDBModal = () => {};
    await ctx.restoreUTOHCatalog();
    assert.equal(ctx.appState.auditLogs[0].kind, 'respaldo');
});

test('restoreUTOHCatalog confirms (danger) and merges without overwriting', async () => {
    const ctx = load();
    ctx.setSession('u_ing_sistemas');
    ctx.renderAll = () => {};
    ctx.closeImportDBModal = () => {};
    const subs = ctx.appState.substances;
    const officialCount = ctx.OFFICIAL_UTOH_SUBSTANCES.length;
    const removed = subs.splice(subs.findIndex(s => s.id === 's5'), 1)[0];
    const r22 = subs.find(s => s.id === 's4');
    r22.name = 'R-22 (renombrada)';
    r22.active = false;
    r22.baja = { at: 'x', by: 'jefe', reason: 'Prueba' };
    r22.gwp = 999;
    r22.gwpConfirmed = true;
    subs.push({ id: 's_custom', name: 'Propia', tariff: '1', module: '2', active: true });
    await ctx.restoreUTOHCatalog();
    const confirm = ctx.__swalCalls.find(c => c.method === 'fire' && c.args[0].showCancelButton);
    assert.ok(confirm);
    assert.equal(confirm.args[0].confirmButtonColor, '#dc2626');
    const after = ctx.appState.substances;
    assert.equal(after.length, officialCount + 1);
    const back = after.find(s => s.id === 's5');
    assert.equal(back.name, removed.name);
    const r22b = after.find(s => s.id === 's4');
    assert.equal(r22b.name, 'R-22 (renombrada)');
    assert.equal(r22b.active, false);
    assert.equal(r22b.baja.reason, 'Prueba');
    assert.equal(r22b.gwp, 999);
    assert.equal(r22b.gwpConfirmed, true);
    assert.ok(after.find(s => s.id === 's_custom'));
    // Los PCG oficiales se aplican a lo agregado
    const pcg = ctx.OFFICIAL_PCG.s5;
    if (pcg && pcg.gwp !== null) assert.equal(back.gwp, pcg.gwp);
    assert.ok(JSON.parse(ctx.localStorage.getItem('utoh_state_v2')).substances.find(s => s.id === 's5'));
});

test('restoreUTOHCatalog cancelled changes nothing', async () => {
    const ctx = load({ swalResult: { isConfirmed: false } });
    ctx.setSession('u_ing_sistemas');
    ctx.renderAll = () => {};
    ctx.closeImportDBModal = () => {};
    const before = ctx.appState.substances.length;
    ctx.appState.substances.pop();
    await ctx.restoreUTOHCatalog();
    assert.equal(ctx.appState.substances.length, before - 1);
});

test('applyBackupState replaces state, keeps before-restore copy, logs out missing user', async () => {
    const ctx = load();
    ctx.setSession('u_ing_sistemas');
    ctx.renderAll = () => {};
    const v2 = JSON.parse(JSON.stringify(ctx.appState));
    v2.companies = v2.companies.slice(0, 1);
    v2.quotas = [];
    v2.imports = [];
    v2.users = v2.users.filter(u => u.role !== 'ing').concat([{ id: 'u_ing2', username: 'ing2', role: 'ing', active: true }]);
    const built = ctx.buildStateFromBackup(v2);
    assert.equal(built.error, undefined);
    const oldCount = ctx.appState.companies.length;
    await ctx.applyBackupState(built.state, 2);
    assert.equal(ctx.appState.companies.length, 1);
    const copy = JSON.parse(ctx.localStorage.getItem('utoh_state_v2_before_restore'));
    assert.equal(copy.companies.length, oldCount);
    assert.equal(ctx.currentUser(), null);
    assert.equal(JSON.parse(ctx.localStorage.getItem('utoh_state_v2')).companies.length, 1);
});

test('respaldo: un año fiscal que no es un entero de 4 dígitos se rechaza y el año siempre se pinta escapado', () => {
    const ctx = loadApp([...DEFAULT_FILES, 'js/views/years.js', 'js/core/reports.js']);
    ctx.setSession('u_ing_sistemas');
    const v2 = JSON.parse(JSON.stringify(ctx.appState));
    const xss = '<img src=x onerror=alert(1)>';
    for (const year of [xss, '2026', 2026.5, 1999, 2101, null]) {
        const r = ctx.buildStateFromBackup({ ...v2, fiscalYears: [{ id: 'x', year }] });
        assert.match(String(r.error), /fiscalYears\[0\]/, String(year));
    }
    assert.equal(ctx.buildStateFromBackup({ ...v2, fiscalYears: [{ id: 'x', year: 2030 }] }).version, 2);
    // respaldo v1 con fiscalYears
    const v1 = { companies: JSON.parse(JSON.stringify(ctx.DEMO_COMPANIES)), quotas: [], imports: [] };
    assert.match(String(ctx.buildStateFromBackup({ ...v1, fiscalYears: [{ id: 'x', year: xss }] }).error), /fiscalYears\[0\]/);
    assert.equal(ctx.buildStateFromBackup({ ...v1, fiscalYears: [{ id: 'x', year: 2026 }] }).version, 1);
    // localStorage alterado: el texto se escapa al pintarse
    ctx.appState.fiscalYears = [{ id: 'x', year: xss }];
    for (const html of [ctx.renderYears(), ctx.renderReportToolbar('mod1')]) {
        assert.ok(!html.includes('<img'), html);
        assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    }
});
