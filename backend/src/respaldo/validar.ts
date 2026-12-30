// Análisis de un respaldo JSON v2 del navegador (lo que la demo guarda en localStorage con
// PERSISTED_KEYS, js/core/storage.js) antes de importarlo a la base con `npm run respaldo:importar`.
//
// Es pura: no lee archivos, no toca la base y no cambia el objeto que recibe. Primero aplica, con los
// mismos mensajes, las reglas del frontend para cargar un respaldo (validateV2Backup y
// validateDatabasePayload de js/modals/import-db.js); después revisa lo que la base exigiría al
// insertar (RTN de 14 dígitos, folios, cuotas del apartado 1, fechas…) y arma el plan que usa
// importarRespaldo. Si hay errores no hay plan: no se importa nada.

import { guardable } from '../http/texto.js';
import { validarFormulario, type FormularioValidado } from '../modulos/importaciones/formulario.js';
import { admiteDecimales } from '../modulos/importaciones/validacion.js';

export const MOTIVO_PERSONAL = 'Usuario del personal: créalo con usuario:crear.';
export const MOTIVO_REVISIONES = 'La opinión del encargado no se importa; sus movimientos quedan en la bitácora anterior, fuera del historial de la empresa.';
export const MOTIVO_ADJUNTOS = 'El respaldo solo trae su nombre, tipo y tamaño, no los archivos.';

// Las mismas constantes que el frontend (js/core/storage.js y js/modals/import-db.js).
const PERSISTED_KEYS = ['companies', 'substances', 'fiscalYears', 'quotas', 'imports', 'auditLogs', 'users', 'registrationRequests', 'counters', 'signatureChain'] as const;
const PERSISTED_OBJECT_KEYS: readonly string[] = ['counters', 'signatureChain'];
const MAX_DB_RECORDS = 50000;
const ROLES = ['jefe', 'admin1', 'admin2', 'admin3', 'ing', 'empresa'];
const ROLES_PERSONAL = ['jefe', 'admin1', 'admin2', 'admin3', 'ing'];

const MAX_ERRORES = 100;
const MAX_CANTIDAD = 10_000_000;
const MAX_MOTIVO_REGISTRO = 500;
const PLAZO_REGISTRO_MS = 5 * 24 * 60 * 60 * 1000;
// Las fechas sin zona horaria que guardó el navegador (datos de demostración) son de Honduras, que no
// tiene horario de verano.
const ZONA_HONDURAS = '-06:00';

const FORMA_FRACCION = /^\d{4}\.\d{2}\.\d{2}\.\d{2}$/;
const FORMA_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FORMA_USUARIO = /^[A-Za-z0-9._-]{3,64}$/;
const FORMA_FOLIO_REG = /^SOL-REG-(\d{4})-(\d{6})$/;
const FORMA_FOLIO_IMP = /^SOL-IMP-(\d{4})-M([123])-(\d{6})$/;
const FORMA_CODIGO_CORTO = /^FD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
// Anclados y con repeticiones acotadas: sin retroceso catastrófico.
// eslint-disable-next-line security/detect-unsafe-regex -- ver arriba
const ISO_CON_ZONA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
// eslint-disable-next-line security/detect-unsafe-regex -- anclada y acotada, igual que la anterior
const ISO_SIN_ZONA = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?$/;

const ESTADOS_EMPRESA = ['pendiente', 'activa', 'sin_registro', 'baja'];
const ESTADOS_REGISTRO = ['pendiente', 'aprobada', 'rechazada', 'vencida', 'cancelada'];
const ESTADOS_IMPORTACION = ['pendiente', 'aprobada', 'rechazada', 'cancelada', 'anulada'];

export type Apartado = '1' | '2' | '3';

export interface ConteosImportables {
  sustancias: number;
  anios: number;
  empresas: number;
  usuariosEmpresa: number;
  cuotas: number;
  asignaciones: number;
  solicitudes: number;
  importaciones: number;
  resolucionesHistoricas: number;
  entradasBitacora: number;
}

export interface Baja {
  motivo: string;
  /** ISO; nulo si el respaldo no la trae (se usa la hora de la importación). */
  en: string | null;
}

export interface SustanciaPlan {
  clave: string;
  apartado: Apartado;
  nombre: string;
  fraccion: string;
  pcg: number | null;
  pcgConfirmado: boolean;
  pcgNota: string | null;
  refrigerante: string | null;
  tipo: 'equipo' | 'parte' | null;
  activo: boolean;
  baja: Baja | null;
}

export interface EmpresaPlan {
  clave: string;
  nombre: string;
  rtn: string;
  correo: string | null;
  representante: string | null;
  telefono: string | null;
  direccion: string | null;
  estado: string;
  baja: Baja | null;
  creadaEn: string | null;
}

export interface UsuarioPlan {
  empresaClave: string;
  usuario: string;
  correo: string | null;
  activo: boolean;
}

export interface CuotaPlan {
  empresaClave: string;
  sustanciaClave: string;
  anio: number;
  limiteTm: number;
  limiteTco2: number | null;
  baja: Baja | null;
}

export interface AsignacionPlan {
  empresaClave: string;
  apartado: Apartado;
  sustanciaClave: string;
  baja: Baja | null;
}

export interface SolicitudPlan {
  clave: string;
  folio: string;
  empresaClave: string;
  apartado: Apartado;
  estado: string;
  creadaEn: string;
  venceEn: string;
  resueltaEn: string | null;
  motivo: string | null;
}

export interface EquipoPlan {
  estadoEquipo: 'nuevo' | 'usado';
  tipoArticulo: 'equipo' | 'parte';
  marca: string;
  origen: string;
  gasSustanciaClave: string | null;
  gasTexto: string | null;
  cargaGasKg: number | null;
}

