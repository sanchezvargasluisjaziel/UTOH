// Solo se usa para regenerar src/db/semillas/catalogo.json a partir de los archivos del
// frontend (js/data/substances-catalog.js y js/data/pcg-honduras.js). El backend en
// ejecución nunca importa nada fuera de backend/: lee el JSON ya versionado.
//
// Uso (desde backend/): node scripts/extraer-catalogo.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const datos = new URL('../../js/data/', import.meta.url);
const destino = new URL('../src/db/semillas/catalogo.json', import.meta.url);

// Los archivos del frontend asignan a window.*; se evalúan aislados con un window vacío.
const contexto = vm.createContext({ window: {} });
for (const archivo of ['substances-catalog.js', 'pcg-honduras.js']) {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  vm.runInContext(readFileSync(new URL(archivo, datos), 'utf8'), contexto, { filename: fileURLToPath(new URL(archivo, datos)) });
}

const sustancias = contexto.window.OFFICIAL_UTOH_SUBSTANCES;
const pcgPorId = contexto.window.OFFICIAL_PCG;
if (!Array.isArray(sustancias) || typeof pcgPorId !== 'object') {
  throw new Error('No se encontraron OFFICIAL_UTOH_SUBSTANCES u OFFICIAL_PCG en los archivos del frontend.');
}

const catalogo = sustancias.map((s) => {
  const p = pcgPorId[s.id];
  return {
    nombre: s.name,
    fraccion: s.tariff,
    apartado: s.module,
    pcg: p && typeof p.gwp === 'number' ? p.gwp : null,
    pcg_confirmado: Boolean(p) && p.pending === false && typeof p.gwp === 'number',
    pcg_nota: p && p.note ? p.note : null,
    refrigerante: s.refrigerant ?? null,
    tipo: s.kind ?? null,
  };
});

// eslint-disable-next-line security/detect-non-literal-fs-filename
writeFileSync(destino, `${JSON.stringify(catalogo, null, 2)}\n`);
console.log(`Catálogo escrito: ${catalogo.length} sustancias y equipos.`);
