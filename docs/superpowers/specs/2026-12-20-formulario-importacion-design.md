# Formulario oficial de solicitud de importación — Diseño

**Fecha:** 2026-12-20 · **Rama:** `feat/fullstack/formulario-importacion`

## Por qué
La UTOH recibe hoy las solicitudes en el Excel "Formulario de Solicitud de Importación de Sustancias 2026".
Jaziel indicó que esos formularios son los que se usan para registrar las importaciones. La aplicación debe
pedir los mismos datos y recibir los documentos que exigen los requisitos 2026.

**Fuentes:** el Excel de sustancias (hoja "HOJA DE SOLICITUD" y la hoja oculta "MODELO", que es la autorización)
y los PDF "REQUISITOS IMPORTACION SUSTANCIAS 2026" y "REQUISITOS IMPORTACION EQUIPOS 2026".
**Supuesto:** el Excel de equipos no se tuvo a la vista. El apartado 3 conserva sus campos actuales y suma las
secciones comunes (solicitante, proveedor, transporte, ingreso y documentos). Se ajusta cuando llegue ese Excel.

## Enfoques
1. **Formulario por secciones dentro de la aplicación (elegido):** valida los datos y descuenta la cuota sola.
2. Subir el Excel lleno: rápido, pero nadie valida los datos y habría que recapturar la cantidad.
3. Tablas relacionales por sección: más migraciones sin beneficio; los datos no cambian después de enviados.

## Reglas
- La API es la autoridad; la demostración aplica las mismas reglas y los mismos mensajes.
- `formulario` es obligatorio en toda solicitud nueva. Las importaciones anteriores y las de un respaldo pueden
  no tenerlo (`null`) y se siguen mostrando ("Solicitud anterior al formulario").
- Datos de la empresa (nombre, RTN, dirección, correo, teléfono): se muestran, no se vuelven a pedir.
- Apartados 1 y 2: la cantidad se calcula con los envases. `cantidad` (TM) = suma(cantidad × pesoKg) / 1000.
  La API recalcula y rechaza con 400 si la `cantidad` recibida no coincide (tolerancia 1e-6).
  La cantidad admite hasta **5 decimales** de TM (10 g); la cuota asignada sigue con 2. Nada que sume o compare
  TM puede redondear a 2 decimales. El TCO₂eq se guarda y se compara exacto y solo se redondea a 2 decimales al
  mostrarlo: redondear cada importación impedía aprobar la última de las que suman justo la cuota.
- El Excel deja fuera del total la primera fila de latas; aquí todos los envases cuentan.
- Los datos y los documentos no se pueden modificar ni borrar después de enviados.
- El nombre y el DNI de la persona autorizada son datos personales: se guardan cifrados (como los de la empresa) y
  no salen en el comprobante, la verificación pública, la bitácora ni las exportaciones.

## Contrato: `formulario` (POST /api/v1/importaciones y respuesta de importaciones)
```ts
formulario: {
  personaAutorizada: string,        // 1..150
  dniAutorizada: string,            // ^[0-9A-Za-z-]{5,20}$
  sustancia: null | {               // obligatoria en apartados 1 y 2; null en el 3
    tipo: 'pura' | 'mezcla',
    codigoAshrae: string,           // 1..50
    nombreQuimico: string,          // 1..150
    nombreComercial: string,        // 1..150
    tipoUso: string,                // 1..100
    fabricante: string,             // 1..150
    paisFabricacion: string,        // 1..100
  },
  envases: null | Array<{           // obligatorio en 1 y 2 (1..10 renglones); null en el 3
    tipo: 'lata' | 'cilindro' | 'barril' | 'otro',
    descripcion: string | null,     // obligatoria (1..100) si tipo = 'otro'; null en los demás
    cantidad: number,               // entero 1..1,000,000
    pesoKg: number,                 // > 0, <= 100,000, máximo 2 decimales
  }>,
  paisProcedencia: string,          // 1..100
  proveedor: { nombre: string /*150*/, direccion: string /*300*/, correo: string /*correo válido, 150*/, factura: string /*100*/ },
  transporte: { medio: 'maritimo' | 'terrestre' | 'aereo', puertoEmbarque: string /*150*/ },
  ingreso: {
    aduanaIngreso: string, aduanaAforo: string,   // 1..150
    almacenFiscal: string | null,                 // opcional, 150
    agenciaAduanera: string,                      // 1..150
    transitoInterno: boolean,
    destinoFinal: string | null,                  // obligatorio (1..200) si transitoInterno; null si no
  },
}
```
La respuesta trae `formulario` (o `null`) y `adjuntos: Array<{ id, tipo, nombre, mime, tamano, creadoEn }>`.
`fechaLlegada` es obligatoria en solicitudes nuevas ("Fecha prevista de llegada al país").
Los espacios de los extremos se quitan. Quien no puede ver los datos sensibles de la empresa recibe
`personaAutorizada` y `dniAutorizada` en `null`.

