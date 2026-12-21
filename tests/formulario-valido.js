/* Formulario oficial válido, archivos de ejemplo y llenado del modal para las pruebas. */
'use strict';

// formularioDe(apartado, toneladas): los envases suman exactamente las toneladas pedidas (enteras).
function formularioDe(modulo, tm = 1, cambios = {}) {
    const conSustancia = String(modulo) !== '3';
    return {
        personaAutorizada: 'Ana Prueba', dniAutorizada: '0801-1990-12345',
        sustancia: conSustancia ? {
            tipo: 'pura', codigoAshrae: 'R-134a', nombreQuimico: 'Tetrafluoroetano', nombreComercial: 'R-134a',
            tipoUso: 'Refrigeración', fabricante: 'Fabricante X', paisFabricacion: 'China'
        } : null,
        envases: conSustancia ? [{ tipo: 'cilindro', descripcion: null, cantidad: tm * 100, pesoKg: 10 }] : null,
        paisProcedencia: 'Panamá',
        proveedor: { nombre: 'Proveedor X', direccion: 'Colón', correo: 'ventas@x.com', factura: 'F-1' },
        transporte: { medio: 'maritimo', puertoEmbarque: 'Colón' },
        ingreso: { aduanaIngreso: 'Puerto Cortés', aduanaAforo: 'La Mesa', almacenFiscal: null, agenciaAduanera: 'Agencia X', transitoInterno: false, destinoFinal: null },
        ...cambios
    };
}

const archivo = (bytes, nombre, tipo) => new File([Buffer.from(bytes)], nombre, { type: tipo });
const pdf = (nombre = 'factura.pdf', relleno = 10) => archivo('%PDF-1.7\n' + 'x'.repeat(relleno), nombre, 'application/pdf');

// Escribe en un campo y avisa del cambio, como lo hace una persona.
function escribir(document, id, valor) {
    const el = document.getElementById(id);
    if (!el) throw new Error('No existe el campo ' + id);
    el.value = valor;
    ['input', 'change'].forEach(t => el.dispatchEvent(new document.defaultView.Event(t, { bubbles: true })));
}

const ponerArchivos = (document, id, archivos) => Object.defineProperty(document.getElementById(id), 'files', { value: archivos, configurable: true });

// Llena el modal ya abierto con datos válidos. En los apartados 1 y 2: 25 cilindros de 13.62 kg = 0.3405 TM.
function llenarModal(document, modulo) {
    const valores = {
        modal_persona: 'Ana Prueba', modal_dni: '0801-1990-12345', modal_pais_procedencia: 'Panamá', modal_proveedor: 'Proveedor X',
        modal_proveedor_direccion: 'Colón', modal_proveedor_correo: 'ventas@x.com', modal_factura: 'F-1', modal_medio: 'maritimo', modal_puerto: 'Colón',
        modal_aduana_ingreso: 'Puerto Cortés', modal_aduana_aforo: 'La Mesa', modal_agencia: 'Agencia X', modal_transito: 'no'
    };
    if (String(modulo) === '3') {
        Object.assign(valores, { modal_product_desc: 'Minisplit', modal_brand: 'LG', modal_origin: 'Corea', modal_qty: '2' });
    } else {
        Object.assign(valores, {
            modal_sus_tipo: 'pura', modal_nombre_quimico: 'Químico', modal_tipo_uso: 'Refrigeración', modal_fabricante: 'Fabricante X',
            modal_pais_fabricacion: 'China', modal_env_1_tipo: 'cilindro', modal_env_1_cantidad: '25', modal_env_1_peso: '13.62'
        });
    }
    Object.entries(valores).forEach(([id, v]) => escribir(document, id, v));
    ponerArchivos(document, 'modal_doc_factura', [pdf('factura.pdf')]);
    ponerArchivos(document, 'modal_doc_ficha', [pdf('ficha.pdf')]);
}

module.exports = { formularioDe, archivo, pdf, escribir, ponerArchivos, llenarModal };