export interface ImportacionPlan {
  clave: string;
  folio: string;
  folioUtoh: string | null;
  codigo: string | null;
  empresaClave: string;
  apartado: Apartado;
  sustanciaClave: string;
  fraccion: string;
  cantidad: number;
  fechaOrden: string;
  fechaLlegada: string | null;
  anioFiscal: number;
  descripcion: string | null;
  equipo: EquipoPlan | null;
  vigencia: string | null;
  estado: string;
  creadaEn: string | null;
  resueltaEn: string | null;
  anuladaEn: string | null;
  motivoAnulacion: string | null;
  /** Los del momento de aprobar (apartado 1); nulos si el respaldo no los trae. */
  pcgAplicado: number | null;
  tco2: number | null;
  /** Formulario oficial ya validado; nulo si la importación es anterior al formulario. */
  formulario: FormularioValidado | null;
}

export interface ResolucionPlan {
  tipoObjeto: 'registro' | 'importacion' | 'empresa';
  objetoClave: string;
  folio: string | null;
  decision: string;
  motivo: string;
  usuarioNombre: string;
  fechaOriginal: string;
  codigoCorto: string;
  empresaClave: string | null;
  apartado: Apartado | null;
}

export interface EntradaBitacora {
  fecha: string;
  usuario: string;
  modulo: string;
  accion: string;
  empresaClave: string | null;
}

export interface PlanImportacion {
  sustancias: SustanciaPlan[];
  anios: number[];
  empresas: EmpresaPlan[];
  usuarios: UsuarioPlan[];
  cuotas: CuotaPlan[];
  asignaciones: AsignacionPlan[];
  solicitudes: SolicitudPlan[];
  importaciones: ImportacionPlan[];
  resoluciones: ResolucionPlan[];
  bitacora: EntradaBitacora[];
}

export interface AnalisisRespaldo {
  errores: string[];
  importable: ConteosImportables;
  omitidos: { elemento: string; motivo: string }[];
  /** Lo que se importaría, ya validado; nulo si hay errores. */
  plan: PlanImportacion | null;
}

type Obj = Record<string, unknown>;

const esObjeto = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** Texto de un valor simple (texto o número) sin recortar; '' para lo demás. */
const cadena = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const textoONulo = (v: unknown): string | null => texto(v) || null;
// Toneladas a 5 decimales, la precisión de utoh.importaciones.cantidad.
const round5 = (n: number): number => Number(n.toFixed(5));
const llaveNombre = (apartado: string, nombre: string): string => `${apartado}|${nombre.trim().toLowerCase()}`;
const lista = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(esObjeto) : []);

/** isValidISODate de js/core/validators.js. */
export function esFechaIso(str: unknown): str is string {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number) as [number, number, number];
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Año fiscal de una fecha de orden: el de (fecha - 1 día), como utoh.anio_fiscal. */
export function anioFiscal(fecha: string): number {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.getUTCFullYear();
}

/** Un instante del respaldo en ISO UTC, o nulo si no es una fecha válida (2000-2100). */
export function instante(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  let candidato: string;
  if (ISO_CON_ZONA.test(t)) candidato = t;
  else if (ISO_SIN_ZONA.test(t)) candidato = `${t.replace(' ', 'T')}${ZONA_HONDURAS}`;
  else if (esFechaIso(t)) candidato = `${t}T00:00:00${ZONA_HONDURAS}`;
  else return null;
  const ms = Date.parse(candidato);
  if (Number.isNaN(ms)) return null;
  const anio = new Date(ms).getUTCFullYear();
  return anio < 2000 || anio > 2100 ? null : new Date(ms).toISOString();
}

// ─── Reglas del frontend, con los mismos mensajes ───────────────────────────────────────────

/** isV2BackupPayload de js/modals/import-db.js. */
function esRespaldoV2(data: unknown): data is Obj {
  // eslint-disable-next-line security/detect-object-injection -- k es una llave fija de esta lista
  return esObjeto(data) && ['users', 'registrationRequests', 'counters', 'signatureChain'].some((k) => data[k] !== undefined);
}

/** validateV2Backup de js/modals/import-db.js. */
function validarV2(data: Obj): string | null {
  for (const k of PERSISTED_KEYS) {
    // eslint-disable-next-line security/detect-object-injection -- k es una llave fija de este archivo
    const valor = data[k];
    if (valor === undefined) return `Falta "${k}" en el respaldo.`;
    if (PERSISTED_OBJECT_KEYS.includes(k)) {
      if (!esObjeto(valor)) return `"${k}" debe ser un objeto.`;
    } else {
      if (!Array.isArray(valor)) return `"${k}" debe ser una lista.`;
      if (valor.length > MAX_DB_RECORDS) return `"${k}" excede el máximo de ${MAX_DB_RECORDS} registros.`;
      if (valor.some((x) => !esObjeto(x))) return `"${k}" contiene un registro que no es un objeto.`;
    }
  }
  return null;
}

