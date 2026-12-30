/* Migración del estado v1 al modelo v2 (sin DOM; se carga antes de state.js, por eso no usa helpers de otros archivos). */

window.DEMO_PASSWORD = 'Demo2026!';

// Sal y SHA-256 de "Demo2026!" precalculados con hashPassword (Tarea 3): SHA-256 hex de `sal + ':' + contraseña`.
// LIMITACIÓN DE LA DEMO: todas las empresas migradas comparten la misma sal y el mismo hash; no es seguridad real.
window.DEMO_PASSWORD_SALT_HASH = {
    company: { salt: 'mig-salt-2026', hash: 'edb9562c79c50cb65eebd0abe67c9a852aa32d4f432451071f97fb957d0d4f10' }
};

// Usuarios de administración de la demo (una sal distinta por usuario).
window.DEMO_ADMIN_USERS = [
    { id: 'u_jefe', username: 'jefe', email: 'jefe@utoh.demo', role: 'jefe', salt: 'salt-jefe-2026', passwordHash: 'd637cbf1c8ff5b0135bc1ba5980f41c24f077fd2b87affcf34ce8d2b12618499' },
    { id: 'u_admin_cuota', username: 'admin.cuota', email: 'admin.cuota@utoh.demo', role: 'admin1', salt: 'salt-admin.cuota-2026', passwordHash: 'e96c8b811981dcb94ae944fbcc4c298e16c0e9b048dec2dcc4db7fcaddb5b6c6' },
    { id: 'u_admin_sincuota', username: 'admin.sincuota', email: 'admin.sincuota@utoh.demo', role: 'admin2', salt: 'salt-admin.sincuota-2026', passwordHash: '5babfb729b3a4198b3eda5ffcdaf39fe130d9d6ae84f1a85672257e8011ea564' },
    { id: 'u_admin_equipos', username: 'admin.equipos', email: 'admin.equipos@utoh.demo', role: 'admin3', salt: 'salt-admin.equipos-2026', passwordHash: '6c254bb12e17d3a64944d219230f1bfb19dcfc7580d318dbb6a005123055d42a' },
    { id: 'u_ing_sistemas', username: 'ing.sistemas', email: 'ing.sistemas@utoh.demo', role: 'ing', salt: 'salt-ing.sistemas-2026', passwordHash: '124cbcfed9320c80690c3df83305c289da0c34c50921e8ab9ce7aef355f3eb5c' }
];

const MIG_REG_EXPIRY_MS = 5 * 24 * 60 * 60 * 1000;

// Copias locales de las reglas de RTN (validators.js carga después de este archivo).
function migRtnDigits(rtn) {
    return String(rtn === null || rtn === undefined ? '' : rtn).replace(/[\s-]/g, '');
}
function migRtnFormat(rtn) {
    const d = migRtnDigits(rtn);
    return /^\d{14}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 8)}-${d.slice(8)}` : null;
}

// Siguiente folio de una clave: SOL-REG-2026 -> SOL-REG-2026-000001
window.nextFolio = function(state, key) {
    if (!state.counters || typeof state.counters !== 'object') state.counters = {};
    const n = (Number(state.counters[key]) || 0) + 1;
    state.counters[key] = n;
    return `${key}-${String(n).padStart(6, '0')}`;
};

// Usuario de una empresa: minúsculas, sin acentos, sin puntos; lo demás no alfanumérico pasa a '.'.
// `taken` (arreglo o Set de usuarios existentes) agrega sufijo .2, .3...
window.companyUsername = function(name, taken) {
    const used = new Set(taken ? [...taken] : []);
    let base = String(name || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/\./g, '')
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '');
    if (!base) base = 'empresa';
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}.${n}`)) n++;
    return `${base}.${n}`;
};

const migClone = v => JSON.parse(JSON.stringify(v));
const migArr = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []);

