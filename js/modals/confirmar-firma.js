/* Diálogo para confirmar una firma con el código del segundo factor (modo conectado).
   Lo usa el cliente de la API (js/datos/cliente.js) cuando el servidor pide confirmar antes de firmar.
   El código se confirma con el servidor dentro del propio diálogo (preConfirm): si es incorrecto, el diálogo sigue
   abierto con el mensaje de la API. Devuelve { confirmado: true } o null si la persona cancela.
   No guarda el código en ningún lado. */

(function() {
    // Un solo diálogo a la vez: quien lo pida mientras está abierto recibe la misma respuesta.
    // window.confirmacionPendiente lo ven los avisos de js/core/ui.js para esperar a que cierre.
    let pendiente = null;

    // SweetAlert2 interpreta como HTML el texto de showValidationMessage: el mensaje se pone como texto.
    function mostrarMensaje(mensaje) {
        const texto = String(mensaje || 'No se pudo confirmar el código.');
        if (typeof window.Swal.getValidationMessage === 'function') {
            window.Swal.showValidationMessage('');
            const caja = window.Swal.getValidationMessage();
            if (caja) { caja.textContent = texto; return; }
        }
        window.Swal.showValidationMessage(window.escapeHtml(texto));
    }

    async function confirmarConServidor(valor) {
        const codigo = String(valor === undefined || valor === null ? '' : valor).replace(/\s+/g, '');
        const r = await window.clienteApi.pedir('POST', '/auth/confirmar', { codigoTotp: codigo });
        if (r.ok) return true;
        // 401: la sesión terminó y ya se mostró la pantalla de entrar; el diálogo se cierra.
        if (r.estado === 401) { if (typeof window.Swal.close === 'function') window.Swal.close(); return false; }
        mostrarMensaje(r.error);
        return false;
    }

    async function abrir() {
        const resultado = await window.Swal.fire({
            title: 'Confirma con tu código',
            text: 'Escribe el código de 6 dígitos de tu aplicación de autenticación. La confirmación dura 5 minutos.',
            input: 'text',
            inputAttributes: { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' },
            showCancelButton: true,
            confirmButtonText: 'Confirmar',
            cancelButtonText: 'Cancelar',
            inputValidator: v => /^\d{6}$/.test(String(v).replace(/\s+/g, '')) ? null : 'Escribe los 6 dígitos.',
            showLoaderOnConfirm: true,
            preConfirm: confirmarConServidor
        });
        return resultado && resultado.isConfirmed && resultado.value === true ? { confirmado: true } : null;
    }

    window.pedirCodigoConfirmacion = function() {
        if (!window.Swal) return Promise.resolve(null);
        if (pendiente) return pendiente;
        const p = abrir().finally(() => {
            if (pendiente === p) { pendiente = null; window.confirmacionPendiente = null; }
        });
        pendiente = p;
        window.confirmacionPendiente = p;
        return p;
    };
})();
