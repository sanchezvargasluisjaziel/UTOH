# Diseño: solicitudes, roles, bajas lógicas y equipos usados (UTOH)

Fecha: 2026-11-29 · Alcance: **solo frontend** (sin backend) · Fuente: Word "Generar un CRUD para todos los módulos" del compañero (Jaziel) y respuestas de Julián.

## 1. Intención y porqué

El sistema es para la **Unidad Técnica de Ozono de Honduras (UTOH)**, de la SERNA. Controla las importaciones (en el sentido aduanero) de sustancias reguladas por el Protocolo de Montreal y la Enmienda de Kigali, y de los equipos que las contienen.

Hoy un administrador captura la importación y el folio sale en el momento. El compañero pide que el sistema funcione como el trámite real:

- Las empresas **solicitan** su registro, por apartado, y **solicitan** cada importación.
- Un **Jefe** aprueba o rechaza todo, con motivo y con un folio y una firma únicos.
- Nada se borra: todo se maneja con **bajas lógicas** y queda en el **historial**.

El marco legal coincide con este flujo (Acuerdo Ejecutivo 006-2012, Reglamento General sobre Uso de SAO):

- Registro de importadores (RIESAO): Arts. 3, 8 y 21 a 23. La UTOH puede denegar la inscripción (Art. 23).
- Autorización por cargamento, para un solo tipo de sustancia (Art. 26 a y b). Validez de 30 días desde la fecha estimada, sin pasar del 31 de diciembre si la sustancia tiene cupo (Art. 26 c). La UTOH tiene 72 h para pronunciarse y puede denegar (Art. 25).
- Modalidades "Importador con cuota", "Importador sin cuota" y "Caso extraordinario" (Arts. 28 a 31). Un importador con cuota no puede pasarse de ella (Art. 31).
- Prohibición de introducir equipos de refrigeración que usen SAO (Art. 70). Según el Fondo Multilateral, Honduras prohíbe importar equipos de refrigeración usados a base de HCFC.
- Formulario oficial de equipos (Anexo 4): estado nuevo o usado, modelo, fabricante, origen, tipo de SAO, cantidad por equipo y total.
- Sanciones (Art. 79): suspensión de 6 meses y cancelación del permiso de importación. Se usan como motivos de baja.

**Recordatorio de vocabulario:** "importar" siempre es la acción aduanera de ingresar mercancía a Honduras. El modal técnico "Importar BD" es otra cosa, y en la interfaz se renombra a "Cargar respaldo (JSON)" para no confundir.

## 2. Metas, no metas y anti-metas

**Metas**
1. Inicio de sesión y registro de empresa con selección de apartados. Cada apartado elegido genera una solicitud que caduca a los 5 días.
2. Cinco administradores con permisos distintos, más usuarios de empresa (un usuario por empresa).
3. Flujo de solicitud de importación empresa → Jefe, con aprobación o rechazo motivados y una firma digital única encadenada al historial.
4. Apartado de equipos dividido en **nuevos** y **usados**, para equipos completos y para partes. Bloqueo automático de usados con gas sujeto a cuota.
5. CRUD con bajas lógicas en todos los catálogos y registros.
6. Historial por empresa de todo lo que pasa con ella.
7. Botón "Exportar a Excel" (.xlsx) con todos los apartados.
8. Todas las alertas, confirmaciones y notificaciones con SweetAlert2.

**No metas**
- Backend, base de datos real, autenticación real o envío de correos.
- Validar el RTN contra el SAR o la firma electrónica oficial.
- La modalidad "Caso extraordinario" del Art. 31. Se anota para después.

**Anti-metas** (fallaría aunque funcione)
- Que parezca seguro cuando no lo es. Debe verse siempre un aviso de **modo demostración**, y DECISIONES.md debe explicar que las contraseñas y firmas en el navegador no protegen nada.
- Perder los datos ya capturados en `localStorage` al actualizar.
- Borrar físicamente un registro. Solo hay una excepción, explicada en 6.3.
- Introducir XSS al migrar a SweetAlert2 (su opción `html` inserta HTML sin escapar).

## 3. Restricciones (heredadas del proyecto)