// Convierte un estado v1 en uno v2. Pura: no muta la entrada. Lo que no cuadre se conserva y se marca.
window.migrateV1toV2 = function(v1, opts) {
    opts = opts || {};
    const src = migClone(v1 || {});
    const nowIso = opts.now || new Date().toISOString();
    const regYear = new Date(nowIso).getUTCFullYear();
    const adminUsers = opts.demoUsers || window.DEMO_ADMIN_USERS;

    const out = {
        companies: migArr(src.companies),
        substances: migArr(src.substances),
        fiscalYears: migArr(src.fiscalYears),
        quotas: migArr(src.quotas),
        imports: migArr(src.imports),
        auditLogs: migArr(src.auditLogs),
        users: [],
        registrationRequests: [],
        counters: {},
        signatureChain: { last: null, count: 0 }
    };

    // Catálogo: activo y, en el apartado 3, tipo de artículo
    const catalogKind = {};
    (window.OFFICIAL_UTOH_SUBSTANCES || []).forEach(s => { if (s.kind) catalogKind[s.id] = s.kind; });
    out.substances.forEach(s => {
        if (s.active === undefined) s.active = true;
        if (String(s.module) === '3' && !s.kind) s.kind = catalogKind[s.id] || 'equipo';
    });
    const kindByName = {};
    out.substances.forEach(s => { if (String(s.module) === '3') kindByName[s.name] = s.kind; });

    out.quotas.forEach(q => { if (q.active === undefined) q.active = true; });

    // Empresas
    out.companies.forEach(c => {
        if (!Array.isArray(c.assignments)) delete c.assignments;
        c.name = String(c.name === undefined || c.name === null ? '' : c.name);
        const formatted = migRtnFormat(c.rtn);
        if (formatted) { c.rtn = formatted; delete c.rtnInvalid; } else c.rtnInvalid = true;
        if (c.legalRep === undefined) c.legalRep = '';
        if (c.email === undefined) c.email = '';
        if (c.phone === undefined) c.phone = '';
        if (c.address === undefined) c.address = '';
        if (!c.status) c.status = 'activa';
        if (!c.createdAt) c.createdAt = nowIso;
    });
    const byName = new Map();
    out.companies.forEach(c => { if (!byName.has(c.name)) byName.set(c.name, c); });

    // Importaciones aprobadas con resolución migrada (sin firma)
    out.imports.forEach(i => {
        const comp = byName.get(i.company);
        i.companyId = comp ? comp.id : null;
        i.status = 'aprobada';
        i.migrated = true;
        i.resolution = { decision: 'aprobada', by: 'sistema', at: nowIso, reason: 'Migrado de la versión anterior', signature: null, migrated: true };
        i.requestedBy = i.requestedBy || i.registeredBy || 'sistema';
        i.requestedAt = i.requestedAt || i.registeredAt || nowIso;
        const fy = Number(i.fiscalYear) || Number(String(i.orderDate || '').slice(0, 4)) || regYear;
        i.requestFolio = window.nextFolio(out, `SOL-IMP-${fy}-M${String(i.module)}`);
        if (String(i.module) === '3') {
            if (!i.condition) i.condition = 'nuevo';
            if (!i.itemKind) i.itemKind = kindByName[i.type] || 'equipo';
            if (i.brand === undefined) i.brand = '';
            if (i.origin === undefined) i.origin = '';
            if (i.gasSubstanceId === undefined) i.gasSubstanceId = null;
            if (i.gasLabel === undefined) i.gasLabel = i.contained || '';
        }
    });

    // Solicitudes de registro aprobadas: un apartado por cada uno en el que participa la empresa (en cualquier año).
    // Sin ningún apartado la empresa queda sin_registro (su usuario inactivo) y puede volver a registrarse con su RTN.
    const noModules = new Set();
    out.companies.forEach(c => {
        const mods = new Set();
        if (out.quotas.some(q => q.company === c.name)) mods.add('1');
        (c.assignments || []).forEach(a => { if (a && a.module !== undefined) mods.add(String(a.module)); });
        out.imports.filter(i => i.company === c.name).forEach(i => mods.add(String(i.module)));
        if (!['1', '2', '3'].some(m => mods.has(m))) {
            noModules.add(c.id);
            if (c.status === 'activa') c.status = 'sin_registro';
        }
        ['1', '2', '3'].filter(m => mods.has(m)).forEach(m => {
            out.registrationRequests.push({
                id: 'rr_mig_' + (out.registrationRequests.length + 1),
                folio: window.nextFolio(out, `SOL-REG-${regYear}`),
                companyId: c.id,
                module: m,
                status: 'aprobada',
                createdAt: nowIso,
                expiresAt: new Date(Date.parse(nowIso) + MIG_REG_EXPIRY_MS).toISOString(),
                resolution: { decision: 'aprobada', by: 'sistema', at: nowIso, reason: 'Migrado de la versión anterior', signature: null, migrated: true },
                migrated: true
            });
        });
    });

    // Historial por empresa: una entrada por cada registro e importación migrados
    // Hora local, como los demás movimientos de la demostración
    const migFecha = new Date(nowIso);
    const dos = n => String(n).padStart(2, '0');
    const migStamp = `${migFecha.getFullYear()}-${dos(migFecha.getMonth() + 1)}-${dos(migFecha.getDate())} ${dos(migFecha.getHours())}:${dos(migFecha.getMinutes())}`;
    const migLogs = [];
    // helpers.js carga después que este archivo: nombres de apartado propios
    const migMod = m => ({ '1': 'Sustancias reguladas sujetas a cuota', '2': 'Sustancias reguladas sin cuota', '3': 'Equipos y aparatos regulados' })[String(m)] || 'Sistema';
    out.registrationRequests.forEach(r => migLogs.push({
        id: 'aud_mig_r_' + r.id, timestamp: migStamp, user: 'Sistema', module: 'Empresas', moduleId: String(r.module), companyId: r.companyId, kind: 'registro',
        action: `Registro migrado de la versión anterior (${r.folio}, ${migMod(r.module)})`
    }));
    out.imports.forEach(i => { if (i.companyId) migLogs.push({
        id: 'aud_mig_i_' + i.id, timestamp: migStamp, user: 'Sistema', module: migMod(i.module), moduleId: String(i.module), companyId: i.companyId, kind: 'solicitud',
        action: `Importación migrada de la versión anterior (${i.trackingNumber || i.requestFolio})`
    }); });
    out.auditLogs.push(...migLogs);

    // Usuarios: administradores de demo y uno por empresa
    adminUsers.forEach(u => out.users.push({ active: true, createdAt: nowIso, ...migClone(u) }));
    const takenNames = new Set(out.users.map(u => u.username));
    const takenEmails = new Set(out.users.map(u => String(u.email).toLowerCase()));
    const shared = window.DEMO_PASSWORD_SALT_HASH.company;
    out.companies.forEach(c => {
        const username = window.companyUsername(c.name, takenNames);
        takenNames.add(username);
        let email = c.email && !takenEmails.has(String(c.email).toLowerCase()) ? c.email : `${username}@empresa.demo`;
        takenEmails.add(email.toLowerCase());
        out.users.push({
            id: 'u_' + c.id,
            username,
            email,
            passwordHash: shared.hash,
            salt: shared.salt,
            role: 'empresa',
            companyId: c.id,
            active: !noModules.has(c.id),
            createdAt: nowIso
        });
    });

    // Historial: marca de tipo para el historial por empresa
    out.auditLogs.forEach(a => { if (!a.kind) a.kind = 'general'; });

    return out;
};

// Datos de demostración v2: la migración aplicada a los datos de demo v1.
window.buildDemoStateV2 = function() {
    return window.migrateV1toV2({
        companies: window.DEMO_COMPANIES,
        substances: window.OFFICIAL_UTOH_SUBSTANCES,
        fiscalYears: [
            { id: 'fy1', year: 2025 },
            { id: 'fy2', year: 2026 },
            { id: 'fy3', year: 2027 }
        ],
        quotas: window.DEMO_QUOTAS,
        imports: window.DEMO_IMPORTS,
        auditLogs: [
            { id: 'a1', timestamp: '2026-12-28 14:15', user: 'Admin 2 (Aduana)', module: 'Sustancias reguladas sujetas a cuota', action: 'Registró orden [UTOH-2026-M1-592044] (2026-12-28, llega 2027-01-11 -> Contabilizada en AF 2026): 300 Ton de R-410A para FrioMax S.A.' }
        ]
    }, {});
};
