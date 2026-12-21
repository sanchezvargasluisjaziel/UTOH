// Formulario oficial de solicitud de importación (docs/superpowers/specs/2026-12-20-formulario-importacion-design.md).
// Reglas puras, con los mismos mensajes y el mismo orden que js/core/formulario-importacion.js. Las
// comparten la API (solicitarImportacion) y la importación de respaldos (src/respaldo/validar.ts).

export const TIPOS_SUSTANCIA = ['pura', 'mezcla'] as const;
export const TIPOS_ENVASE = ['lata', 'cilindro', 'barril', 'otro'] as const;
export const MEDIOS_TRANSPORTE = ['maritimo', 'terrestre', 'aereo'] as const;

export interface Envase {
  tipo: (typeof TIPOS_ENVASE)[number];
  descripcion: string | null;
  cantidad: number;
  pesoKg: number;
}

/** Lo que se guarda como jsonb: el formulario sin los datos de la persona autorizada. */
export interface FormularioPublico {
  sustancia: null | {
    tipo: (typeof TIPOS_SUSTANCIA)[number];
    codigoAshrae: string;
    nombreQuimico: string;
    nombreComercial: string;
    tipoUso: string;
    fabricante: string;
    paisFabricacion: string;
  };
  envases: Envase[] | null;
  paisProcedencia: string;
  proveedor: { nombre: string; direccion: string; correo: string; factura: string };
  transporte: { medio: (typeof MEDIOS_TRANSPORTE)[number]; puertoEmbarque: string };
  ingreso: {
    aduanaIngreso: string;
    aduanaAforo: string;
    almacenFiscal: string | null;
    agenciaAduanera: string;
    transitoInterno: boolean;
    destinoFinal: string | null;
  };
}

/** Los datos personales van en columnas cifradas aparte. */
export interface PersonaAutorizada {
  personaAutorizada: string;
  dniAutorizada: string;
}

export interface FormularioValidado {
  persona: PersonaAutorizada;
  publico: FormularioPublico;
  /** Toneladas que suman los envases; null en el apartado 3, que no lleva envases. */
  totalTm: number | null;
}

const MAX_ENVASES = 10;
const FORMA_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FORMA_DNI = /^[0-9A-Za-z-]{5,20}$/;
const MENSAJE_CANTIDAD = 'La cantidad no coincide con los envases capturados.';
const TOLERANCIA_TM = 1e-6;

class ErrorFormulario extends Error {}

const falta = (etiqueta: string): ErrorFormulario => new ErrorFormulario(`Falta: ${etiqueta}.`);
const noValido = (etiqueta: string): ErrorFormulario => new ErrorFormulario(`${etiqueta} no es válido.`);

const objeto = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Texto sin espacios en los extremos; '' si no llegó. */
function limpio(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  return typeof v === 'number' ? String(v) : '';
}

/** Ni el carácter nulo ni un sustituto suelto (medio emoji) caben en un jsonb. */
const guardable = (t: string): boolean => !t.includes('\0') && !/\p{Cs}/u.test(t);

function texto(v: unknown, etiqueta: string, max: number): string {
  const t = limpio(v);
  if (t === '') throw falta(etiqueta);
  if (t.length > max || !guardable(t)) throw noValido(etiqueta);
  return t;
}

function opcion<T extends string>(v: unknown, etiqueta: string, opciones: readonly T[]): T {
  const t = limpio(v);
  if (t === '') throw falta(etiqueta);
  const elegida = opciones.find((o) => o === t);
  if (elegida === undefined) throw noValido(etiqueta);
  return elegida;
}

/** Un número, o una cadena numérica como la que manda un campo de texto. */
function numero(v: unknown, etiqueta: string, cumple: (n: number) => boolean): number {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) throw falta(etiqueta);
  const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || !cumple(n)) throw noValido(etiqueta);
  return n;
}

const centesimas = (pesoKg: number): number => Math.round(pesoKg * 100);

function envase(v: unknown): Envase {
  const e = objeto(v);
  const tipo = opcion(e['tipo'], 'Tipo de envase', TIPOS_ENVASE);
  const descripcion = tipo === 'otro' ? texto(e['descripcion'], 'Descripción del envase', 100) : null;
  const cantidad = numero(e['cantidad'], 'Cantidad de envases', (n) => Number.isInteger(n) && n >= 1 && n <= 1_000_000);
  const peso = numero(e['pesoKg'], 'Peso neto por envase', (n) => n <= 100_000 && centesimas(n) > 0 && Math.abs(centesimas(n) / 100 - n) < 1e-9);
  // Se guarda el peso a la centésima: lo mismo con lo que se calcula el total.
  return { tipo, descripcion, cantidad, pesoKg: centesimas(peso) / 100 };
}

/**
 * Toneladas de los envases. Se suman centésimas de kg como enteros (el máximo, 10 renglones de
 * 1,000,000 × 100,000 kg, cabe exacto en un number) y se divide una sola vez: 25 × 13.62 kg da
 * exactamente 0.3405.
 */
