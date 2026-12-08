/**
 * Llave de datos única para todas las pruebas. La base utoh_pruebas es compartida y las filas que
 * una prueba deja confirmadas (datos personales cifrados) deben poder descifrarse desde cualquier
 * otro archivo. Es un valor fijo y de mentira, solo para pruebas.
 */
export const LLAVE_DATOS_PRUEBAS: Buffer = Buffer.alloc(32, 0x5a);
