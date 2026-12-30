import type { ColumnType, Generated } from 'kysely';

type Numerico = ColumnType<string, number | string, number | string>;
type NumericoNulo = ColumnType<string | null, number | string | null | undefined, number | string | null>;

export type Apartado = '1' | '2' | '3';
export type RolUsuario = 'jefe' | 'admin1' | 'admin2' | 'admin3' | 'ing' | 'empresa';
export type EstadoEmpresa = 'pendiente' | 'activa' | 'sin_registro' | 'baja';

interface DatosBaja {
  activo: Generated<boolean>;
  baja_motivo: string | null;
  baja_en: Date | null;
}

export interface TablaEmpresas extends DatosBaja {
  id: Generated<string>;
  nombre: string;
  rtn: string;
  correo: string | null;
  representante_cifrado: string | null;
  telefono_cifrado: string | null;
  direccion_cifrado: string | null;
  estado: Generated<EstadoEmpresa>;
  creada_en: Generated<Date>;
}

export interface TablaUsuarios {
  id: Generated<string>;
  usuario: string;
  correo: string | null;
  hash_contrasena: string;
  rol: RolUsuario;
  empresa_id: string | null;
  activo: Generated<boolean>;
  requiere_mfa: Generated<boolean>;
  debe_cambiar_contrasena: Generated<boolean>;
  creado_en: Generated<Date>;
}

export interface TablaMfaTotp {
  usuario_id: string;
  secreto_cifrado: string;
  alta_en: Generated<Date>;
  ultimo_paso: ColumnType<string | null, number | string | null | undefined, number | string | null>;
}

export interface TablaSustancias extends DatosBaja {
  id: Generated<string>;
  apartado: Apartado;
  fraccion: string;
  nombre: string;
  pcg: NumericoNulo;
  pcg_confirmado: Generated<boolean>;
  pcg_nota: string | null;
  refrigerante: string | null;
  tipo: 'equipo' | 'parte' | null;
}

export interface TablaAniosFiscales {
  anio: number;
}

export interface TablaCuotas extends DatosBaja {
  id: Generated<string>;
  empresa_id: string;
  sustancia_id: string;
  anio: number;
  limite_tm: Numerico;
  limite_tco2: NumericoNulo;
}

export interface TablaAsignaciones extends DatosBaja {
  id: Generated<string>;
  empresa_id: string;
  apartado: '2' | '3';
  sustancia_id: string;
}

export interface TablaConsecutivos {
  clave: string;
  ultimo: ColumnType<string, number | string, number | string>;
}

export type EstadoSolicitudRegistro = 'pendiente' | 'aprobada' | 'rechazada' | 'vencida' | 'cancelada';
export type EstadoImportacion = 'pendiente' | 'aprobada' | 'rechazada' | 'cancelada' | 'anulada';

export interface TablaSolicitudesRegistro {
  id: Generated<string>;
  folio: string;
  empresa_id: string;
  apartado: Apartado;
  estado: Generated<EstadoSolicitudRegistro>;
  creada_en: Generated<Date>;
  vence_en: Generated<Date>;
  resuelta_en: Date | null;
  resuelta_por: string | null;
  motivo: string | null;
  propuesta_id: string | null;
}

/** Datos propuestos al volver a registrar una empresa (0008). Solo se tocan con las funciones propuesta_*. */
export interface TablaPropuestasRegistro {
  id: Generated<string>;
  empresa_id: string;
  nombre: string;
  rtn: string;
  correo: string;
  usuario: string;
  representante_cifrado: string | null;
  telefono_cifrado: string | null;
  direccion_cifrado: string | null;
  hash_contrasena: string | null;
  creada_en: Generated<Date>;
  cerrada_en: Date | null;
  aplicada: Generated<boolean>;
}