/** validateDatabasePayload(data, { v2: true }) de js/modals/import-db.js. */
function validarRegistros(companies: Obj[], quotas: Obj[], imports: Obj[]): string | null {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const [i, c] of companies.entries()) {
    const at = `companies[${i}]`;
    if (!isStr(c['id']) || ids.has(c['id'])) return `${at}: "id" faltante o repetido.`;
    ids.add(c['id']);
    if (!isStr(c['name']) || c['name'].trim().length > 120) return `${at}: "name" faltante o demasiado largo.`;
    if (names.has(c['name'].trim().toLowerCase())) return `${at}: la empresa "${c['name']}" está repetida.`;
    names.add(c['name'].trim().toLowerCase());
    if (c['rtn'] !== undefined && c['rtn'] !== null && typeof c['rtn'] !== 'string') return `${at}: "rtn" no es válido.`;
    const asig = c['assignments'];
    if (asig !== undefined && (!Array.isArray(asig) || asig.some((x) => !esObjeto(x) || !['2', '3'].includes(String(x['module'])) || typeof x['substance'] !== 'string' || x['substance'].length > 200))) {
      return `${at}: "assignments" debe ser una lista de {module: "2"|"3", substance}.`;
    }
  }
  const companyNames = new Set(companies.map((c) => c['name']));

  for (const [i, q] of quotas.entries()) {
    const at = `quotas[${i}]`;
    if (!isStr(q['id']) || !isStr(q['company']) || !isStr(q['substance'])) return `${at}: faltan "id", "company" o "substance".`;
    if (!companyNames.has(q['company'])) return `${at}: la empresa "${q['company']}" no existe.`;
    if (!isNum(q['limit']) || q['limit'] < 0) return `${at}: "limit" debe ser un número mayor o igual a cero.`;
    if (!Number.isInteger(q['year']) || (q['year'] as number) < 2000 || (q['year'] as number) > 2100) return `${at}: "year" no es válido.`;
    if (q['limitCO2'] !== undefined && q['limitCO2'] !== null && (!isNum(q['limitCO2']) || q['limitCO2'] < 0)) return `${at}: "limitCO2" no es válido.`;
  }

  for (const [i, m] of imports.entries()) {
    const at = `imports[${i}]`;
    if (!isStr(m['id']) || !isStr(m['company']) || !isStr(m['type'])) return `${at}: faltan "id", "company" o "type".`;
    if (!companyNames.has(m['company'])) return `${at}: la empresa "${m['company']}" no existe.`;
    if (!['1', '2', '3'].includes(String(m['module']))) return `${at}: "module" debe ser 1, 2 o 3.`;
    if (!isNum(m['qty']) || m['qty'] <= 0) return `${at}: "qty" debe ser un número mayor a cero.`;
    if (!esFechaIso(m['orderDate'])) return `${at}: "orderDate" debe tener el formato AAAA-MM-DD.`;
    if (!Number.isInteger(m['fiscalYear'])) return `${at}: "fiscalYear" no es válido.`;
  }
  return null;
}

// ─── Análisis completo ──────────────────────────────────────────────────────────────────────

const CONTEOS_VACIOS: ConteosImportables = {
  sustancias: 0, anios: 0, empresas: 0, usuariosEmpresa: 0, cuotas: 0, asignaciones: 0, solicitudes: 0, importaciones: 0,
  resolucionesHistoricas: 0, entradasBitacora: 0,
};

/** Ruta del primer texto del respaldo que la base no puede guardar (carácter nulo o medio emoji), o null. */
function textoNoGuardable(json: Obj): string | null {
  const porVer: [string, unknown][] = Object.entries(json).reverse();
  for (let par = porVer.pop(); par !== undefined; par = porVer.pop()) {
    const [ruta, valor] = par;
    if (typeof valor === 'string' && !guardable(valor)) return ruta;
    if (Array.isArray(valor)) porVer.push(...valor.map((v, i): [string, unknown] => [`${ruta}[${i}]`, v]).reverse());
    else if (esObjeto(valor)) porVer.push(...Object.entries(valor).map(([k, v]): [string, unknown] => [`${ruta}.${k}`, v]).reverse());
  }
  return null;
}