Mensajes (iguales en API y demostración): `Falta: <etiqueta>.` para un dato vacío y `<etiqueta> no es válido.` para uno
incorrecto. Etiquetas, en este orden de validación: "Nombre de la persona autorizada", "DNI de la persona autorizada", "Tipo de sustancia",
"Código ASHRAE", "Nombre químico", "Nombre comercial", "Tipo de uso", "Fabricante", "País de fabricación",
"Presentación (envases)", "Tipo de envase", "Descripción del envase", "Cantidad de envases", "Peso neto por envase",
"País de procedencia", "Proveedor", "Dirección del proveedor", "Correo del proveedor", "Número de factura",
"Medio de transporte", "Puerto de embarque", "Aduana de ingreso", "Aduana de aforo", "Almacén fiscal", "Agencia aduanera",
"Tránsito interno", "Destino final". `cantidad` distinta: "La cantidad no coincide con los envases capturados."

## Contrato: documentos
- `POST /api/v1/importaciones/:id/adjuntos?tipo=<tipo>&nombre=<nombre>` con el archivo como cuerpo y su `Content-Type`
  (`application/pdf`, `image/jpeg`, `image/png`). Responde 201 con el adjunto (sin contenido).
  Solo la empresa dueña y solo con la solicitud pendiente. Máximo 5 MB por archivo y 10 por solicitud.
  El servidor revisa los primeros bytes: si no corresponden al tipo declarado, 400.
- `GET /api/v1/importaciones/:id/adjuntos/:adjuntoId`: descarga (`Content-Disposition: attachment`, `nosniff`, `no-store`)
  para quien puede ver la importación y sus datos sensibles; si no, 404.
- `tipo`: `factura` (factura o proforma), `ficha` (ficha de seguridad en 1 y 2; ficha técnica en 3), `taller` (constancia de
  taller), `contrato` (contrato de servicios técnicos), `poder` (poder e identidad de la persona autorizada), `otro`.
- `factura` y `ficha` son los esperados en cada importación. Si faltan, el jefe ve un aviso antes de resolver;
  no se bloquea: la decisión es suya.
- Se guardan en la base, cifrados, con su SHA-256. Mensajes: "El archivo debe ser PDF, JPG o PNG.",
  "El archivo no puede pesar más de 5 MB.", "La solicitud ya tiene 10 documentos.",
  "Solo se pueden agregar documentos a una solicitud pendiente."
- Cada servidor recibe a la vez hasta 4 archivos por empresa y 12 en total; los demás reciben 429 y se reintentan.
- Demostración: no guarda archivos; registra nombre, tipo y tamaño, y lo avisa.

## Pantallas
- **Empresa:** el modal de solicitud se organiza en secciones numeradas como el Excel (solicitante, sustancia o equipo,
  presentación, proveedor y transporte, ingreso al país, documentos). Renglones de envases con peso total por renglón y
  total en kg y TM. Si falla la subida de un documento, la solicitud ya enviada se conserva y se puede
  reintentar desde "Agregar documentos" en sus solicitudes pendientes.
- **Jefe y administradores:** el detalle muestra todas las secciones y la lista de documentos. Solo el jefe y la empresa
  dueña ven a la persona autorizada y descargan los archivos.
- **Comprobante:** agrega sustancia, presentación, proveedor, transporte e ingreso, y las condiciones de la hoja MODELO.
- **Exportación a Excel** (demostración y servidor): columnas de proveedor, factura, medio de transporte y aduana de ingreso.

## Fuera de alcance
Documentos de la primera inscripción de la empresa (escritura, RTN, permiso de operación, etc.), registro de talleres
y agencias aduaneras, y colores o tipografía: dependen de respuestas de Jaziel y la UTOH.
