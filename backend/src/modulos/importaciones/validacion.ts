import { ErrorNegocio } from '../../http/errores.js';
import type { CuerpoSolicitud } from './esquemas.js';

// Reglas de validateImportData (js/core/validators.js:56-121), de validateEquipmentFields
// (js/services/requests.js:290-310) y de authorizationValidity (requests.js:270-281), con sus
// mismos mensajes y su mismo orden. Todo lo que no necesita la base vive aquí.

export const MAX_CANTIDAD = 10_000_000;

export const invalido = (mensaje: string): ErrorNegocio => new ErrorNegocio(mensaje, 400);
// Un mensaje de cuota es un conflicto con lo ya comprometido, no un dato mal escrito.
export const conflicto = (mensaje: string): ErrorNegocio => new ErrorNegocio(mensaje, 409);

const formatoTm = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
const formatoCo2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Toneladas, de 2 a 5 decimales (fmtTM, js/core/tco2.js): 1,234.50 y 0.3405. */
export const fmtNum = (n: number): string => formatoTm.format(n);
/** fmtCO2 (js/core/tco2.js:12) */
export const fmtCO2 = (n: number): string => `${formatoCo2.format(n)} TCO₂eq`;
/** El TCO₂eq se compara sin redondear: solo se quita el ruido de punto flotante (roundCO2, js/core/tco2.js). */
export const roundCO2 = (n: number): number => Number(n.toFixed(8));
/** Hacia arriba a 2 decimales: el mínimo que se puede capturar para cubrir un TCO₂eq ya comprometido. */
export const centesimasArriba = (n: number): number => Math.ceil(roundCO2(n) * 100 - 1e-6) / 100;
/** Toneladas a 5 decimales, la precisión de la columna cantidad (roundTM, js/core/tco2.js). */
export const round5 = (n: number): number => Number(n.toFixed(5));

/** Si el número está escrito con a lo sumo esos decimales, sin tolerancia: la base redondearía lo demás. */
export const admiteDecimales = (n: number, decimales: number): boolean => Number(n.toFixed(decimales)) === n;

