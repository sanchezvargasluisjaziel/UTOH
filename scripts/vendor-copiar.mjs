// Copia desde node_modules los archivos de terceros que el sitio sirve desde vendor/.
// GitHub Pages no compila nada: lo copiado se versiona en el repositorio.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...r) => join(raiz, 'node_modules', ...r);
const vendor = (...r) => join(raiz, 'vendor', ...r);

const copias = [
    [nm('qrious', 'dist', 'qrious.min.js'), vendor('qrious', 'qrious.min.js')],
    [nm('qrious', 'LICENSE.md'), vendor('qrious', 'LICENSE')],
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

for (const [origen, destino] of copias) {
    mkdirSync(dirname(destino), { recursive: true });
    copyFileSync(origen, destino);
}
console.log(`vendor: ${copias.length} archivos copiados`);
