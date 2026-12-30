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
    if (window.esModoApi && window.esModoApi()) return; // en modo API la sesión es solo la cookie de la API
    try { sessionStorage.setItem(window.SESSION_KEY, String(userId)); } catch (e) { /* sin acceso */ }
};

window.currentUser = function() {
    if (window.esModoApi && window.esModoApi()) return window.appState.usuarioSesion || null; // sin sessionStorage en modo API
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

// Delegadores: la lógica vive en la capa de datos del modo elegido (js/datos/).
window.login = (...a) => window.datos.login(...a);
window.switchDemoUser = (...a) => window.datos.switchDemoUser(...a);
window.logout = (...a) => window.datos.logout(...a);

// Sale y dibuja la pantalla de entrar enseguida. Si el servidor no confirmó el cierre, la sesión puede
// seguir abierta en este equipo: se avisa y se ofrece reintentar.
window.cerrarSesion = async function(dibujar) {
    let r = await window.logout();
    dibujar();
    while (r && r.ok === false) {
        const reintentar = await window.customConfirm('No se pudo cerrar la sesión en el servidor',
            'Tu sesión puede seguir abierta en este equipo. Revisa tu conexión y vuelve a intentarlo.', null, { confirmText: 'Reintentar' });
        if (!reintentar) return;
        r = await window.logout();
    }
};