- HTML + Tailwind CDN + JavaScript clásico (sin módulos ES ni build). Debe abrir con doble clic (`file://`) y en GitHub Pages.
- Estado en `window.appState`, persistido en `localStorage`. La clave sube a `utoh_state_v2` con migración desde `utoh_state_v1`.
- Las librerías nuevas entran por CDN con versión fija: SweetAlert2 v11 y SheetJS (xlsx).
- Todo texto capturado se escapa (`escapeHtml`, `jsArg`), como ya se hace.
- Internamente los apartados siguen siendo `'1'`, `'2'` y `'3'`, con nombres en `MODULE_NAMES`.
- Git: ramas `tipo/area/descripcion`, commits separados por unidad, en tercera persona y **sin ninguna mención a Claude**. Julián hace el push.

## 4. Enfoques considerados (simulación de usuarios sin backend)

| Enfoque | Qué es | Ventaja | Desventaja |
|---|---|---|---|
| A. Selector de rol ampliado | Cambiar de usuario desde el selector de la barra superior | Demo rápida, se prueba el flujo sin cerrar sesión | No se ve como un sistema con login |
| B. Login simulado | Pantalla de inicio de sesión y registro, sesión en `sessionStorage` | Se ve como el producto final | Probar el flujo obliga a entrar y salir de sesión |
| C. Ambos | B más un cambio rápido de usuario | Lo mejor de los dos | Un poco más de código |

**Elegido por Julián:** login y registro "normales", más el selector rápido de la opción A como herramienta de demostración. En la práctica es el enfoque C. El selector queda rotulado como "Cambiar usuario (demo)" y no pide contraseña.

## 5. Roles y permisos

| Capacidad | Jefe | Admin de apartado (×3) | Ing. en Sistemas | Empresa |
|---|---|---|---|---|
| Bandeja de solicitudes (decidir) | ✅ Todas | 👁 Solo lectura, su apartado *(decisión mía)* | ❌ No le llegan | ❌ |
| Ver los tres apartados | ✅ | Solo el suyo *(decisión mía)* | ✅ Lectura | Solo los suyos aprobados |
| Catálogo de sustancias/equipos (CRUD con baja lógica) | ✅ | ✅ Su apartado | 👁 | ❌ |
| Asignación de cuota y asignaciones | ✅ | ✅ Su apartado *(decisión mía)* | 👁 | 👁 Las suyas |
| Catálogo de empresas: editar, dar de baja, reactivar | ✅ | 👁 | 👁 | ❌ |
| Años fiscales | ✅ | ❌ | 👁 | ❌ |
| Auditoría global | ✅ | 👁 Su apartado | ✅ Lectura | ❌ |
| Historial de empresa | ✅ | 👁 | 👁 | 👁 El propio |
| Exportar Excel | ✅ Todo | Su apartado | ✅ Todo | ❌ |
| Cargar respaldo JSON / restaurar demo | ❌ | ❌ | ✅ *(decisión mía: herramienta técnica)* | ❌ |
| Solicitar importación o un apartado nuevo | ❌ | ❌ | ❌ | ✅ |
| Anular una importación aprobada (baja lógica con motivo) | ✅ | ❌ | ❌ | ❌ |

Usuarios de demostración precargados: `jefe`, `admin.cuota`, `admin.sincuota`, `admin.equipos`, `ing.sistemas` y un usuario por empresa demo. Todos con contraseña `Demo2026!`, que aparece en la pantalla de login como pista de demo.

## 6. Diseño

### 6.1 Inicio de sesión, registro y sesión

- **Pantalla de login** de página completa antes del sistema: usuario o correo, contraseña y botón "Entrar". Abajo, el enlace "¿Tu empresa no está registrada? Solicita tu registro" y el aviso de demo.
- **Registro de empresa:** razón social, RTN, representante legal, correo (será el usuario), teléfono, dirección, contraseña y confirmación, y casillas de apartados (al menos una), cada una con una línea que explica qué cubre.
- Al enviar se muestra una alerta SweetAlert: "Solicitud enviada. Un administrador debe verificar tu registro. Tienes hasta el *dd/mm/aaaa hh:mm* (5 días)".
- **Login de una empresa sin apartado aprobado:** no entra. SweetAlert explica el estado: pendiente (con fecha de vencimiento), rechazada (con el motivo del Jefe) o vencida (puede volver a solicitar).
- **RTN** (confirmado por el compañero el 29-nov): estándar de Honduras, 14 dígitos (4 del municipio, 4 del año y 6 consecutivos). Se acepta con o sin guiones y se guarda siempre como `0000-0000-000000`. Sigue siendo único, comparado sin guiones. Aplica al registro y a la edición. Al migrar, las empresas existentes que no cumplan el formato se marcan con el aviso "RTN por corregir" y no se bloquean. Reemplaza la regla anterior de 3 a 30 caracteres en `validateCompanyData`.
- **Contraseñas:** se guardan como SHA-256 con sal (`crypto.subtle`), nunca en texto plano. Los usuarios de demo y los migrados traen su sal y su hash de `Demo2026!` **precalculados** en el código.
  - `file://`, `localhost` y GitHub Pages (https) son contextos seguros, donde `crypto.subtle` existe.
  - Si no existe (por ejemplo, al entrar por la IP de la red local), el login y el registro muestran un SweetAlert que explica abrirlo con doble clic, en localhost o en la liga publicada *(decisión mía)*.
  - Aun así, en DECISIONES.md queda dicho que esto no es seguridad real.
