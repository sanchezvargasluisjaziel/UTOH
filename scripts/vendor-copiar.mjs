// Copia desde node_modules los archivos de terceros que el sitio sirve desde vendor/.
// GitHub Pages no compila nada: lo copiado se versiona en el repositorio.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...r) => join(raiz, 'node_modules', ...r);
const vendor = (...r) => join(raiz, 'vendor', ...r);

const copias = [
    [nm('qrcode-generator', 'dist', 'qrcode.js'), vendor('qrcode-generator', 'qrcode.js')],
    [nm('sweetalert2', 'dist', 'sweetalert2.min.js'), vendor('sweetalert2', 'sweetalert2.min.js')],
    [nm('sweetalert2', 'dist', 'sweetalert2.min.css'), vendor('sweetalert2', 'sweetalert2.min.css')],
    [nm('sweetalert2', 'LICENSE'), vendor('sweetalert2', 'LICENSE')],
    [nm('xlsx', 'dist', 'xlsx.full.min.js'), vendor('xlsx', 'xlsx.full.min.js')],
    [nm('xlsx', 'LICENSE'), vendor('xlsx', 'LICENSE')],
    [nm('@fontsource', 'inter', 'LICENSE'), vendor('fuentes', 'LICENSE')],
];
for (const subconjunto of ['latin', 'latin-ext']) {
    for (const peso of [300, 400, 500, 600, 700, 800]) {
        const nombre = `inter-${subconjunto}-${peso}-normal.woff2`;
        copias.push([nm('@fontsource', 'inter', 'files', nombre), vendor('fuentes', nombre)]);
    }
}

// qrcode-generator no trae archivo de licencia: se versiona el texto MIT que declara su encabezado.
const LICENCIA_QR = `MIT License

Copyright (c) 2009 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
mkdirSync(vendor('qrcode-generator'), { recursive: true });
writeFileSync(vendor('qrcode-generator', 'LICENSE'), LICENCIA_QR);

for (const [origen, destino] of copias) {
    mkdirSync(dirname(destino), { recursive: true });
    copyFileSync(origen, destino);
}
console.log(`vendor: ${copias.length + 1} archivos copiados`);
