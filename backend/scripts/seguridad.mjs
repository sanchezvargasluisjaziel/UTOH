// Corre las revisiones de seguridad en orden y sin abortar al primer fallo.
// Termina con código distinto de 0 si cualquier paso falla e imprime un resumen por paso.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// gitleaks revisa todo el repositorio (la carpeta que contiene backend/): su historial y el árbol
// de trabajo, que incluye lo que aún no se ha confirmado.
const repo = resolve(backend, '..');

// Imágenes fijadas por etiqueta exacta y huella: nunca "latest".
const GITLEAKS = 'zricethezav/gitleaks:v8.30.0@sha256:691af3c7c5a48b16f187ce3446d5f194838f91238f27270ed36eef6359a574d9';
const SEMGREP = 'semgrep/semgrep:1.140.0@sha256:4372a1de903521f9f10f877b6caf15d150d17e1ca592582682c8d02b77cbd4f6';

// En Windows npm y npx son archivos .cmd y Node no los lanza sin shell. Solo esos pasos usan
// shell, y sus argumentos son literales fijos de este archivo (nunca entrada externa).
const windows = process.platform === 'win32';

/**
 * Copia a una carpeta temporal, fuera del repositorio, solo los archivos que git ve: los
 * confirmados y los nuevos que no están ignorados. Así el contenedor de gitleaks nunca recibe
 * .env, secretos/, node_modules/, .superpowers/ ni .serena/ (todos ignorados por git).
 */
function copiarArbolVisible() {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git ls-files falló');
  const destino = mkdtempSync(join(tmpdir(), 'utoh-gitleaks-'));
  for (const relativa of r.stdout.split('\0').filter((x) => x !== '')) {
    const origen = join(repo, relativa);
    // Un archivo confirmado pero borrado del árbol no existe: no hay nada que revisar.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- rutas que lista git
    if (!existsSync(origen)) continue;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- rutas que lista git
    mkdirSync(dirname(join(destino, relativa)), { recursive: true });
    cpSync(origen, join(destino, relativa));
  }
  return destino;
}

const pasos = [
  {
    // Falla con cualquier alerta de producción de severidad moderada o mayor que no esté en la lista
    // de excepciones de scripts/auditoria-dependencias.ts (con motivo y fecha de vencimiento).
    nombre: 'npm audit (dependencias de producción)',
    comando: 'npx',
    shell: windows,
    args: ['tsx', 'scripts/auditoria-dependencias.ts'],
  },
  {
    nombre: 'gitleaks (historial del repositorio)',
    comando: 'docker',
    // Solo lectura y sin red: gitleaks no necesita ninguna de las dos.
    args: ['run', '--rm', '--network', 'none', '-v', `${repo}:/repo:ro`, GITLEAKS,
      'detect', '--source', '/repo', '--no-banner', '--redact'],
  },
  {
    nombre: 'gitleaks (árbol de trabajo, sin lo ignorado por git)',
    comando: 'docker',
    preparar: () => {
      const copia = copiarArbolVisible();
      return {
        args: ['run', '--rm', '--network', 'none', '-v', `${copia}:/arbol:ro`, GITLEAKS,
          'dir', '/arbol', '--no-banner', '--redact', '--gitleaks-ignore-path', '/arbol/.gitleaksignore'],
        limpiar: () => rmSync(copia, { recursive: true, force: true }),
      };
    },
  },
  {
    nombre: 'semgrep (typescript, nodejs, secrets)',
    comando: 'docker',
    // El código se monta de solo lectura; semgrep necesita red para bajar las reglas p/*.
    args: [
      'run', '--rm', '-v', `${backend}:/src:ro`, SEMGREP,
      'semgrep', 'scan', '--config', 'p/typescript', '--config', 'p/nodejs', '--config', 'p/secrets',
      '--error', '--metrics=off',
    ],
  },
  { nombre: 'eslint', comando: 'npx', args: ['eslint', '.'], shell: windows },
  { nombre: 'tsc --noEmit', comando: 'npx', args: ['tsc', '--noEmit'], shell: windows },
];

const resultados = [];
for (const [i, paso] of pasos.entries()) {
  console.log(`\n=== [${i + 1}/${pasos.length}] ${paso.nombre} ===`);
  let args = paso.args;
  let limpiar = () => {};
  try {
    if (paso.preparar) ({ args, limpiar } = paso.preparar());
    const r = spawnSync(paso.comando, args, { cwd: backend, stdio: 'inherit', shell: paso.shell ?? false });
    // Si el proceso no pudo arrancar (por ejemplo, sin docker) status es null: cuenta como fallo.
    if (r.error) console.error(`No se pudo ejecutar ${paso.comando}: ${r.error.message}`);
    resultados.push({ nombre: paso.nombre, codigo: r.status ?? 1 });
  } catch (error) {
    console.error(`El paso falló antes de correr: ${error instanceof Error ? error.message : String(error)}`);
    resultados.push({ nombre: paso.nombre, codigo: 1 });
  } finally {
    limpiar();
  }
}

console.log('\n=== Resumen ===');
for (const { nombre, codigo } of resultados) {
  console.log(`${codigo === 0 ? 'OK     ' : 'FALLO  '} ${nombre} (código ${codigo})`);
}
const fallidos = resultados.filter((r) => r.codigo !== 0).length;
console.log(fallidos === 0 ? '\nTodos los pasos pasaron.' : `\n${fallidos} paso(s) fallaron.`);
process.exit(fallidos === 0 ? 0 : 1);