export function totalTm(envases: readonly Pick<Envase, 'cantidad' | 'pesoKg'>[]): number {
  return envases.reduce((suma, e) => suma + e.cantidad * centesimas(e.pesoKg), 0) / 100_000;
}

function validar(entrada: unknown, apartado: string): FormularioValidado {
  const f = objeto(entrada);
  const personaAutorizada = texto(f['personaAutorizada'], 'Nombre de la persona autorizada', 150);
  const dniAutorizada = texto(f['dniAutorizada'], 'DNI de la persona autorizada', 20);
  if (!FORMA_DNI.test(dniAutorizada)) throw noValido('DNI de la persona autorizada');

  // En el apartado 3 no hay sustancia ni envases: si llegan, se ignoran (como los campos de equipo en los otros).
  let sustancia: FormularioPublico['sustancia'] = null;
  let envases: Envase[] | null = null;
  if (apartado !== '3') {
    const s = objeto(f['sustancia']);
    sustancia = {
      tipo: opcion(s['tipo'], 'Tipo de sustancia', TIPOS_SUSTANCIA),
      codigoAshrae: texto(s['codigoAshrae'], 'Código ASHRAE', 50),
      nombreQuimico: texto(s['nombreQuimico'], 'Nombre químico', 150),
      nombreComercial: texto(s['nombreComercial'], 'Nombre comercial', 150),
      tipoUso: texto(s['tipoUso'], 'Tipo de uso', 100),
      fabricante: texto(s['fabricante'], 'Fabricante', 150),
      paisFabricacion: texto(s['paisFabricacion'], 'País de fabricación', 100),
    };
    const renglones: unknown[] = Array.isArray(f['envases']) ? f['envases'] : [];
    if (renglones.length === 0) throw falta('Presentación (envases)');
    if (renglones.length > MAX_ENVASES) throw noValido('Presentación (envases)');
    envases = renglones.map(envase);
  }

  const paisProcedencia = texto(f['paisProcedencia'], 'País de procedencia', 100);
  const p = objeto(f['proveedor']);
  const nombreProveedor = texto(p['nombre'], 'Proveedor', 150);
  const direccion = texto(p['direccion'], 'Dirección del proveedor', 300);
  const correo = texto(p['correo'], 'Correo del proveedor', 150);
  if (!FORMA_CORREO.test(correo)) throw noValido('Correo del proveedor');
  const factura = texto(p['factura'], 'Número de factura', 100);
  const t = objeto(f['transporte']);
  const medio = opcion(t['medio'], 'Medio de transporte', MEDIOS_TRANSPORTE);
  const puertoEmbarque = texto(t['puertoEmbarque'], 'Puerto de embarque', 150);
  const i = objeto(f['ingreso']);
  const aduanaIngreso = texto(i['aduanaIngreso'], 'Aduana de ingreso', 150);
  const aduanaAforo = texto(i['aduanaAforo'], 'Aduana de aforo', 150);
  const almacenFiscal = limpio(i['almacenFiscal']) === '' ? null : texto(i['almacenFiscal'], 'Almacén fiscal', 150);
  const agenciaAduanera = texto(i['agenciaAduanera'], 'Agencia aduanera', 150);
  const transitoInterno = i['transitoInterno'];
  if (transitoInterno === undefined || transitoInterno === null) throw falta('Tránsito interno');
  if (typeof transitoInterno !== 'boolean') throw noValido('Tránsito interno');
  const destinoFinal = transitoInterno ? texto(i['destinoFinal'], 'Destino final', 200) : null;

  return {
    persona: { personaAutorizada, dniAutorizada },
    publico: {
      sustancia,
      envases,
      paisProcedencia,
      proveedor: { nombre: nombreProveedor, direccion, correo, factura },
      transporte: { medio, puertoEmbarque },
      ingreso: { aduanaIngreso, aduanaAforo, almacenFiscal, agenciaAduanera, transitoInterno, destinoFinal },
    },
    totalTm: envases === null ? null : totalTm(envases),
  };
}

export type ResultadoFormulario = { ok: true; formulario: FormularioValidado } | { ok: false; error: string };

/**
 * Valida el formulario completo y que la cantidad (TM) sea la que suman los envases. Un dato vacío da
 * "Falta: <etiqueta>." y uno incorrecto "<etiqueta> no es válido.", en el orden del diseño.
 */
export function validarFormulario(entrada: unknown, apartado: string, cantidad: number): ResultadoFormulario {
  try {
    const formulario = validar(entrada, apartado);
    if (formulario.totalTm !== null && !(Math.abs(formulario.totalTm - cantidad) <= TOLERANCIA_TM)) return { ok: false, error: MENSAJE_CANTIDAD };
    return { ok: true, formulario };
  } catch (error) {
    if (error instanceof ErrorFormulario) return { ok: false, error: error.message };
    throw error;
  }
}
