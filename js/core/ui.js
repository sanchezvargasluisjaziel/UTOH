/* Componentes de interfaz: alertas, confirmaciones, motivos y notificaciones (toast) sobre SweetAlert2.
   Todo texto dinámico se pasa con `text:` y `titleText:` (nunca `html:` ni `title:`) para que no se interprete como HTML. */

const UI_COLOR_CONFIRM = '#4f46e5';
const UI_COLOR_DANGER = '#dc2626';
const UI_OTRO = 'Otro';

let _toastMixin = null;

// Un Swal.fire nuevo cierra el diálogo abierto: mientras se pide el código de confirmación (js/modals/confirmar-firma.js)
// los demás avisos esperan a que termine.
function uiEsperarConfirmacion() {
    const p = window.confirmacionPendiente;
    return p ? p.then(() => undefined, () => undefined) : Promise.resolve();
}
// Ejecuta fn de inmediato si no hay diálogo de confirmación abierto; si lo hay, cuando cierre.
function uiDespuesDeConfirmacion(fn) {
    return window.confirmacionPendiente ? uiEsperarConfirmacion().then(fn) : fn();
}

// Aviso informativo con un solo botón. Devuelve Promise<void>.
window.customAlert = function(title, message, icon = 'info', customClass) {
    if (!window.Swal) {
        window.alert(title + '\n\n' + message);
        return Promise.resolve();
    }
    return uiDespuesDeConfirmacion(() => window.Swal.fire({
        titleText: title,
        text: message,
        icon,
        confirmButtonText: 'Entendido',
        confirmButtonColor: UI_COLOR_CONFIRM,
        ...(customClass ? { customClass } : {})
    })).then(() => undefined);
};

// Confirmación. Devuelve Promise<boolean>; si se pasa onConfirm, se llama al confirmar.
// opts: { confirmText, icon, danger }
window.customConfirm = function(title, message, onConfirm, opts = {}) {
    const finish = ok => {
        if (ok && typeof onConfirm === 'function') onConfirm();
        return ok;
    };
    if (!window.Swal) {
        return Promise.resolve(finish(window.confirm(title + '\n\n' + message)));
    }
    return uiDespuesDeConfirmacion(() => window.Swal.fire({
        titleText: title,
        text: message,
        icon: opts.icon || 'warning',
        showCancelButton: true,
        confirmButtonText: opts.confirmText || 'Confirmar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: opts.danger ? UI_COLOR_DANGER : UI_COLOR_CONFIRM,
        reverseButtons: true
    })).then(r => finish(!!(r && r.isConfirmed)));
};

// Teclado en las ventanas propias (role="dialog"): Tab no sale de la ventana y Escape la cierra si su
// marco declara qué acción la cierra (data-escape). El formulario largo no la declara para no perder lo escrito.
document.addEventListener('keydown', e => {
    if (e.key !== 'Tab' && e.key !== 'Escape') return;
    // Un aviso de SweetAlert abierto maneja su propio teclado.
    if (document.querySelector('.swal2-popup.swal2-modal')) return;
    const ventana = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"][id]')).filter(d => !d.classList.contains('hidden')).pop();
    if (!ventana) return;
    if (e.key === 'Escape') {
        const cerrar = ventana.dataset.escape && ventana.querySelector(`[data-accion="${ventana.dataset.escape}"]`);
        if (cerrar) cerrar.click();
        return;
    }
    const enfocables = Array.from(ventana.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea'))
        .filter(el => !el.disabled && !el.closest('.hidden'));
    if (enfocables.length === 0) return;
    const primero = enfocables[0];
    const ultimo = enfocables[enfocables.length - 1];
    const activo = document.activeElement;
    if (!ventana.contains(activo)) { e.preventDefault(); primero.focus(); }
    else if (e.shiftKey && activo === primero) { e.preventDefault(); ultimo.focus(); }
    else if (!e.shiftKey && activo === ultimo) { e.preventDefault(); primero.focus(); }
});

// Notificación breve. El mixin se crea una sola vez y se reutiliza.
window.showToast = function(msg, icon = 'success') {
    if (!window.Swal) return;
    if (!_toastMixin) {
        _toastMixin = window.Swal.mixin({
            toast: true,
            position: 'top-end',
            showConfirmButton: false,
            timer: 3000,
            timerProgressBar: true,
            didOpen: t => {
                t.onmouseenter = window.Swal.stopTimer;
                t.onmouseleave = window.Swal.resumeTimer;
            }
        });
    }
    // Sin diálogo de confirmación abierto se muestra de inmediato.
    if (window.confirmacionPendiente) uiEsperarConfirmacion().then(() => _toastMixin.fire({ icon, titleText: msg }));
    else _toastMixin.fire({ icon, titleText: msg });
};

// Pide un motivo obligatorio. Devuelve Promise<string|null> (null si se cancela).
// options: lista de motivos sugeridos; se ofrecen en un select más "Otro", que abre un textarea.
window.askReason = async function(title, { suggested = '', label = 'Motivo', confirmText = 'Confirmar', options = null } = {}) {
    if (window.confirmacionPendiente) await uiEsperarConfirmacion();
    const validator = v => {
        if (!v || !String(v).trim()) return 'Escribe un motivo para continuar.';
        return String(v).trim().length > window.MAX_MOTIVO ? window.MENSAJE_MOTIVO_LARGO : undefined;
    };
    const etiqueta = `${label} · máximo ${window.MAX_MOTIVO} caracteres`;

    if (!window.Swal) {
        const v = window.prompt(title + '\n\n' + etiqueta, suggested);
        if (!v || !v.trim()) return null;
        const error = validator(v);
        if (error) { window.alert(error); return null; }
        return v.trim();
    }

    const textarea = async () => {
        const r = await window.Swal.fire({
            titleText: title,
            input: 'textarea',
            inputLabel: etiqueta,
            inputValue: suggested,
            inputAttributes: { maxlength: String(window.MAX_MOTIVO) },
            showCancelButton: true,
            confirmButtonText: confirmText,
            cancelButtonText: 'Cancelar',
            confirmButtonColor: UI_COLOR_CONFIRM,
            inputValidator: validator
        });
        return r && r.isConfirmed && r.value && String(r.value).trim() ? String(r.value).trim() : null;
    };

    if (!Array.isArray(options) || !options.length) return textarea();

    const inputOptions = {};
    [...options, UI_OTRO].forEach(o => { inputOptions[o] = o; });
    const r = await window.Swal.fire({
        titleText: title,
        input: 'select',
        inputLabel: label,
        inputOptions,
        inputPlaceholder: 'Selecciona un motivo',
        showCancelButton: true,
        confirmButtonText: confirmText,
        cancelButtonText: 'Cancelar',
        confirmButtonColor: UI_COLOR_CONFIRM,
        inputValidator: validator
    });
    if (!r || !r.isConfirmed) return null;
    if (r.value === UI_OTRO) return textarea();
    return r.value && String(r.value).trim() ? String(r.value).trim() : null;
};