export interface TablaImportaciones {
  id: Generated<string>;
  folio_solicitud: string;
  folio_utoh: string | null;
  codigo_autorizacion: string | null;
  empresa_id: string;
  apartado: Apartado;
  sustancia_id: string;
  fraccion: string;
  cantidad: Numerico;
  fecha_orden: Date | string;
  fecha_llegada: Date | string | null;
  anio_fiscal: Generated<number>;
  descripcion: string | null;
  estado_equipo: 'nuevo' | 'usado' | null;
  tipo_articulo: 'equipo' | 'parte' | null;
  marca: string | null;
  origen: string | null;
  gas_sustancia_id: string | null;
  gas_texto: string | null;
  carga_gas_kg: NumericoNulo;
  pcg_aplicado: NumericoNulo;
  tco2: NumericoNulo;
  vigencia: Date | string | null;
  estado: Generated<EstadoImportacion>;
  creada_en: Generated<Date>;
  resuelta_en: Date | null;
  resuelta_por: string | null;
  anulada_en: Date | null;
  anulada_por: string | null;
  motivo_anulacion: string | null;
  importada: Generated<boolean>;
  /** Formulario oficial sin datos personales; null en las solicitudes anteriores. */
  formulario: unknown;
  persona_autorizada_cifrado: string | null;
  dni_autorizada_cifrado: string | null;
}

// Tablas que solo se agregan: ninguna columna se puede actualizar (never en la actualización).
// n, hash_anterior, hash, version_canonica y creada_en los fija el disparador de la cadena; hash_anterior se puede
// enviar para que la base confirme que coincide con la cabeza (la firma de una resolución lo incluye).
type SoloAgregar<S, I = S> = ColumnType<S, I, never>;
type PosicionCadena = ColumnType<string, never, never>;
type HoraServidor = ColumnType<Date, never, never>;
type HashCalculado = ColumnType<Buffer, never, never>;
type HashAnterior = ColumnType<Buffer, Buffer | undefined, never>;
type VersionCanonica = ColumnType<number, never, never>;

export type TipoBitacora = 'registro' | 'solicitud' | 'revision' | 'resolucion' | 'cancelacion' | 'vencimiento' | 'baja'
  | 'reactivacion' | 'cuota' | 'asignacion' | 'edicion' | 'sesion' | 'seguridad' | 'general';

export interface TablaBitacora {
  id: SoloAgregar<string, string | undefined>;
  n: PosicionCadena;
  creada_en: HoraServidor;
  usuario_id: SoloAgregar<string | null, string | null | undefined>;
  usuario_etiqueta: SoloAgregar<string | null, string | null | undefined>;
  empresa_id: SoloAgregar<string | null, string | null | undefined>;
  apartado: SoloAgregar<Apartado | null, Apartado | null | undefined>;
  tipo: SoloAgregar<TipoBitacora>;
  accion: SoloAgregar<string>;
  detalle: SoloAgregar<unknown, string | null | undefined>;
  id_peticion: SoloAgregar<string | null, string | null | undefined>;
  ip_hmac: SoloAgregar<string | null, string | null | undefined>;
  hash_anterior: HashAnterior;
  hash: HashCalculado;
  version_canonica: VersionCanonica;
}

export interface TablaResoluciones {
  id: SoloAgregar<string, string | undefined>;
  n: PosicionCadena;
  tipo_objeto: SoloAgregar<'registro' | 'importacion' | 'empresa'>;
  objeto_id: SoloAgregar<string>;
  folio: SoloAgregar<string | null, string | null | undefined>;
  decision: SoloAgregar<'aprobada' | 'rechazada' | 'anulada' | 'baja' | 'reactivacion'>;
  motivo: SoloAgregar<string>;
  usuario_id: SoloAgregar<string | null, string | null | undefined>;
  empresa_id: SoloAgregar<string | null, string | null | undefined>;
  apartado: SoloAgregar<Apartado | null, Apartado | null | undefined>;
  creada_en: HoraServidor;
  firma: SoloAgregar<Buffer | null, Buffer | null | undefined>;
  id_llave: SoloAgregar<string | null, string | null | undefined>;
  codigo_corto: SoloAgregar<string>;
  confirmado_mfa_en: SoloAgregar<Date | null, Date | string | null | undefined>;
  // Contrato v2 (0011): quién firmó al momento de firmar, contrato vigente y filas importadas sin firma propia.
  usuario_nombre: SoloAgregar<string | null, string | null | undefined>;
  contrato_firma: SoloAgregar<1 | 2, 1 | 2 | undefined>;
  importada: SoloAgregar<boolean, boolean | undefined>;
  fecha_original: SoloAgregar<Date | null, Date | string | null | undefined>;
  hash_anterior: HashAnterior;
  hash: HashCalculado;
  version_canonica: VersionCanonica;
}

