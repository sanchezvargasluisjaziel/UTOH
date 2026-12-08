// Revisa `npm audit` (solo producción) y deja pasar únicamente las alertas que están en la lista de
// excepciones de abajo, cada una con su motivo y una fecha de vencimiento. Una alerta que no esté
// en la lista, o cuya excepción ya venció, hace fallar el paso.
//
//   npm run seguridad            (lo corre como uno de sus pasos)
//   npx tsx scripts/auditoria-dependencias.ts
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export interface Excepcion {
  /** Identificador de la alerta (GHSA-…), tal como aparece en su URL de npm audit. */
  id: string;
  /** Paquete afectado. */
  paquete: string;
  motivo: string;
  /** Último día (AAAA-MM-DD, UTC) en que la excepción sigue vigente. */
  vence: string;
}

// Las dos alertas vienen de exceljs 4.4.0, que fija archiver 5 y unzipper 0.10. Subir esas
// dependencias rompe exceljs: archiver 7 y 8 ya no aceptan sus flujos (WorkbookWriter falla) y
// unzipper 0.11 en adelante rompe WorkbookReader. La API solo escribe libros con
// Workbook.xlsx.writeBuffer (src/modulos/consultas/excel.ts): nunca lee archivos .xlsx.
export const EXCEPCIONES: readonly Excepcion[] = [
  {
    id: 'GHSA-2756-j7rr-9464',
    paquete: 'unzipper',
    motivo:
      'No alcanzable: exceljs solo usa unzipper.Parse en WorkbookReader (lectura en flujo), que esta API no usa; el Zip Slip está en la extracción a disco, que exceljs nunca llama.',
    vence: '2027-06-30',
  },
  {
    id: 'GHSA-c6wh-w8c3-cv3g',
    paquete: 'glob',
    motivo:
      'No alcanzable: glob solo lo usan archiver.glob y archiver.directory, y la API solo escribe libros con writeBuffer, que usa archiver.append.',
    vence: '2027-06-30',
  },
];

interface Via {
  source?: number;
  name?: string;
  url?: string;
  severity?: string;
  title?: string;
}

export interface SalidaAudit {
  vulnerabilities?: Record<string, { via?: (string | Via)[] }>;
  error?: unknown;
}

export interface Veredicto {
  fallos: string[];
  aceptadas: string[];
}

// Las mismas severidades que fallaban con --audit-level=moderate.
const SEVERIDADES = new Set(['moderate', 'high', 'critical']);

/** Hoy en UTC como AAAA-MM-DD. */
const dia = (fecha: Date): string => fecha.toISOString().slice(0, 10);

/**
 * Cada alerta de severidad moderada o mayor (las entradas `via` que son objetos; las demás solo
 * dicen "depende de un paquete vulnerable") debe estar en la lista y vigente.
 */
export function evaluar(auditoria: SalidaAudit, excepciones: readonly Excepcion[], ahora: Date): Veredicto {
  const fallos: string[] = [];
  const aceptadas: string[] = [];
  if (auditoria.error !== undefined || auditoria.vulnerabilities === undefined) {
    return { fallos: ['npm audit no devolvió un resultado válido (¿sin red?).'], aceptadas };
  }
  const hoy = dia(ahora);
  const vistas = new Set<string>();
  for (const v of Object.values(auditoria.vulnerabilities)) {
    for (const via of v.via ?? []) {
      if (typeof via === 'string' || via.url === undefined || !SEVERIDADES.has(via.severity ?? '')) continue;
      const id = via.url.split('/').pop() ?? via.url;
      if (vistas.has(id)) continue;
      vistas.add(id);
      const nombre = `${id} (${via.name ?? '?'}, ${via.severity ?? '?'}): ${via.title ?? ''}`;
      const excepcion = excepciones.find((e) => e.id === id && e.paquete === via.name);
      if (excepcion === undefined) fallos.push(`Alerta sin excepción: ${nombre}`);
      else if (excepcion.vence < hoy) fallos.push(`La excepción venció el ${excepcion.vence}: ${nombre}`);
      else aceptadas.push(`${nombre}. ${excepcion.motivo} (vence ${excepcion.vence})`);
    }
  }
  return { fallos, aceptadas };
}

function main(): number {
  const r = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    // En Windows npm es un .cmd; los argumentos son literales de este archivo.
    shell: process.platform === 'win32',
  });
  let auditoria: SalidaAudit;
  try {
    auditoria = JSON.parse(r.stdout) as SalidaAudit;
  } catch {
    console.error('No se pudo leer la salida de npm audit.');
    return 1;
  }
  const { fallos, aceptadas } = evaluar(auditoria, EXCEPCIONES, new Date());
  for (const a of aceptadas) console.log(`ACEPTADA  ${a}`);
  for (const f of fallos) console.error(`FALLO     ${f}`);
  if (fallos.length === 0) console.log('npm audit: sin alertas fuera de la lista de excepciones.');
  return fallos.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
