/* Componentes de interfaz: alertas, confirmaciones, motivos y notificaciones (toast) sobre SweetAlert2.
   Todo texto dinámico se pasa con `text:` y `titleText:` (nunca `html:` ni `title:`) para que no se interprete como HTML. */

const UI_COLOR_CONFIRM = '#4f46e5';
const UI_COLOR_DANGER = '#dc2626';
const UI_OTRO = 'Otro';

let _toastMixin = null;

// Aviso informativo con un solo botón. Devuelve Promise<void>.
window.customAlert = function(title, message, icon = 'info', customClass) {
    if (!window.Swal) {
        window.alert(title + '\n\n' + message);
        return Promise.resolve();
    }
    return window.Swal.fire({
        titleText: title,
        text: message,
        icon,
        confirmButtonText: 'Entendido',
        confirmButtonColor: UI_COLOR_CONFIRM,
        ...(customClass ? { customClass } : {})
    }).then(() => undefined);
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
    return window.Swal.fire({
        titleText: title,
        text: message,
        icon: opts.icon || 'warning',
        showCancelButton: true,
        confirmButtonText: opts.confirmText || 'Confirmar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: opts.danger ? UI_COLOR_DANGER : UI_COLOR_CONFIRM,
        reverseButtons: true
    }).then(r => finish(!!(r && r.isConfirmed)));
};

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
    _toastMixin.fire({ icon, titleText: msg });
};

// Pide un motivo obligatorio. Devuelve Promise<string|null> (null si se cancela).
// options: lista de motivos sugeridos; se ofrecen en un select más "Otro", que abre un textarea.
window.askReason = async function(title, { suggested = '', label = 'Motivo', confirmText = 'Confirmar', options = null } = {}) {
    const validator = v => (!v || !String(v).trim() ? 'Escribe un motivo para continuar.' : undefined);

    if (!window.Swal) {
        const v = window.prompt(title + '\n\n' + label, suggested);
        return v && v.trim() ? v.trim() : null;
    }

    const textarea = async () => {
        const r = await window.Swal.fire({
            titleText: title,
            input: 'textarea',
            inputLabel: label,
            inputValue: suggested,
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
