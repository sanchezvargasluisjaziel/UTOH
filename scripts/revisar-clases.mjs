// Revisa que cada clase usada en los HTML y en js/**/*.js exista en css/app.css
// (o en css/styles.css). Las clases armadas con `${...}` se resuelven con safelist.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');

function archivosJs(dir) {
    const salida = [];
    for (const nombre of readdirSync(dir)) {
        const ruta = join(dir, nombre);
        if (statSync(ruta).isDirectory()) salida.push(...archivosJs(ruta));
        else if (nombre.endsWith('.js')) salida.push(ruta);
    }
    return salida;
}

function selectoresDe(css) {
    const clases = new Set();
    for (const m of css.matchAll(/[.]((?:[\\].|[A-Za-z0-9_-])+)/g)) {
        clases.add(m[1].replace(/[\\](.)/g, '$1'));
    }
    return clases;
}

function clasesUsadas(texto) {
    const usadas = new Set();
    const agrega = (cadena) => {
        for (const t of cadena.split(/\s+/)) if (t) usadas.add(t);
    };
    for (const m of texto.matchAll(/\bclass=[\\]?(["'])([^"'\\]*)[\\]?\1/g)) agrega(m[2]);
    for (const m of texto.matchAll(/\bclassName\s*=\s*(["'`])([^"'`]*)\1/g)) agrega(m[2]);
    for (const m of texto.matchAll(/classList\.(?:add|remove|toggle)\(([^)]*)\)/g)) {
        // En toggle el segundo argumento es una condición, no una clase.
        const primera = m[1].match(/^\s*(["'`])([^"'`]*)\1/);
        if (primera) agrega(primera[2]);
    }
    return usadas;
}

// Clases que solo sirven de gancho para el JavaScript y no llevan estilo.
const GANCHOS = new Set(['nav-head']);

export function clasesFaltantes() {
    const css = readFileSync(join(raiz, 'css', 'app.css'), 'utf8');
    const propias = selectoresDe(readFileSync(join(raiz, 'css', 'styles.css'), 'utf8'));
    const definidas = selectoresDe(css);
    const fuentes = [
        join(raiz, 'index.html'),
        join(raiz, 'verificar.html'),
        ...archivosJs(join(raiz, 'js')),
    ];
    const faltan = new Set();
    for (const f of fuentes) {
        for (const clase of clasesUsadas(readFileSync(f, 'utf8'))) {
            if (clase.includes('${') || clase.includes('{') || clase.includes('}')) continue;
            if (GANCHOS.has(clase) || propias.has(clase) || definidas.has(clase)) continue;
            faltan.add(clase);
        }
    }
    return [...faltan].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const faltan = clasesFaltantes();
    if (faltan.length) {
        console.error('Clases que faltan en css/app.css:\n' + faltan.join('\n'));
        process.exit(1);
    }
    console.log('Todas las clases usadas están en css/app.css');
}