/** Analiza el contenido de un respaldo (ya leído como JSON). Pura. */
export function analizarRespaldo(json: unknown): AnalisisRespaldo {
  const soloError = (mensaje: string): AnalisisRespaldo => ({ errores: [mensaje], importable: { ...CONTEOS_VACIOS }, omitidos: [], plan: null });

  if (!esObjeto(json)) return soloError('El archivo debe contener un objeto JSON con el estado guardado por el navegador.');
  if (!esRespaldoV2(json)) {
    return soloError('El archivo no es un respaldo v2 del navegador: debe incluir "users", "registrationRequests", "counters" o "signatureChain".');
  }
  const formaV2 = validarV2(json);
  if (formaV2) return soloError(formaV2);
  const malo = textoNoGuardable(json);
  if (malo !== null) return soloError(`${malo}: tiene un carácter que no se puede guardar. Corrige ese texto en el archivo.`);
  const d = {
    companies: lista(json['companies']),
    substances: lista(json['substances']),
    fiscalYears: lista(json['fiscalYears']),
    quotas: lista(json['quotas']),
    imports: lista(json['imports']),
    auditLogs: lista(json['auditLogs']),
    users: lista(json['users']),
    registrationRequests: lista(json['registrationRequests']),
  };
  const registros = validarRegistros(d.companies, d.quotas, d.imports);
  if (registros) return soloError(registros);

  const errores: string[] = [];
  let erroresDeMas = 0;
  const error = (mensaje: string): void => {
    if (errores.length < MAX_ERRORES) errores.push(mensaje);
    else erroresDeMas += 1;
  };
  const omitidos: { elemento: string; motivo: string }[] = [];

  const bajaDe = (baja: unknown, historial?: unknown): Baja => {
    const b = esObjeto(baja) ? baja : lista(historial).filter((h) => h['decision'] === 'baja').at(-1);
    return { motivo: texto(b?.['reason']) || 'Dada de baja en el respaldo (sin motivo).', en: instante(b?.['at']) };
  };

  // Sustancias
  const sustancias: SustanciaPlan[] = [];
  const sustPorClave = new Map<string, SustanciaPlan>();
  const sustPorNombre = new Map<string, SustanciaPlan>();
  for (const [i, s] of d.substances.entries()) {
    const at = `substances[${i}]`;
    const clave = texto(s['id']);
    if (!clave || sustPorClave.has(clave)) {
      error(`${at}: "id" faltante o repetido.`);
      continue;
    }
    const apartado = String(s['module']);
    const nombre = texto(s['name']);
    if (apartado !== '1' && apartado !== '2' && apartado !== '3') {
      error(`${at}: "module" debe ser 1, 2 o 3.`);
      continue;
    }
    if (nombre.length < 2 || nombre.length > 150) error(`${at}: el nombre debe tener de 2 a 150 caracteres.`);
    const fraccion = texto(s['tariff']);
    if (!FORMA_FRACCION.test(fraccion)) error(`${at}: la fracción arancelaria de "${nombre}" debe tener el formato 0000.00.00.00.`);
    const refrigerante = textoONulo(s['refrigerant']);
    if (refrigerante !== null && refrigerante.length > 100) error(`${at}: el refrigerante no puede exceder 100 caracteres.`);
    const pcg = apartado !== '3' && isNum(s['gwp']) && s['gwp'] > 0 ? s['gwp'] : null;
    const activo = s['active'] !== false;
    const plan: SustanciaPlan = {
      clave, apartado, nombre, fraccion, pcg,
      pcgConfirmado: pcg !== null && s['gwpPending'] !== true,
      pcgNota: textoONulo(s['gwpNote']),
      refrigerante,
      tipo: apartado === '3' ? (s['kind'] === 'parte' ? 'parte' : 'equipo') : null,
      activo,
      baja: activo ? null : bajaDe(s['baja']),
    };
    const llave = llaveNombre(apartado, nombre);
    if (sustPorNombre.has(llave)) error(`${at}: la sustancia "${nombre}" está repetida en el apartado ${apartado}.`);
    sustPorClave.set(clave, plan);
    sustPorNombre.set(llave, plan);
    sustancias.push(plan);
  }
  const sustanciaDe = (apartado: string, nombre: unknown): SustanciaPlan | undefined => sustPorNombre.get(llaveNombre(apartado, texto(nombre)));

  // Años fiscales
  const anios = new Set<number>();
  for (const [i, y] of d.fiscalYears.entries()) {
    const anio = Number(y['year']);
    if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) error(`fiscalYears[${i}]: "year" no es válido.`);
    else anios.add(anio);
  }

  // Empresas (la forma básica ya la revisó validarRegistros)
  const empresas: EmpresaPlan[] = [];
  const empresaPorClave = new Map<string, EmpresaPlan>();
  const empresaPorNombre = new Map<string, EmpresaPlan>();
  const rtns = new Set<string>();
  const correosEmpresa = new Set<string>();
  for (const [i, c] of d.companies.entries()) {
    const at = `companies[${i}]`;
    const nombre = texto(c['name']);
    if (nombre.length < 2) error(`${at}: "name" debe tener al menos 2 caracteres.`);
    const digitos = cadena(c['rtn']).replace(/[\s-]/g, '');
    if (!/^\d{14}$/.test(digitos)) error(`${at} ("${nombre}"): el RTN no tiene 14 dígitos; corrígelo en el respaldo antes de importar.`);
    const estado = c['status'] === undefined ? 'activa' : cadena(c['status']);
    if (!ESTADOS_EMPRESA.includes(estado)) error(`${at} ("${nombre}"): el estado "${estado}" no es válido.`);
    const unico = estado !== 'sin_registro';
    if (unico && /^\d{14}$/.test(digitos)) {
      if (rtns.has(digitos)) error(`${at} ("${nombre}"): el RTN ya lo tiene otra empresa del respaldo.`);
      rtns.add(digitos);
    }
    const correo = texto(c['email']).toLowerCase() || null;
    if (correo !== null) {
      if (correo.length > 320 || !FORMA_CORREO.test(correo)) error(`${at} ("${nombre}"): el correo no es válido.`);
      if (unico) {
        if (correosEmpresa.has(correo)) error(`${at} ("${nombre}"): el correo ya lo tiene otra empresa del respaldo.`);
        correosEmpresa.add(correo);
      }
    }
    const plan: EmpresaPlan = {
      clave: texto(c['id']),
      nombre,
      rtn: /^\d{14}$/.test(digitos) ? `${digitos.slice(0, 4)}-${digitos.slice(4, 8)}-${digitos.slice(8)}` : digitos,
      correo,
      representante: textoONulo(c['legalRep']),
      telefono: textoONulo(c['phone']),
      direccion: textoONulo(c['address']),
      estado,
      baja: estado === 'baja' ? bajaDe(c['baja'], c['bajaHistory']) : null,
      creadaEn: instante(c['createdAt']),
    };
    empresas.push(plan);
    empresaPorClave.set(plan.clave, plan);
    empresaPorNombre.set(String(c['name']), plan);
  }

  // Usuarios: los de empresa se importan con una contraseña temporal; el personal se omite.
  const usuarios: UsuarioPlan[] = [];
  const idsUsuario = new Set<string>();
  const nombresUsuario = new Set<string>();
  const correosUsuario = new Set<string>();
  for (const [i, u] of d.users.entries()) {
    const at = `users[${i}]`;
    // Las mismas reglas y mensajes que validateBackupUsers (js/modals/import-db.js).
    if (typeof u['id'] !== 'string' || !u['id'] || idsUsuario.has(u['id'])) {
      error(`${at}: "id" faltante o repetido.`);
      continue;
    }
    idsUsuario.add(u['id']);
    if (typeof u['username'] !== 'string' || !u['username'].trim()) {
      error(`${at}: falta "username".`);
      continue;
    }
    const rol = u['role'];
    if (typeof rol !== 'string' || !ROLES.includes(rol)) {
      error(`${at}: "role" no es válido.`);
      continue;
    }
    if (ROLES_PERSONAL.includes(rol)) {
      omitidos.push({ elemento: `${at} (rol ${rol})`, motivo: MOTIVO_PERSONAL });
      continue;
    }
    const empresa = empresaPorClave.get(texto(u['companyId']));
    if (!empresa) {
      error(`${at}: la empresa del usuario no está en el respaldo.`);
      continue;
    }
    const usuario = u['username'].trim();
    if (!FORMA_USUARIO.test(usuario)) error(`${at}: el usuario debe tener de 3 a 64 caracteres: letras, números, punto, guion y guion bajo.`);
    if (nombresUsuario.has(usuario.toLowerCase())) error(`${at}: el usuario está repetido en el respaldo.`);
    nombresUsuario.add(usuario.toLowerCase());
    const correo = texto(u['email']).toLowerCase() || null;
    if (correo !== null) {
      if (correo.length > 320 || !FORMA_CORREO.test(correo)) error(`${at}: el correo no es válido.`);
      if (correosUsuario.has(correo)) error(`${at}: el correo lo tiene otro usuario del respaldo.`);
      correosUsuario.add(correo);
    }
    usuarios.push({ empresaClave: empresa.clave, usuario, correo, activo: u['active'] !== false });
  }

  // Cuotas (apartado 1)
  const cuotas: CuotaPlan[] = [];
  const cuotaPorLlave = new Map<string, CuotaPlan>();
  for (const [i, q] of d.quotas.entries()) {
    const at = `quotas[${i}]`;
    const empresa = empresaPorNombre.get(String(q['company'])) as EmpresaPlan;
    const sustancia = sustanciaDe('1', q['substance']);
    if (!sustancia) {
      error(`${at}: la sustancia "${String(q['substance'])}" no está en el apartado 1 del catálogo del respaldo.`);
      continue;
    }
    const anio = q['year'] as number;
    anios.add(anio);
    const limiteTm = q['limit'] as number;
    if (limiteTm > MAX_CANTIDAD) error(`${at}: "limit" no puede exceder ${MAX_CANTIDAD}.`);
    const llave = `${empresa.clave}|${sustancia.clave}|${anio}`;
    if (cuotaPorLlave.has(llave)) {
      error(`${at}: la cuota de ${sustancia.nombre} de "${empresa.nombre}" para ${anio} está repetida.`);
      continue;
    }
    const activo = q['active'] !== false;
    const plan: CuotaPlan = {
      empresaClave: empresa.clave, sustanciaClave: sustancia.clave, anio, limiteTm,
      limiteTco2: isNum(q['limitCO2']) ? q['limitCO2'] : null,
      baja: activo ? null : bajaDe(q['baja']),
    };
    cuotaPorLlave.set(llave, plan);
    cuotas.push(plan);
  }

  // Asignaciones (apartados 2 y 3)
  const asignaciones: AsignacionPlan[] = [];
  const asignadas = new Set<string>();
  for (const [i, c] of d.companies.entries()) {
    const empresa = empresas.at(i) as EmpresaPlan;
    for (const [j, a] of lista(c['assignments']).entries()) {
      const apartado = String(a['module']) as Apartado;
      const sustancia = sustanciaDe(apartado, a['substance']);
      if (!sustancia) {
        error(`companies[${i}].assignments[${j}]: la sustancia "${String(a['substance'])}" no está en el apartado ${apartado} del catálogo del respaldo.`);
        continue;
      }
      const llave = `${empresa.clave}|${apartado}|${sustancia.clave}`;
      if (asignadas.has(llave)) continue;
      asignadas.add(llave);
      asignaciones.push({ empresaClave: empresa.clave, apartado, sustanciaClave: sustancia.clave, baja: a['active'] === false ? bajaDe(a['baja']) : null });
    }
  }

  // Solicitudes de registro
  const solicitudes: SolicitudPlan[] = [];
  const idsSolicitud = new Set<string>();
  const foliosRegistro = new Set<string>();
  const activas = new Set<string>();
  for (const [i, s] of d.registrationRequests.entries()) {
    const at = `registrationRequests[${i}]`;
    const clave = texto(s['id']);
    if (!clave || idsSolicitud.has(clave)) {
      error(`${at}: "id" faltante o repetido.`);
      continue;
    }
    idsSolicitud.add(clave);
    const folio = texto(s['folio']);
    if (!FORMA_FOLIO_REG.test(folio)) error(`${at}: el folio debe tener el formato SOL-REG-AAAA-000000.`);
    else if (foliosRegistro.has(folio)) error(`${at}: el folio ${folio} está repetido.`);
    foliosRegistro.add(folio);
    const empresa = empresaPorClave.get(texto(s['companyId']));
    if (!empresa) error(`${at}: la empresa de la solicitud no está en el respaldo.`);
    const apartado = String(s['module']);
    if (apartado !== '1' && apartado !== '2' && apartado !== '3') error(`${at}: "module" debe ser 1, 2 o 3.`);
    const estado = String(s['status']);
    if (!ESTADOS_REGISTRO.includes(estado)) error(`${at}: el estado "${estado}" no es válido.`);
    const creadaEn = instante(s['createdAt']);
    if (creadaEn === null) error(`${at}: "createdAt" no es una fecha válida.`);
    const venceEn = instante(s['expiresAt']) ?? (creadaEn === null ? null : new Date(Date.parse(creadaEn) + PLAZO_REGISTRO_MS).toISOString());
    if (creadaEn !== null && venceEn !== null && Date.parse(venceEn) <= Date.parse(creadaEn)) error(`${at}: "expiresAt" debe ser posterior a "createdAt".`);
    const resolucion = esObjeto(s['resolution']) ? s['resolution'] : null;
    const cancelacion = esObjeto(s['cancelacion']) ? s['cancelacion'] : null;
    const motivo = texto(resolucion?.['reason']) || texto(cancelacion?.['reason']) || null;
    if (motivo !== null && motivo.length > MAX_MOTIVO_REGISTRO) error(`${at}: el motivo no puede exceder ${MAX_MOTIVO_REGISTRO} caracteres.`);
    if (empresa && (estado === 'pendiente' || estado === 'aprobada')) {
      const llave = `${empresa.clave}|${apartado}`;
      if (activas.has(llave)) error(`${at}: "${empresa.nombre}" ya tiene otra solicitud pendiente o aprobada en el apartado ${apartado}.`);
      activas.add(llave);
    }
    if (!empresa || creadaEn === null || venceEn === null) continue;
    solicitudes.push({
      clave, folio, empresaClave: empresa.clave, apartado: apartado as Apartado, estado, creadaEn, venceEn,
      resueltaEn: estado === 'pendiente' ? null
        : instante(resolucion?.['at']) ?? instante(cancelacion?.['at']) ?? (estado === 'vencida' ? venceEn : creadaEn),
      motivo: estado === 'pendiente' ? null : motivo,
    });
  }

  // Importaciones
  const importaciones: ImportacionPlan[] = [];
  const idsImportacion = new Set<string>();
  const foliosImportacion = new Set<string>();
  const foliosUtoh = new Set<string>();
  const codigos = new Set<string>();
  // Índice en el respaldo de cada importación del plan, para los mensajes de cuota.
  const indice = new Map<ImportacionPlan, number>();
  let adjuntosOmitidos = 0;
  for (const [i, m] of d.imports.entries()) {
    const at = `imports[${i}]`;
    const clave = texto(m['id']);
    if (idsImportacion.has(clave)) {
      error(`${at}: "id" repetido.`);
      continue;
    }
    idsImportacion.add(clave);
    const apartado = String(m['module']) as Apartado;
    const empresa = (empresaPorClave.get(texto(m['companyId'])) ?? empresaPorNombre.get(cadena(m['company']))) as EmpresaPlan;
    const sustancia = sustanciaDe(apartado, m['type']);
    if (!sustancia) error(`${at}: la sustancia "${String(m['type'])}" no está en el apartado ${apartado} del catálogo del respaldo.`);
    const fechaOrden = m['orderDate'] as string;
    const anio = anioFiscal(fechaOrden);
    if (anio < 2000) error(`${at}: "orderDate" no es válido.`);
    anios.add(anio);
    const folio = texto(m['requestFolio']);
    const partes = FORMA_FOLIO_IMP.exec(folio);
    if (!partes) error(`${at}: el folio de solicitud debe tener el formato SOL-IMP-AAAA-M0-000000.`);
    else if (partes[2] !== apartado || Number(partes[1]) !== anio) error(`${at}: el folio ${folio} no corresponde al apartado ${apartado} y al año fiscal ${anio}.`);
    else if (foliosImportacion.has(folio)) error(`${at}: el folio ${folio} está repetido.`);
    foliosImportacion.add(folio);
    const llegada = texto(m['arrivalDate']) || null;
    if (llegada !== null && (!esFechaIso(llegada) || llegada < fechaOrden)) error(`${at}: la fecha de llegada no es válida o es anterior a la fecha de orden.`);
    const cantidad = m['qty'] as number;
    if (cantidad > MAX_CANTIDAD) error(`${at}: la cantidad no puede exceder ${MAX_CANTIDAD}.`);
    if (apartado === '3' && !Number.isInteger(cantidad)) error(`${at}: en el apartado 3 la cantidad debe ser un número entero.`);
    if (apartado !== '3' && (round5(cantidad) === 0 || Math.abs(round5(cantidad) - cantidad) > 1e-9)) error(`${at}: la cantidad admite máximo 5 decimales.`);
    // La demostración guarda en form el mismo objeto que la API recibe como formulario.
    let formulario: FormularioValidado | null = null;
    if (m['form'] !== undefined && m['form'] !== null) {
      const revision = validarFormulario(m['form'], apartado, cantidad);
      if (revision.ok) formulario = revision.formulario;
      else error(`${at}.form: ${revision.error}`);
    }
    adjuntosOmitidos += lista(m['adjuntos']).length;
    const fraccion = texto(m['tariff']) || sustancia?.fraccion || '';
    if (!FORMA_FRACCION.test(fraccion)) error(`${at}: la fracción arancelaria debe tener el formato 0000.00.00.00.`);
    const estado = m['status'] === undefined ? 'aprobada' : cadena(m['status']);
    if (!ESTADOS_IMPORTACION.includes(estado)) error(`${at}: el estado "${estado}" no es válido.`);
    const resuelta = estado === 'aprobada' || estado === 'anulada';

    let descripcion: string | null = null;
    let equipo: EquipoPlan | null = null;
    if (apartado === '3') {
      descripcion = textoONulo(m['productDescription']);
      if (descripcion !== null && descripcion.length > 200) error(`${at}: la descripción no puede exceder 200 caracteres.`);
      const marca = texto(m['brand']) || 'No indicada';
      const origen = texto(m['origin']) || 'No indicado';
      if (marca.length > 100 || origen.length > 100) error(`${at}: la marca y el país de origen no pueden exceder 100 caracteres.`);
      const gasClave = texto(m['gasSubstanceId']);
      const gas = gasClave && gasClave !== 'otro' ? sustPorClave.get(gasClave) : undefined;
      if (gasClave && gasClave !== 'otro' && (!gas || gas.apartado === '3')) error(`${at}: el gas del equipo debe ser una sustancia del apartado 1 o 2 del catálogo del respaldo.`);
      const gasTexto = gas ? null : texto(m['gasLabel']) || texto(m['contained']) || 'Sin gas';
      if (gasTexto !== null && gasTexto.length > 100) error(`${at}: el gas no puede exceder 100 caracteres.`);
      const estadoEquipo = m['condition'] === 'usado' ? 'usado' : 'nuevo';
      if (estadoEquipo === 'usado' && gas?.apartado === '1') {
        error(`${at}: un equipo o parte usado no puede traer ${gas.nombre}, un gas sujeto a cuota (Art. 70 del Acuerdo 006-2012).`);
      }
      let cargaGasKg: number | null = null;
      if (m['gasChargeKg'] !== undefined && m['gasChargeKg'] !== null && m['gasChargeKg'] !== '') {
        const carga = Number(m['gasChargeKg']);
        if (!Number.isFinite(carga) || carga <= 0 || carga > 10000) error(`${at}: la carga de gas debe ser mayor a 0 y no exceder 10,000 kg.`);
        else if (!admiteDecimales(carga, 5)) error(`${at}: la carga de gas admite máximo 5 decimales.`);
        else cargaGasKg = carga;
      }
      equipo = {
        estadoEquipo,
        tipoArticulo: m['itemKind'] === 'parte' || m['itemKind'] === 'equipo' ? m['itemKind'] : (sustancia?.tipo ?? 'equipo'),
        marca, origen, gasSustanciaClave: gas ? gas.clave : null, gasTexto, cargaGasKg,
      };
    }

    let folioUtoh: string | null = null;
    let codigo: string | null = null;
    if (resuelta) {
      folioUtoh = textoONulo(m['trackingNumber']);
      codigo = textoONulo(m['authCode']);
      if (folioUtoh === null || codigo === null) error(`${at}: una importación ${estado} necesita "trackingNumber" y "authCode".`);
      if (folioUtoh !== null && foliosUtoh.has(folioUtoh)) error(`${at}: el folio UTOH ${folioUtoh} está repetido.`);
      if (codigo !== null && codigos.has(codigo)) error(`${at}: el código de autorización está repetido.`);
      if (folioUtoh !== null) foliosUtoh.add(folioUtoh);
      if (codigo !== null) codigos.add(codigo);
    }
    const resolucion = esObjeto(m['resolution']) ? m['resolution'] : null;
    const cancelacion = esObjeto(m['cancelacion']) ? m['cancelacion'] : null;
    const anulacion = esObjeto(m['anulacion']) ? m['anulacion'] : null;
    const creadaEn = instante(m['requestedAt']) ?? instante(m['registeredAt']);
    let anuladaEn: string | null = null;
    let motivoAnulacion: string | null = null;
    if (estado === 'anulada') {
      anuladaEn = instante(anulacion?.['at']);
      motivoAnulacion = textoONulo(anulacion?.['reason']);
      if (anuladaEn === null || motivoAnulacion === null) error(`${at}: una importación anulada necesita la fecha y el motivo de la anulación.`);
    }
    // Lo aprobado conserva el PCG y el TCO₂eq con los que se aprobó, aunque el catálogo haya cambiado.
    const historico = (campo: 'pcgAplicado' | 'tco2', valido: (n: number) => boolean): number | null => {
      // eslint-disable-next-line security/detect-object-injection -- solo los dos campos de arriba
      const v = m[campo];
      if (!resuelta || apartado !== '1' || v === undefined || v === null) return null;
      if (isNum(v) && valido(v)) return v;
      error(`${at}: "${campo}" no es un número válido.`);
      return null;
    };
    const pcgAplicado = historico('pcgAplicado', (n) => n > 0);
    const tco2 = historico('tco2', (n) => n >= 0);
    if (!sustancia) continue;
    const plan: ImportacionPlan = {
      clave, folio, folioUtoh, codigo, empresaClave: empresa.clave, apartado, sustanciaClave: sustancia.clave, fraccion, cantidad: round5(cantidad),
      fechaOrden, fechaLlegada: llegada, anioFiscal: anio, descripcion, equipo,
      vigencia: resuelta && esFechaIso(m['validUntil']) ? m['validUntil'] : null,
      estado,
      creadaEn,
      resueltaEn: estado === 'pendiente' ? null : instante(resolucion?.['at']) ?? instante(cancelacion?.['at']) ?? creadaEn,
      anuladaEn, motivoAnulacion, pcgAplicado, tco2, formulario,
    };
    importaciones.push(plan);
    indice.set(plan, i);
  }

  if (adjuntosOmitidos > 0) omitidos.push({ elemento: `Documentos de las importaciones (${adjuntosOmitidos})`, motivo: MOTIVO_ADJUNTOS });
  const revisiones = [...d.registrationRequests, ...d.imports].filter((x) => esObjeto(x['review'])).length;
  if (revisiones > 0) omitidos.push({ elemento: `Revisiones del encargado (${revisiones})`, motivo: MOTIVO_REVISIONES });

  // La base exige cuota para todo lo del apartado 1 y no deja rebasarla (validar_cuota_importacion).
  const sumas = new Map<string, { aprobado: number; pendiente: number }>();
  for (const imp of importaciones.filter((x) => x.apartado === '1')) {
    const llave = `${imp.empresaClave}|${imp.sustanciaClave}|${imp.anioFiscal}`;
    const cuota = cuotaPorLlave.get(llave);
    const sustancia = sustPorClave.get(imp.sustanciaClave) as SustanciaPlan;
    if (!cuota) {
      error(`imports[${indice.get(imp)}]: la empresa no tiene cuota de ${sustancia.nombre} para el año fiscal ${imp.anioFiscal}; la base exige una cuota para importar en el apartado 1.`);
      continue;
    }
    if (imp.cantidad > cuota.limiteTm) error(`imports[${indice.get(imp)}]: la cantidad excede la cuota de ${sustancia.nombre} (${cuota.limiteTm} TM).`);
    const s = sumas.get(llave) ?? { aprobado: 0, pendiente: 0 };
    if (imp.estado === 'aprobada') s.aprobado = round5(s.aprobado + imp.cantidad);
    if (imp.estado === 'pendiente') s.pendiente = round5(s.pendiente + imp.cantidad);
    sumas.set(llave, s);
  }
  for (const [llave, s] of sumas) {
    const cuota = cuotaPorLlave.get(llave) as CuotaPlan;
    const sustancia = sustPorClave.get(cuota.sustanciaClave) as SustanciaPlan;
    const empresa = empresaPorClave.get(cuota.empresaClave) as EmpresaPlan;
    if (s.aprobado > cuota.limiteTm) {
      error(`La cuota de ${sustancia.nombre} de "${empresa.nombre}" en el año fiscal ${cuota.anio} (${cuota.limiteTm} TM) se excede: las importaciones aprobadas suman ${s.aprobado} TM.`);
    } else if (round5(s.aprobado + s.pendiente) > cuota.limiteTm) {
      error(`La cuota de ${sustancia.nombre} de "${empresa.nombre}" en el año fiscal ${cuota.anio} (${cuota.limiteTm} TM) se excede: lo aprobado y lo pendiente suman ${round5(s.aprobado + s.pendiente)} TM.`);
    }
  }

  // Resoluciones firmadas en el navegador (las que traen short): se guardan como históricas.
  const resoluciones: ResolucionPlan[] = [];
  const cortos = new Set<string>();
  const agregarResolucion = (rec: unknown, at: string, base: Omit<ResolucionPlan, 'decision' | 'motivo' | 'usuarioNombre' | 'fechaOriginal' | 'codigoCorto'>, decisiones: string[]): void => {
    if (!esObjeto(rec) || rec['short'] === undefined || rec['short'] === null) return;
    const corto = rec['short'];
    if (typeof corto !== 'string' || !FORMA_CODIGO_CORTO.test(corto)) {
      error(`${at}: "short" no tiene el formato FD-XXXX-XXXX-XXXX-XXXX.`);
      return;
    }
    if (cortos.has(corto)) error(`${at}: la firma ${corto} está repetida.`);
    cortos.add(corto);
    const decision = String(rec['decision']);
    if (!decisiones.includes(decision)) error(`${at}: la decisión "${decision}" no es válida.`);
    const motivo = texto(rec['reason']);
    const usuarioNombre = texto(rec['by']);
    const fechaOriginal = instante(rec['at']);
    if (!motivo || !usuarioNombre || fechaOriginal === null) {
      error(`${at}: una resolución firmada necesita motivo ("reason"), quién la firmó ("by") y su fecha ("at").`);
      return;
    }
    resoluciones.push({ ...base, decision, motivo, usuarioNombre, fechaOriginal, codigoCorto: corto });
  };
  for (const [i, s] of d.registrationRequests.entries()) {
    const plan = solicitudes.find((x) => x.clave === texto(s['id']));
    if (!plan) continue;
    const rec = s['resolution'];
    agregarResolucion(rec, `registrationRequests[${i}].resolution`, {
      tipoObjeto: 'registro', objetoClave: plan.clave, folio: (esObjeto(rec) ? textoONulo(rec['folio']) : null) ?? plan.folio,
      empresaClave: plan.empresaClave, apartado: plan.apartado,
    }, ['aprobada', 'rechazada']);
  }
  for (const [i, m] of d.imports.entries()) {
    const plan = importaciones.find((x) => indice.get(x) === i);
    if (!plan) continue;
    const base = { tipoObjeto: 'importacion' as const, objetoClave: plan.clave, folio: plan.folio, empresaClave: plan.empresaClave, apartado: plan.apartado };
    agregarResolucion(m['resolution'], `imports[${i}].resolution`, base, ['aprobada', 'rechazada']);
    agregarResolucion(m['anulacion'], `imports[${i}].anulacion`, base, ['anulada']);
  }
  for (const [i, c] of d.companies.entries()) {
    const empresa = empresas.at(i) as EmpresaPlan;
    for (const [j, rec] of lista(c['bajaHistory']).entries()) {
      agregarResolucion(rec, `companies[${i}].bajaHistory[${j}]`, {
        tipoObjeto: 'empresa', objetoClave: empresa.clave, folio: textoONulo(rec['folio']) ?? empresa.rtn, empresaClave: empresa.clave, apartado: null,
      }, ['baja', 'reactivacion']);
    }
  }
  resoluciones.sort((a, b) => a.fechaOriginal.localeCompare(b.fechaOriginal));

  // Bitácora del navegador: se guarda resumida (importarRespaldo).
  const bitacora: EntradaBitacora[] = d.auditLogs.map((a) => ({
    fecha: typeof a['timestamp'] === 'string' ? a['timestamp'] : '',
    usuario: typeof a['user'] === 'string' ? a['user'] : '',
    modulo: typeof a['module'] === 'string' ? a['module'] : '',
    accion: typeof a['action'] === 'string' ? a['action'] : '',
    // Las revisiones del encargado son internas: no van en la fila de la empresa, que ella puede leer.
    empresaClave: a['kind'] !== 'revision' && empresaPorClave.has(texto(a['companyId'])) ? texto(a['companyId']) : null,
  }));

  if (erroresDeMas > 0) errores.push(`Y ${erroresDeMas} errores más.`);
  const importable: ConteosImportables = {
    sustancias: sustancias.length,
    anios: anios.size,
    empresas: empresas.length,
    usuariosEmpresa: usuarios.length,
    cuotas: cuotas.length,
    asignaciones: asignaciones.length,
    solicitudes: solicitudes.length,
    importaciones: importaciones.length,
    resolucionesHistoricas: resoluciones.length,
    entradasBitacora: bitacora.length,
  };
  const plan: PlanImportacion | null = errores.length > 0 ? null : {
    sustancias, anios: [...anios].sort((a, b) => a - b), empresas, usuarios, cuotas, asignaciones, solicitudes, importaciones, resoluciones, bitacora,
  };
  return { errores, importable, omitidos, plan };
}