- **Usuario de cada empresa migrada o de demo:** el nombre en minúsculas, sin acentos ni signos, unido con puntos (por ejemplo `friomax.sa`), con contraseña `Demo2026!`. La pantalla de login lista los usuarios de demo.
- **Notificaciones en vivo:** solo dentro de la misma pestaña, cuando se cambia de usuario con el selector de demo. No se sincronizan pestañas *(decisión mía)*.
- **Sesión** en `sessionStorage` (id de usuario), con "Cerrar sesión" en la barra superior. El selector "Cambiar usuario (demo)" reemplaza al actual y cambia la sesión sin contraseña.
- Se registra en el historial cada inicio de sesión de una empresa.

### 6.2 Modelo de datos (v2)

```
users:     { id, username, email, passwordHash, salt, role: 'jefe'|'admin1'|'admin2'|'admin3'|'ing'|'empresa', companyId?, active, createdAt }
companies: { id, name, rtn, legalRep, email, phone, address, status: 'pendiente'|'activa'|'sin_registro'|'baja', baja?: {at, by, reason}, assignments?, createdAt }
registrationRequests: { id, folio: 'SOL-REG-2026-000123', companyId, module, status: 'pendiente'|'aprobada'|'rechazada'|'vencida'|'cancelada',
                        createdAt, expiresAt (createdAt + 5 días), resolution?: {by, at, reason, signature} }
imports:   (los campos actuales) + { companyId, requestFolio: 'SOL-IMP-2026-M1-000045', status: 'pendiente'|'aprobada'|'rechazada'|'cancelada'|'anulada',
                        requestedBy, requestedAt, resolution?: {by, at, reason, signature}, anulacion?: {by, at, reason},
                        // solo apartado 3:
                        condition: 'nuevo'|'usado', itemKind: 'equipo'|'parte', brand, origin, gasSubstanceId|null, gasLabel, gasChargeKg? }
substances: (los actuales) + { active, baja?, kind?: 'equipo'|'parte' (apartado 3) }
quotas:    (los actuales) + { active, baja? }
fiscalYears: sin cambios
auditLogs: (los actuales) + { companyId?, module?, kind } — también sirve como historial de empresa
counters:  { regReq, impReq, resolution } — consecutivos de folios
```

- Las relaciones nuevas usan `companyId`. Se conserva `company` (nombre) en importaciones y cuotas, porque las vistas y el QR actuales lo usan, y el renombrado existente ya lo actualiza en cascada.
- **Firma de resolución:** SHA-256 de `folio|requestId|decisión|motivo|usuario|timestamp|firmaAnterior`. Cada firma depende de la anterior, así que forma una cadena con el historial: ese es el "código/firma único del historial" del Word. Se muestra abreviada (por ejemplo `A1F3-9C0E-…`) con opción de copiarla completa. Queda dicho que en el navegador sirve para detectar cambios por accidente, no por mala fe.
  - **"Folio del Jefe" = firma digital** (confirmado por el compañero el 29-nov): las resoluciones no llevan consecutivo. Se identifican por su firma, mostrada como código corto `FD-XXXX-XXXX-XXXX-XXXX` (los primeros 16 hexadecimales del SHA-256, en mayúsculas) y copiable completa.
  - Hay **una sola cadena global** *(decisión mía)*. La última firma se guarda en `appState.signatureChain = { last, count }`. Se firman las resoluciones de registro, las de importación, las anulaciones y las bajas o reactivaciones de empresa.
  - Los registros migrados llevan `signature: null` y `migrated: true`. La cadena empieza en `GENESIS` con la primera firma nueva.
  - Como `crypto.subtle` es asíncrono, las firmas se calculan en una cola de promesas (`signQueue`), una a la vez. El botón de decidir se desactiva mientras tanto.