export interface TablaBajas {
  id: SoloAgregar<string, string | undefined>;
  n: PosicionCadena;
  tipo_objeto: SoloAgregar<'empresa' | 'sustancia' | 'cuota' | 'asignacion'>;
  objeto_id: SoloAgregar<string>;
  accion: SoloAgregar<'baja' | 'reactivacion'>;
  motivo: SoloAgregar<string>;
  usuario_id: SoloAgregar<string>;
  empresa_id: SoloAgregar<string | null, string | null | undefined>;
  apartado: SoloAgregar<Apartado | null, Apartado | null | undefined>;
  creada_en: HoraServidor;
  hash_anterior: HashAnterior;
  hash: HashCalculado;
  version_canonica: VersionCanonica;
}

/** Documentos de una importación. Solo se agregan; contenido_cifrado sale únicamente por utoh.leer_adjunto. */
export interface TablaAdjuntos {
  id: SoloAgregar<string>;
  importacion_id: SoloAgregar<string>;
  tipo: SoloAgregar<'factura' | 'ficha' | 'taller' | 'contrato' | 'poder' | 'otro'>;
  nombre: SoloAgregar<string>;
  mime: SoloAgregar<string>;
  tamano: SoloAgregar<number>;
  sha256: SoloAgregar<Buffer>;
  contenido_cifrado: SoloAgregar<Buffer>;
  subido_por: SoloAgregar<string>;
  creado_en: HoraServidor;
}

/** Revisión del encargado del apartado (0024). El disparador fija el nombre, la empresa, el apartado y la hora. */
export interface TablaRevisiones {
  id: ColumnType<string, never, never>;
  tipo_objeto: SoloAgregar<'registro' | 'importacion'>;
  objeto_id: SoloAgregar<string>;
  dictamen: SoloAgregar<'recomendada' | 'no_recomendada'>;
  motivo: SoloAgregar<string | null, string | null | undefined>;
  usuario_id: SoloAgregar<string>;
  usuario_nombre: ColumnType<string, never, never>;
  empresa_id: ColumnType<string, never, never>;
  apartado: ColumnType<Apartado, never, never>;
  creada_en: HoraServidor;
  confirmado_mfa_en: SoloAgregar<Date, Date | string>;
}

export interface BD {
  'utoh.empresas': TablaEmpresas;
  'utoh.usuarios': TablaUsuarios;
  'utoh.mfa_totp': TablaMfaTotp;
  'utoh.sustancias': TablaSustancias;
  'utoh.anios_fiscales': TablaAniosFiscales;
  'utoh.cuotas': TablaCuotas;
  'utoh.asignaciones': TablaAsignaciones;
  'utoh.consecutivos': TablaConsecutivos;
  'utoh.solicitudes_registro': TablaSolicitudesRegistro;
  'utoh.propuestas_registro': TablaPropuestasRegistro;
  'utoh.importaciones': TablaImportaciones;
  'utoh.adjuntos': TablaAdjuntos;
  'utoh.revisiones': TablaRevisiones;
  'utoh.bitacora': TablaBitacora;
  'utoh.resoluciones': TablaResoluciones;
  'utoh.bajas': TablaBajas;
}
