import ExcelJS from 'exceljs';

export const TIPO_MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Neutraliza la inyección de fórmulas (igual que sanitizeCell del frontend): un texto que empieza
 * con =, +, -, @, tabulador o retorno recibe un apóstrofo. Un valor vacío queda como texto vacío;
 * lo demás (números, booleanos) no cambia.
 */
export function neutralizarCelda(valor: unknown): unknown {
  if (valor === null || valor === undefined) return '';
  if (typeof valor === 'string') return /^[=+\-@\t\r]/.test(valor) ? `'${valor}` : valor;
  return valor;
}

export interface Hoja {
  nombre: string;
  columnas: readonly string[];
  filas: readonly (readonly unknown[])[];
}

/** Arma el libro con una hoja por cada Hoja; toda celda pasa por neutralizarCelda, encabezados incluidos. */
export async function construirLibro(hojas: readonly Hoja[]): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const h of hojas) {
    const hoja = libro.addWorksheet(h.nombre);
    hoja.addRow(h.columnas.map(neutralizarCelda));
    for (const fila of h.filas) hoja.addRow(fila.map(neutralizarCelda));
    hoja.getRow(1).font = { bold: true };
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