- **Folios** *(decisión mía)*. `counters` pasa a ser un mapa por clave: `{ 'SOL-REG-2026': 12, 'SOL-IMP-2026-M1': 45 }`.
  - `SOL-REG` usa el año calendario de la fecha en que se crea.
  - `SOL-IMP` usa el año fiscal de la fecha de orden, igual que el folio UTOH actual.
  - Cada consecutivo se reinicia con cada clave nueva y lleva 6 dígitos.
  - El folio UTOH del QR mantiene su formato y su generación actual.

### 6.3 Solicitudes de registro por apartado

- Cada casilla marcada en el registro crea una `registrationRequest` con su propio vencimiento de 5 días. Una empresa ya activa puede pedir otro apartado desde su portal.
- El vencimiento se revisa al iniciar, en cada `renderAll` y con un temporizador de 60 s.
- **Al vencer** (el Word dice "se elimina la petición"): la solicitud pasa a `vencida` (eliminada de forma lógica), sale de la bandeja y se anota en el historial.
- **Sin borrado físico** *(decisión mía)*. Si una empresa queda sin ningún apartado aprobado y sus solicitudes vencieron o fueron rechazadas, la empresa pasa a `status: 'sin_registro'` y su usuario queda inactivo. Nada se borra y los `companyId` del historial siguen válidos. La regla de RTN y correo únicos solo considera empresas `pendiente`, `activa` o `baja`. Una empresa `sin_registro` puede volver a registrarse con el mismo RTN y correo: se **reutiliza** el mismo registro de `companies` (se actualizan sus datos y su contraseña) y su historial sigue completo. Una empresa dada de `baja` no puede volver a registrarse: debe reactivarla el Jefe.
- **Rechazo** con motivo obligatorio. **Aprobación** con motivo obligatorio (confirmado por el compañero) y un texto sugerido editable ("Cumple requisitos del Art. 8 del Acuerdo 006-2012"). La empresa queda `activa` cuando se le aprueba su primer apartado.
- Ese registro aprobado habilita **solo ese apartado**: en él la empresa puede solicitar importaciones. En "sujetas a cuota" además necesita una cuota del año, como hoy.

### 6.4 Solicitudes de importación

- La empresa solicita desde su portal con el formulario actual, ampliado para el apartado 3 (ver 6.5). Solo ve los apartados que tiene aprobados.
- **Validaciones al solicitar:** las actuales y la regla de usados. Además se **bloquea** la solicitud si excede la cuota restante descontando lo pendiente (cuota − aprobado − pendiente), en TM o en TCO₂eq, como hoy *(decisión mía; Art. 29: no se conceden autorizaciones una vez agotada la cuota)*. Así, la suma de las solicitudes pendientes nunca pasa de la cuota.
- **Al aprobar:** se revalida la cuota con lo aprobado. Si excede, la aprobación se bloquea con SweetAlert. Se genera la firma digital y el folio UTOH del QR (el formato actual `UTOH-AAAA-Mn-xxxxxx`).
- **Al rechazar:** motivo obligatorio y firma digital. No se emite QR.
- **Cuota:** solo restan las importaciones aprobadas. `getQuotaBalance` cuenta solo `status === 'aprobada'` y agrega `pendingTM` y `pendingCO2` ("comprometida").
- **Vigencia** de la autorización (informativa, Art. 26 c): fecha estimada de llegada + 30 días, nunca después del 31/12 en "sujetas a cuota". Se muestra en el comprobante.
- La empresa puede **cancelar** una solicitud pendiente. Las aprobadas y rechazadas no se editan. Para corregir, el Jefe **anula** (baja lógica con motivo) y la empresa solicita de nuevo.
- **Comprobante:** con el diseño actual, más un bloque "Resolución" (estado, motivo, Jefe, fecha y firma digital). Si fue rechazada, el comprobante se titula "Resolución de rechazo" y no lleva QR.
- **QR y `verificar.html`** *(decisión mía)*: el QR guarda el estado **del momento en que se emitió**. Al payload actual se le agregan los campos opcionales `st` (estado) y `fd` (código corto de la firma digital), y los QR ya impresos siguen funcionando porque esos campos se pueden omitir. La página muestra "Estado al emitir: Aprobada" y el aviso de que una anulación posterior solo se ve en el sistema. Si la página está en el mismo origen y encuentra `utoh_state_v2`, compara y avisa si el estado actual es distinto.
- **Tablas de los apartados** (imagen 2 del Word): columna Estado con insignia (Pendiente, Aprobada, Rechazada, Anulada). Al pasar el cursor o hacer clic se ve el motivo. Filtro por estado.

