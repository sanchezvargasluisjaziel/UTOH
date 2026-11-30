/* Inicio de sesión simulado (demo): sin seguridad real. La sesión vive en sessionStorage. */

window.SESSION_KEY = 'utoh_session_v1';

window.hasSecureCrypto = function() {
    return !!(window.crypto && window.crypto.subtle);
};

// SHA-256 hex (minúsculas) de UTF-8 `salt:password`
window.hashPassword = async function(password, salt) {
    const data = new TextEncoder().encode(String(salt) + ':' + String(password));
    const buf = await window.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
};

window.setSession = function(userId) {
    try { sessionStorage.setItem(window.SESSION_KEY, String(userId)); } catch (e) { /* sin acceso */ }
};

window.currentUser = function() {
    let id = null;
    try { id = sessionStorage.getItem(window.SESSION_KEY); } catch (e) { return null; }
    if (!id) return null;
    const u = (window.appState.users || []).find(x => x.id === id);
    return u && u.active !== false ? u : null;
};

// Etiqueta del usuario en sesión para bitácora y reportes: "Rol (usuario)" o "Sistema".
window.currentUserLabel = function() {
    const u = typeof window.currentUser === 'function' ? window.currentUser() : null;
    if (!u) return 'Sistema';
    const labels = window.ROLE_LABELS || {};
    return (labels[u.role] || u.role) + ' (' + u.username + ')';
};

window.logout = function() {
    try { sessionStorage.removeItem(window.SESSION_KEY); } catch (e) { /* sin acceso */ }
};

function persistQuiet() {
    try { if (typeof window.savePersistedState === 'function') window.savePersistedState(); } catch (e) { /* sin acceso */ }
}

// Estado de una empresa según su registro; null si puede entrar.
function companyBlockedReason(company, user) {
    const reqs = (window.appState.registrationRequests || []).filter(r => r.companyId === user.companyId);
    if (company && company.status === 'baja') return { ok: false, reason: 'empresa_baja' };
    if (reqs.some(r => r.status === 'aprobada') && company && company.status === 'activa') {
        return user.active === false ? { ok: false, reason: 'inactivo' } : null;
    }
    const last = reqs.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if (last && last.status === 'pendiente') return { ok: false, reason: 'empresa_pendiente', detail: { expiresAt: last.expiresAt } };
    if (last && last.status === 'rechazada') return { ok: false, reason: 'empresa_rechazada', detail: { reason: (last.resolution && last.resolution.reason) || '' } };
    return { ok: false, reason: 'empresa_vencida' };
}

window.login = async function(identifier, password) {
    if (!window.hasSecureCrypto()) return { ok: false, reason: 'sin_crypto' };
    const id = String(identifier === undefined || identifier === null ? '' : identifier).trim().toLowerCase();
    const user = id ? (window.appState.users || []).find(u => String(u.username).toLowerCase() === id || String(u.email).toLowerCase() === id) : null;
    if (!user) return { ok: false, reason: 'credenciales' };
    const hash = await window.hashPassword(password, user.salt);
    if (hash !== user.passwordHash) return { ok: false, reason: 'credenciales' };

    if (user.role === 'empresa') {
        const company = window.appState.companies.find(c => c.id === user.companyId);
        const blocked = companyBlockedReason(company, user);
        if (blocked) return blocked;
    } else if (user.active === false) {
        return { ok: false, reason: 'inactivo' };
    }

    // En memoria a propósito: solo sirve para los avisos de esta pestaña
    window.previousLoginAt = window.previousLoginAt || {};
    delete window.appState.inboxFilter; // el filtro de la bandeja no pasa de un usuario a otro
    window.previousLoginAt[user.id] = user.lastLoginAt || null;
    user.lastLoginAt = new Date().toISOString();
    window.setSession(user.id);
    if (user.role === 'empresa') window.logAudit('Inició sesión', 'Empresas', { companyId: user.companyId, kind: 'sesion' });
    persistQuiet();
    return { ok: true, user };
};

// Cambio rápido de usuario de la demo (sin contraseña)
window.switchDemoUser = function(userId) {
    const user = (window.appState.users || []).find(u => u.id === userId && u.active !== false);
    if (!user) return false;
    // En memoria a propósito: solo sirve para los avisos de esta pestaña
    window.previousLoginAt = window.previousLoginAt || {};
    delete window.appState.inboxFilter; // el filtro de la bandeja no pasa de un usuario a otro
    window.previousLoginAt[user.id] = user.lastLoginAt || null;
    user.lastLoginAt = new Date().toISOString();
    window.setSession(user.id);
    window.logAudit('Cambio de usuario (demo)', 'Sistema', user.role === 'empresa' ? { companyId: user.companyId, kind: 'sesion' } : {});
    persistQuiet();
    return true;
};
