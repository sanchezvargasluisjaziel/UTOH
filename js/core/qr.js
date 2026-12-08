/* Dibuja un código QR sobre un <canvas> con qrcode-generator (vendor/qrcode-generator).
   Solo pinta rectángulos en el canvas: sin estilos en línea, sin eval y sin imágenes data:. */
'use strict';

// Nivel de corrección 'L' (igual que antes). El canvas queda exactamente del tamaño pedido: las celdas
// se reparten con medidas no enteras y cada borde se redondea, para que no queden huecos.
// Devuelve true si dibujó; false si falta algo o si el texto no cabe en un QR.
window.dibujarQr = function(canvas, texto, tamano) {
    if (!canvas || typeof window.qrcode !== 'function' || !canvas.getContext) return false;
    const lado = Math.max(1, Math.round(Number(tamano) || 180));
    let qr;
    try {
        qr = window.qrcode(0, 'L');
        qr.addData(String(texto));
        qr.make();
    } catch (err) {
        return false;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const modulos = qr.getModuleCount();
    const margen = 4;
    const celda = lado / (modulos + margen * 2);
    const borde = n => Math.round(n * celda);
    canvas.width = lado;
    canvas.height = lado;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, lado, lado);
    ctx.fillStyle = '#000000';
    for (let f = 0; f < modulos; f++) {
        for (let c = 0; c < modulos; c++) {
            if (!qr.isDark(f, c)) continue;
            const x = borde(c + margen);
            const y = borde(f + margen);
            ctx.fillRect(x, y, borde(c + margen + 1) - x, borde(f + margen + 1) - y);
        }
    }
    return true;
};