### 6.5 Equipos y aparatos: nuevos y usados

- La vista del apartado 3 (imagen 4 del Word) se divide en dos pestañas internas, **Equipos nuevos** y **Equipos usados**, cada una con su tabla de empresas y de movimientos. Un filtro "Equipos completos / Partes y repuestos" aplica a ambas.
- El catálogo marca `kind: 'parte'` en compresores, unidad evaporadora y unidad condensadora (e15 a e17). Lo demás es `equipo`.
- **Formulario del apartado 3** (según el Anexo 4): estado (nuevo o usado), tipo (equipo o parte), categoría arancelaria, descripción o modelo, marca o fabricante, país de origen, gas que contiene, carga por unidad en kg (opcional) y cantidad.
- El **gas** se elige de una lista: sustancias del apartado 1 (rotuladas "sujeta a cuota"), sustancias del apartado 2 y "Otro gas no regulado / sin gas" con texto libre. Reemplaza al texto libre y al selector "Regulado / No regulado", que ahora se deduce solo.
- **Regla:**
  - Nuevo → pasa a solicitud normal.
  - Usado con gas del apartado 1 (sujeto a cuota) → **bloqueado**: SweetAlert de error que cita la prohibición, y la solicitud no se crea.
  - Usado con cualquier otro gas → pasa a solicitud normal.
  - Lo mismo aplica a partes.
- Los registros antiguos sin `condition` se migran como `nuevo` y `equipo` o `parte` según el catálogo.

### 6.6 Bajas lógicas (CRUD)

- Los botones "Eliminar" pasan a ser **"Dar de baja"**, con motivo obligatorio (SweetAlert con área de texto) y **"Reactivar"**. Lo dado de baja se oculta por defecto y aparece con el filtro "Mostrar bajas".
- Motivos sugeridos para empresas: "Suspensión 6 meses (Art. 79 d)", "Cancelación definitiva (Art. 79 f)", "A solicitud de la empresa" u "Otro".
- Dar de baja una empresa no toca sus cuotas ni sus importaciones. Su usuario queda inactivo y ya no puede entrar ni solicitar.
- Las reglas de integridad actuales se conservan como regla de "no dar de baja si…". Por ejemplo, una cuota con importaciones aprobadas no se da de baja.
- Se eliminan "Vaciar movimientos" (borraba datos) y "Dejar el Sistema en Blanco". "Restaurar datos de demostración" queda solo para Ing. en Sistemas. *(Decisión mía.)*

### 6.7 Historial por empresa

- Se reutiliza `auditLogs`, agregando `companyId`. Todo lo relacionado con una empresa queda ligado a ella: registro, solicitudes, resoluciones, vencimientos, cancelaciones, anulaciones, ediciones de nombre o RTN, bajas, reactivaciones, cuotas y asignaciones, e inicios de sesión.
- Vista "Historial" accesible desde el Catálogo de Empresas (botón por empresa) y como sección "Mi historial" en el portal de la empresa. Es una línea de tiempo con filtros por tipo y periodo, que se puede imprimir.

### 6.8 Bandeja de solicitudes (nueva pestaña "Solicitudes")

- Visible para el Jefe (decide) y para los admins de apartado (solo lectura, su apartado). Muestra un contador en la barra lateral.
- Dos secciones: **Registro de empresas** (con tiempo restante antes de vencer) y **Importaciones**. Filtros por apartado y estado.
- El detalle se abre en un modal con los datos de la solicitud, el impacto en la cuota (antes y después) y las reglas que pasan o fallan. Botones "Aprobar" y "Rechazar", ambos con motivo.
- Notificaciones (toasts de SweetAlert):
  - Al Jefe al entrar: "Tienes N solicitudes pendientes".
  - A la empresa al entrar: sus solicitudes resueltas desde su último inicio de sesión.
  - En la sesión activa: una al resolverse algo.

### 6.9 Navegación por rol

- **Jefe:** Solicitudes, Asignación de Cuota, los 3 apartados, Catálogo de Empresas, Catálogo de Sustancias, Años Fiscales y Auditoría.
- **Admin de apartado:** Solicitudes (lectura), su apartado, Asignación de Cuota (filtrada a su apartado), Catálogo de Sustancias (su apartado), Catálogo de Empresas (lectura) y su Auditoría.
- **Ing. en Sistemas:** todo en lectura, más Herramientas (cargar respaldo, restaurar demo, exportar).
- **Empresa:** Mi Portal (cuotas, mis apartados con estado, solicitar importación, solicitar otro apartado, comprobantes y resoluciones) y Mi historial.
- El selector global de "Monitoreo Personal (Empresas)" desaparece: lo reemplaza el inicio de sesión de la empresa.

