/* Dibuja un código QR sobre un <canvas> con qrcode-generator (vendor/qrcode-generator).
   Solo pinta rectángulos en el canvas: sin estilos en línea, sin eval y sin imágenes data:. */
'use strict';

// Nivel de corrección 'L' (igual que antes). Devuelve true si dibujó.
window.dibujarQr = function(canvas, texto, tamano) {
    if (!canvas || typeof window.qrcode !== 'function' || !canvas.getContext) return false;
    const lado = Number(tamano) || 180;
    const qr = window.qrcode(0, 'L');
    qr.addData(String(texto));
    qr.make();
    const modulos = qr.getModuleCount();
    const margen = 4;
    const celda = Math.max(1, Math.floor(lado / (modulos + margen * 2)));
    const total = celda * (modulos + margen * 2);
    canvas.width = total;
    canvas.height = total;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, total, total);
    ctx.fillStyle = '#000000';
    for (let f = 0; f < modulos; f++) {
        for (let c = 0; c < modulos; c++) {
            if (qr.isDark(f, c)) ctx.fillRect((c + margen) * celda, (f + margen) * celda, celda, celda);
        }
    }
    return true;
};