/** isValidISODate (validators.js:59-65): AAAA-MM-DD real, de 2000 a 2100. */
export function esFechaIso(texto: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [a, m, d] = texto.split('-').map(Number) as [number, number, number];
  if (a < 2000 || a > 2100) return false;
  const f = new Date(Date.UTC(a, m - 1, d));
  return f.getUTCFullYear() === a && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/** calculateFiscalYear (helpers.js:4): el 1 de enero pertenece al año anterior. */
export function anioFiscalDe(fechaOrden: string): number {
  const [a, m, d] = fechaOrden.split('-').map(Number) as [number, number, number];
  return m === 1 && d === 1 ? a - 1 : a;
}

/** validateQty (validators.js:68-80). */
export function errorCantidad(cantidad: number, apartado: string): string | null {
  if (!Number.isFinite(cantidad)) return 'Capture una cantidad numérica.';
  if (cantidad <= 0) return 'La cantidad debe ser mayor a cero.';
  if (cantidad > MAX_CANTIDAD) return `La cantidad no puede exceder ${MAX_CANTIDAD.toLocaleString('en-US')}.`;
  if (apartado === '3') {
    if (!Number.isInteger(cantidad)) return 'Los equipos se capturan en unidades enteras.';
  } else if (round5(cantidad) === 0 || Math.abs(round5(cantidad) - cantidad) > 1e-9) {
    return 'La cantidad admite máximo 5 decimales.';
  }
  return null;
}

/** authorizationValidity: llegada (o fecha de orden) + 30 días; en el apartado 1 no pasa del 31/12 del AF. */
export function vigenciaDe(fechaOrden: string, fechaLlegada: string | null, apartado: string, anioFiscal: number): string {
  const base = Date.parse(`${fechaLlegada ?? fechaOrden}T00:00:00Z`);
  const fin = new Date(base + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const tope = `${anioFiscal}-12-31`;
  return apartado === '1' && fin > tope ? tope : fin;
}

// ─── Cuota ──────────────────────────────────────────────────────────────────────────────────

export interface Saldo {
  cuotaId: string | null;
  activa: boolean | null;
  disponibleTm: number;
  restanteTm: number;
  disponibleTco2: number | null;
  restanteTco2: number | null;
}

export interface DatosCuota {
  saldo: Saldo;
  cantidad: number;
  pcg: number | null;
  empresa: string;
  sustancia: string;
  anio: number;
  /** Al solicitar se descuenta lo pendiente; al aprobar solo lo aprobado. */
  alSolicitar: boolean;
}

/** La parte de cuota de validateImportData (validators.js:96-109): el mensaje, o null si cabe. */
export function errorDeCuota(d: DatosCuota): string | null {
  const { saldo, cantidad, empresa, sustancia, anio } = d;
  if (saldo.cuotaId === null) return `${empresa} no tiene cuota asignada de ${sustancia} en el AF ${anio}.`;
  if (saldo.activa !== true) return `La cuota de ${sustancia} para ${empresa} en el AF ${anio} está dada de baja.`;
  const disponible = d.alSolicitar ? saldo.disponibleTm : saldo.restanteTm;
  const disponibleCo2 = d.alSolicitar ? saldo.disponibleTco2 : saldo.restanteTco2;
  if (cantidad > disponible + 1e-9) {
    return `La cantidad (${fmtNum(cantidad)} TM) supera la cuota restante (${fmtNum(disponible)} TM) de ${sustancia} para ${empresa} en el AF ${anio}.`;
  }
  const co2 = d.pcg === null ? null : roundCO2(cantidad * d.pcg);
  if (co2 !== null && disponibleCo2 !== null && co2 > disponibleCo2 + 1e-6) {
    return `El equivalente (${fmtCO2(co2)}) supera la cuota restante en TCO₂eq (${fmtCO2(disponibleCo2)}).`;
  }
  return null;
}

// ─── Campos de la solicitud ─────────────────────────────────────────────────────────────────

export interface Equipo {
  estadoEquipo: 'nuevo' | 'usado';
  tipoArticulo: 'equipo' | 'parte';
  marca: string;
  origen: string;
  gasSustanciaId: string | null;
  gasTexto: string | null;
  cargaGasKg: number | null;
}

/** El gas elegido de la lista tal como lo encontró la base, o null si no existe. */
export interface GasEncontrado {
  id: string;
  apartado: string;
  activo: boolean;
}

export interface CamposComunes {
  cantidad: number;
  fechaOrden: string;
  fechaLlegada: string | null;
  anioFiscal: number;
}

const txt = (v: string | null | undefined): string => (v ?? '').trim();

/** Fechas y cantidad, en el orden de validateImportData. */
export function validarFechasYCantidad(c: CuerpoSolicitud): CamposComunes {
  // El año fiscal 1999 (1 de enero de 2000) no existe en el catálogo de años.
  if (!esFechaIso(c.fechaOrden) || anioFiscalDe(c.fechaOrden) < 2000) throw invalido('Capture una fecha de orden válida.');
  const llegada = c.fechaLlegada === undefined || c.fechaLlegada === null || c.fechaLlegada === '' ? null : c.fechaLlegada;
  if (llegada !== null) {
    if (!esFechaIso(llegada)) throw invalido('La fecha de llegada no es válida.');
    if (llegada < c.fechaOrden) throw invalido('La fecha de llegada no puede ser anterior a la fecha de orden.');
  }
  const cantidad = Number(c.cantidad);
  const error = errorCantidad(cantidad, c.apartado);
  if (error !== null) throw invalido(error);
  return { cantidad: round5(cantidad), fechaOrden: c.fechaOrden, fechaLlegada: llegada, anioFiscal: anioFiscalDe(c.fechaOrden) };
}

/** El formulario oficial pide la fecha prevista de llegada en toda solicitud nueva. */
export function exigirLlegada(fechaLlegada: string | null): void {
  if (fechaLlegada === null) throw invalido('Falta: Fecha prevista de llegada al país.');
}

/** Descripción del artículo (apartado 3), al final de validateImportData. */
export function validarDescripcion(c: CuerpoSolicitud): string {
  const descripcion = c.descripcion ?? '';
  if (descripcion.trim() === '') throw invalido('Capture la descripción del artículo.');
  if (descripcion.length > 200) throw invalido('La descripción no puede exceder 200 caracteres.');
  return descripcion.trim();
}

/**
 * validateEquipmentFields. La regla del Art. 70 (equipo usado con un gas sujeto a cuota) no se
 * repite aquí: la aplica la base y la API traduce su error al mismo mensaje del frontend.
 */
export function validarEquipo(c: CuerpoSolicitud, gas: GasEncontrado | null): Equipo {
  const estado = txt(c.estadoEquipo);
  const tipo = txt(c.tipoArticulo);
  const marca = txt(c.marca);
  const origen = txt(c.origen);
  if (estado !== 'nuevo' && estado !== 'usado') throw invalido('Indica si el equipo es nuevo o usado.');
  if (tipo !== 'equipo' && tipo !== 'parte') throw invalido('Indica si es un equipo completo o una parte o repuesto.');
  if (marca === '') throw invalido('La marca o fabricante es obligatoria.');
  if (marca.length > 100) throw invalido('La marca o fabricante no puede exceder 100 caracteres.');
  if (origen === '') throw invalido('El país de origen es obligatorio.');
  if (origen.length > 100) throw invalido('El país de origen no puede exceder 100 caracteres.');
  const gasId = c.gasSustanciaId ?? null;
  const gasTexto = txt(c.gasTexto);
  let gasSustanciaId: string | null = null;
  let gasLibre: string | null = null;
  // Sin sustancia ni texto no eligió nada; con el texto en blanco eligió "otro" y no escribió el gas.
  if (gasId === null && (c.gasTexto === undefined || c.gasTexto === null)) throw invalido('Selecciona el gas que contiene el equipo.');
  if (gasId === null) {
    if (gasTexto === '') throw invalido('Escribe el gas (o "Sin gas").');
    if (gasTexto.length > 100) throw invalido('El gas no puede exceder 100 caracteres.');
    gasLibre = gasTexto;
  } else {
    // Con una sustancia de la lista, el texto libre se ignora (igual que en el frontend).
    if (gas === null || !gas.activo || !['1', '2'].includes(gas.apartado)) throw invalido('Selecciona un gas válido de la lista.');
    gasSustanciaId = gas.id;
  }
  let cargaGasKg: number | null = null;
  const carga = c.cargaGasKg;
  if (carga !== undefined && carga !== null && String(carga).trim() !== '') {
    cargaGasKg = Number(carga);
    if (!Number.isFinite(cargaGasKg) || cargaGasKg <= 0 || cargaGasKg > 10000) {
      throw invalido('La carga de gas debe ser mayor a 0 y no exceder 10,000 kg.');
    }
    if (!admiteDecimales(cargaGasKg, 5)) throw invalido('La carga de gas admite máximo 5 decimales.');
  }
  return { estadoEquipo: estado, tipoArticulo: tipo, marca, origen, gasSustanciaId, gasTexto: gasLibre, cargaGasKg };
}
