/* Diálogo para confirmar una firma con el código del segundo factor (modo conectado).
   Lo usa el cliente de la API (js/datos/cliente.js) cuando el servidor pide confirmar antes de firmar.
   Devuelve el código de 6 dígitos o null si la persona cancela. No guarda el código en ningún lado. */

window.pedirCodigoConfirmacion = async function() {
    if (!window.Swal) return null;
    const resultado = await window.Swal.fire({
        title: 'Confirma con tu código',
        text: 'Escribe el código de 6 dígitos de tu aplicación de autenticación. La confirmación dura 5 minutos.',
        input: 'text',
        inputAttributes: { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' },
        showCancelButton: true,
        confirmButtonText: 'Confirmar',
        cancelButtonText: 'Cancelar',
        inputValidator: v => /^\d{6}$/.test(String(v).replace(/\s+/g, '')) ? null : 'Escribe los 6 dígitos.'
    });
    if (!resultado || !resultado.isConfirmed) return null;
    return String(resultado.value === undefined || resultado.value === null ? '' : resultado.value).replace(/\s+/g, '');
};