### 6.10 SweetAlert2

- Se carga `sweetalert2@11` por CDN.
- `customAlert`, `customConfirm` y `showToast` se reescriben encima de `Swal.fire` y de un `Swal.mixin` para toasts, conservando sus nombres para no tocar a todos los que los llaman. Se agrega `askReason(title, {suggested})`, que devuelve una promesa con el motivo y lo valida como obligatorio.
- El modal `custom-dialog-modal` se retira.
- Seguridad: usar `text:` siempre que se pueda. Si hace falta `html:`, todo dato dinámico pasa por `escapeHtml`.

### 6.11 Exportar a Excel

- SheetJS (xlsx) por CDN, generado en el navegador con el botón "Exportar a Excel" de la barra superior.
- Hojas: Empresas, Solicitudes de registro, Cuotas, Sujetas a cuota, Sin cuota, Equipos (con estado y tipo), Usuarios (sin hashes) e Historial. Incluye las bajas, con una columna de estado.
- Nombre del archivo: `UTOH_respaldo_AAAA-MM-DD.xlsx`. Los admins de apartado solo exportan las hojas de su apartado.
- Seguridad: neutralizar la inyección de fórmulas. A todo texto que empiece con `=`, `+`, `-`, `@`, tabulador o retorno de carro se le antepone un apóstrofo.

### 6.12 Migración v1 → v2

Al iniciar, si existe `utoh_state_v1` y no existe `v2`:
- Empresas → `activa`. Se crea un usuario de demo por empresa y `registrationRequests` aprobadas por cada apartado que hoy tiene (cuotas, asignaciones o importaciones; ver `companyModules`), con la resolución "Migrado de la versión anterior".
- Importaciones → `aprobada`, con `companyId` y una resolución "Migrada" sin firma encadenada (se marca así).
- Catálogo → `active: true` y `kind` en el apartado 3.
- Se conserva `v1` intacta como respaldo.

### 6.13 DECISIONES.md

Agregar la sección "Cambios pedidos el 29 de noviembre (cuarta ronda)" en lenguaje no técnico, y las preguntas para el compañero (ver 7).

## 7. Decisiones mías que Julián debe revisar (y preguntas para el compañero)

1. Los admins de apartado ven solo su apartado y administran su catálogo y sus cuotas, pero no deciden.
2. Ing. en Sistemas tiene las herramientas técnicas (respaldo y restaurar demo).
3. No hay borrado físico. Una empresa con todos sus apartados vencidos o rechazados queda `sin_registro` y puede volver a registrarse con el mismo RTN y correo.
4. Motivo obligatorio también al aprobar, con un texto sugerido (confirmado por el compañero el 29-nov).
5. "Caso extraordinario" (Art. 31) queda fuera por ahora.
6. Se quitan "Vaciar movimientos" y "Dejar el Sistema en Blanco".
7. Una sola cadena global de firmas. Folios de solicitud con consecutivo por tipo y año (las resoluciones no llevan folio, solo firma).
8. El QR guarda el estado del momento en que se emitió, y es compatible con los QR ya impresos.
9. Al solicitar se bloquea si se excede la cuota descontando lo pendiente.
10. Las notificaciones en vivo funcionan solo dentro de la misma pestaña.
11. Confirmado por el compañero el 29-nov: el "folio del Jefe" no tiene formato, es la firma digital; el motivo es obligatorio al aprobar y al rechazar; el RTN es el estándar de Honduras de 14 dígitos (ver 6.1).

## 8. Lo que queda al constructor

- Cómo dividir los archivos nuevos (por ejemplo `js/core/auth.js`, `js/core/permissions.js`, `js/views/requests.js`, `js/views/login.js`, `js/views/history.js`, `js/services/export-xlsx.js`) y el orden de carga.
- El estilo visual de las pantallas nuevas, que debe seguir el estilo actual (Tailwind, paleta indigo, purple y emerald).
- La división en commits por unidad de trabajo y la rama (`feat/frontend/solicitudes-y-roles`, sugerida).
- Las pruebas con Playwright sobre `python -m http.server`, cuidando la caché de los `.js` (ver la nota del proyecto en el vault).
