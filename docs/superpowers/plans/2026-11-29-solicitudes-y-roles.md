# Solicitudes, roles, bajas lógicas y equipos usados: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el sistema UTOH funcione como el trámite real: empresas que se autorregistran por apartado y solicitan importaciones, un Jefe que aprueba o rechaza con motivo y firma digital, roles, bajas lógicas, historial por empresa, equipos nuevos y usados, SweetAlert2 y exportación a Excel. Todo en el frontend.

**Architecture:** Se conserva el JavaScript clásico (sin módulos ni build). La lógica nueva vive en archivos pequeños de `js/core/` y `js/services/` que exponen funciones en `window` y no tocan el DOM, para que se puedan probar en Node. Las vistas (`js/views/`) solo arman HTML con esas funciones. El estado sube a `utoh_state_v2` con una migración pura desde `v1`.

**Tech Stack:** HTML, Tailwind CDN, JavaScript clásico, `localStorage` y `sessionStorage`, `crypto.subtle` (SHA-256), SweetAlert2 11 y SheetJS 0.20.3 por CDN, y QRious (ya existe). Pruebas: `node --test` (Node 22) con un arnés `vm`, y una prueba de humo final con Playwright sobre `python -m http.server`.

**Spec:** `docs/superpowers/specs/2026-11-29-solicitudes-roles-design.md` (leerla completa antes de cada tarea; este plan cita sus secciones como §).

## Global Constraints

- JavaScript clásico: cada archivo nuevo se carga con `<script src>` en `index.html`, expone su API en `window.*` y no usa `import`/`export`. Debe funcionar con `file://` y en GitHub Pages.
- Clave de estado: `utoh_state_v2`. `utoh_state_v1` nunca se borra ni se modifica.
- `PERSISTED_KEYS = ['companies','substances','fiscalYears','quotas','imports','auditLogs','users','registrationRequests','counters','signatureChain']`. `counters` es objeto y `signatureChain` es objeto `{ last, count }`; el resto son arreglos.
- CDN fijos: `https://cdn.jsdelivr.net/npm/sweetalert2@11` y `https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js`.
- Todo dato capturado que entre a HTML pasa por `escapeHtml`; en atributos `onclick` por `jsArg`. En SweetAlert se usa `text:`; si hace falta `html:`, todo dato dinámico va escapado.
- Nada se borra físicamente: bajas lógicas (`active:false` + `baja:{at,by,reason}` o `status`). Una empresa `sin_registro` que vuelve a registrarse reutiliza su mismo registro (§6.3).
- Motivo obligatorio en aprobar, rechazar, dar de baja, reactivar y anular.
- Contraseña de demo `Demo2026!` para todos los usuarios precargados y migrados.
- Apartados internos `'1'`, `'2'`, `'3'`; nombres desde `MODULE_NAMES`.
- RTN: 14 dígitos, se guarda como `0000-0000-000000`, único comparado sin guiones.
- Folios: `SOL-REG-AAAA-NNNNNN` (año calendario de creación) y `SOL-IMP-AAAA-Mn-NNNNNN` (año fiscal de la fecha de orden), 6 dígitos. El folio UTOH del QR (`UTOH-AAAA-Mn-xxxxxx`) no cambia.
- Firma: SHA-256 hex de `folio|requestId|decision|reason|username|timestampISO|prev`, con `prev = signatureChain.last || 'GENESIS'`. Código corto `FD-` + primeros 16 hex en mayúsculas en grupos de 4 (`FD-A1F3-9C0E-77B2-04DD`).
- Vencimiento de solicitud de registro: `createdAt + 5 * 24 * 60 * 60 * 1000` ms.
- Siempre visible un aviso "Modo demostración: los datos viven en este navegador y las contraseñas y firmas no ofrecen seguridad real".
- Textos de interfaz en español de México o neutro, sin voseo.
- **Git:** no se hace ningún commit ni push. Al terminar cada tarea se guarda su parche (ver "Cómo se cierra cada tarea"). Los mensajes de commit van en tercera persona y sin ninguna mención a Claude.

## Cómo se cierra cada tarea (en lugar de commit)

Rama de trabajo: `feat/frontend/solicitudes-y-roles` (ya creada desde `main`).

Al terminar y aprobar la revisión de la tarea N, el controlador (no el subagente) guarda el parche y deja todo en el índice:

```bash
git add -N -- . ':!.serena'
git diff > .git/utoh-patches/NN-nombre.patch
git add -A -- . ':!.serena'
```

El parche solo contiene lo que cambió desde la tarea anterior, porque lo anterior ya quedó en el índice. Así `git diff` sin argumentos siempre muestra solo la tarea en curso. Al final, Julián recibe los comandos `git reset`, `git apply --cached .git/utoh-patches/NN.patch` y `git commit` por cada tarea. Los mensajes de commit sugeridos están en cada tarea.

## Arnés de pruebas

`tests/harness.js` (Tarea 1) expone `loadApp(files, opts) -> context`: crea un contexto `vm` donde `window === globalThis`, con `localStorage` y `sessionStorage` en memoria (`opts.localStorage` permite precargar claves), `document` mínimo (`getElementById` devuelve `null`, `addEventListener` no hace nada), `crypto` y `TextEncoder` de Node, un `Swal` falso que registra sus llamadas en `context.__swalCalls` y resuelve con `opts.swalResult` (por defecto `{ isConfirmed: true, value: '' }`), y `Date.now` fijo si se pasa `opts.now`. Carga los archivos en el orden dado. `DEFAULT_FILES` es la lista de scripts de `index.html` sin vistas ni modales que toquen el DOM al cargar.

Correr: `node --test tests/` desde la raíz. Cada tarea agrega su archivo `tests/NN-*.test.js`.

## Review Focus

1. **Datos v1 reales de Julián o de Jaziel en `localStorage`** con empresas sin RTN válido, importaciones sin `company` en el catálogo o cuotas de empresas renombradas: la migración no debe fallar ni perder nada; lo que no cuadre queda marcado, no descartado. Prueba en la Tarea 2 (`migrate tolerates dirty v1`).
2. **Doble clic en "Aprobar"** mientras se calcula la firma (asíncrona): no debe generar dos resoluciones ni avanzar dos veces la cadena. Prueba en la Tarea 5 (`signQueue serializes`) y en la Tarea 7 (`resolve twice is rejected`).
3. **Abrir la página por IP de red local** (sin `crypto.subtle`): login y registro muestran el SweetAlert explicativo en vez de romperse. Prueba en la Tarea 3 (`login without subtle`).
4. **Solicitudes pendientes que juntas exceden la cuota**: la segunda se bloquea al solicitar y, si se aprobó algo entre tanto, la aprobación se revalida. Prueba en la Tarea 7 (`pending counts against quota`).
5. **Texto con `<img onerror>` o `=HYPERLINK(...)` en razón social o motivo**: no se ejecuta en SweetAlert, tablas, historial ni comprobante, y en Excel sale como texto. Pruebas en la Tarea 1 (`swal uses text`) y en la Tarea 13 (`sanitizeCell`).

---

### Task 1: Arnés de pruebas y capa SweetAlert2

**Files:**
- Create: `tests/harness.js`, `tests/01-ui.test.js`
- Modify: `js/core/ui.js` (reescritura), `index.html` (CDN de SweetAlert2 en `<head>`; quitar `#custom-dialog-modal` y `#toast-container` si ya no se usa)

**Interfaces:**
- Produces: `customAlert(title, message, icon='info') -> Promise<void>`, `customConfirm(title, message, onConfirm?, opts?) -> Promise<boolean>` (si se pasa `onConfirm`, se llama al confirmar; `opts.confirmText`, `opts.icon`), `showToast(msg, icon='success') -> void`, `askReason(title, { suggested='', label='Motivo', confirmText='Confirmar', options=null }) -> Promise<string|null>` (`null` si se cancela; `options` es una lista de motivos sugeridos que se ofrecen como `input:'select'` más "Otro", que abre un textarea). `loadApp(files, opts)` y `DEFAULT_FILES` del arnés.

- [ ] **Step 1: Escribir `tests/harness.js`** con la forma descrita en "Arnés de pruebas".
- [ ] **Step 2: Escribir la prueba que falla** `tests/01-ui.test.js`:
  - `swal uses text`: `customAlert('T', '<img src=x onerror=alert(1)>')` llama a `Swal.fire` con `text` igual al mensaje y sin `html`.
  - `confirm resolves boolean`: con `swalResult {isConfirmed:false}`, `await customConfirm('T','M', cb)` es `false` y `cb` no se llamó.
  - `askReason requires text`: el `inputValidator` que recibe `Swal.fire` devuelve un texto de error para `'   '` y un valor falso para `'ok'`; con `swalResult {isConfirmed:true, value:'  Cumple  '}` resuelve `'Cumple'`; con `isConfirmed:false`, `null`.
  - `toast uses mixin`: `showToast('x')` llama a `Swal.mixin` una sola vez (se reutiliza) con `toast:true, position:'top-end', timer:3000`.
- [ ] **Step 3: Correr** `node --test tests/01-ui.test.js` → FAIL.
- [ ] **Step 4: Implementar** en `js/core/ui.js`. El toast usa `Swal.mixin({toast:true, position:'top-end', showConfirmButton:false, timer:3000, timerProgressBar:true, didOpen: t => { t.onmouseenter = Swal.stopTimer; t.onmouseleave = Swal.resumeTimer; }})`. Si `Swal` no existe (CDN caído), recurrir a `alert`/`confirm` nativos. Colores de botón: indigo `#4f46e5` para confirmar, rojo `#dc2626` cuando `opts.danger`.
- [ ] **Step 5: Correr** `node --test tests/` → PASS. Abrir `index.html` y comprobar que "Eliminar" de cualquier fila muestra un SweetAlert.
- [ ] **Step 6: Cerrar la tarea.** Commit sugerido: `Reemplaza los diálogos propios por SweetAlert2 y agrega arnés de pruebas` (cuerpo: CDN, `askReason`, retiro de `custom-dialog-modal`, arnés `node --test`).

### Task 2: Modelo de datos v2, RTN y migración

**Files:**
- Create: `js/core/migrate.js`, `tests/02-migrate.test.js`
- Modify: `js/core/storage.js` (clave v2, `PERSISTED_KEYS`, validación de `counters`/`signatureChain` como objetos, `resetToDemoData` borra solo v2), `js/core/state.js` (estado inicial v2; al hidratar: si hay v2 se usa; si no y hay v1 se llama `migrateV1toV2`; si no hay nada, demo v2), `js/data/demo-data.js` (empresas con `legalRep,email,phone,address,status:'activa',createdAt`), `js/core/validators.js` (RTN), `js/data/substances-catalog.js` (`active:true` y `kind`), `index.html` (cargar `migrate.js` después de `storage.js`)

**Interfaces:**
- Produces: `normalizeRTN(rtn) -> string` (solo dígitos), `formatRTN(rtn) -> string|null` (`'0801199010000'+'1'` → `'0801-1990-100001'`; `null` si no son 14 dígitos), `validateCompanyData({ name, rtn, email?, excludeId })` (14 dígitos; unicidad de nombre, RTN y correo solo contra empresas con `status` en `pendiente|activa|baja`), `migrateV1toV2(v1, { demoUsers }) -> v2State`, `buildDemoStateV2() -> v2State`, `companyUsername(name) -> string` (minúsculas, sin acentos, se quitan los puntos, todo lo demás no alfanumérico → `.`, sin puntos repetidos ni en los extremos; si ya existe, sufijo `.2`, `.3`: `'FrioMax S.A.'` → `'friomax.sa'`, `'ClimaCorp Equipos S.A.'` → `'climacorp.equipos.sa'`, `'EcoGas Honduras'` → `'ecogas.honduras'`).
- Empresas migradas cuyo RTN no cumple: se conservan y llevan `rtnInvalid: true`.
- `migrateV1toV2` (pura, sin DOM): empresas → `status:'activa'`; por cada empresa y apartado de `companyModules` (en cualquier año) una `registrationRequest` `aprobada` con `resolution:{by:'sistema', at, reason:'Migrado de la versión anterior', signature:null}`, `migrated:true` y folio de `nextFolio`; importaciones → `status:'aprobada'`, `companyId` (por nombre; `null` si no existe), `resolution` migrada con `signature:null`, `migrated:true`, y en el apartado 3 `condition:'nuevo'`, `itemKind` según catálogo; catálogo y cuotas → `active:true`; un usuario `empresa` por empresa (hash de `Demo2026!` precalculado) más los 5 administradores; `counters` y `signatureChain:{last:null,count:0}`.
- Consumes: `nextFolio` se define aquí en `js/core/migrate.js` como `nextFolio(state, key) -> string` (ver Tarea 5, que lo reutiliza).

- [ ] **Step 1: Prueba que falla** `tests/02-migrate.test.js`:
  - `formatRTN`: `'08011990100001'` y `'0801-1990-100001'` → `'0801-1990-100001'`; `'123'` → `null`.
  - `validateCompanyData` rechaza RTN de 13 dígitos y un RTN repetido con otros guiones; acepta repetido si la otra empresa está `sin_registro`.
  - `migrate basic`: con el estado demo v1 actual, salen 3 empresas `activa`, 8 usuarios (5 admins + 3 empresas), `imports` todas `aprobada` con `companyId`, `imp4.condition === 'nuevo'`, `registrationRequests` con apartados `{c1:['1'], c2:['2'], c3:['3']}`, folios `SOL-REG-2026-000001`... consecutivos.
  - `migrate tolerates dirty v1`: empresa con RTN `'ABC'` → `rtnInvalid:true`; importación de empresa inexistente → se conserva con `companyId:null`.
  - `v1 untouched`: tras hidratar con solo v1 en `localStorage`, la cadena de `utoh_state_v1` es idéntica y existe `utoh_state_v2`.
- [ ] **Step 2: Correr** → FAIL.
- [ ] **Step 3: Implementar.** Precalcular las sales y hashes con `node -e` usando la fórmula de la Tarea 3 (`hashPassword`) y pegarlos como constantes en `migrate.js` (`DEMO_PASSWORD_SALT_HASH`). Usar una sal distinta por usuario de administración; para empresas migradas se puede usar una sal por empresa derivada en el momento de construir el demo, pero entonces su hash no se puede precalcular: usar una sola sal y hash compartidos para todas las empresas migradas (`mig-salt-2026`) y marcarlo en un comentario como limitación de la demo.
- [ ] **Step 4: Correr** `node --test tests/` → PASS.
- [ ] **Step 5: Cerrar.** Commit: `Migra el estado a la versión 2 y valida el RTN de 14 dígitos`.

### Task 3: Autenticación, sesión y permisos

**Files:**
- Create: `js/core/auth.js`, `js/core/permissions.js`, `tests/03-auth.test.js`
- Modify: `js/core/helpers.js` (`logAudit` usa el usuario de sesión y acepta metadatos; `getMonitoredCompanyFilter` devuelve el nombre de la empresa de sesión si el rol es `empresa`), `index.html` (cargar ambos archivos después de `helpers.js`)

**Interfaces:**
- Produces:
  - `hashPassword(password, salt) -> Promise<string>`: hex de SHA-256 de UTF-8 `salt + ':' + password`.
  - `hasSecureCrypto() -> boolean`.
  - `login(identifier, password) -> Promise<{ ok:true, user } | { ok:false, reason:'credenciales'|'inactivo'|'sin_crypto'|'empresa_pendiente'|'empresa_rechazada'|'empresa_vencida'|'empresa_baja', detail? }>`. `identifier` se compara sin mayúsculas contra `username` o `email`. Para empresas sin ningún apartado aprobado devuelve el estado de su solicitud más reciente en `detail` (`{ expiresAt }` o `{ reason }`).
  - `currentUser() -> user|null` (lee `sessionStorage['utoh_session_v1']`), `setSession(userId)`, `logout()`, `switchDemoUser(userId)` (sin contraseña; registra en historial "Cambio de usuario (demo)").
  - `ROLE_LABELS = { jefe:'Jefe UTOH', admin1:'Admin · Sujetas a cuota', admin2:'Admin · Sin cuota', admin3:'Admin · Equipos', ing:'Ing. en Sistemas', empresa:'Empresa' }`, `ROLE_MODULE = { admin1:'1', admin2:'2', admin3:'3' }`.
  - `can(user, capability, module?) -> boolean` con capacidades: `'decide'`, `'viewRequests'`, `'viewModule'`, `'editCatalog'`, `'editQuotas'`, `'editCompanies'`, `'editYears'`, `'viewAudit'`, `'export'`, `'techTools'`, `'requestImport'`, `'annul'`. La tabla exacta es la de §5 (admin de apartado: solo su `module`; empresa: `viewModule` solo en sus apartados aprobados).
  - `userModules(user) -> string[]`, `visibleTabs(user) -> string[]` según §6.9 (ids: `'requests','quotas','mod1','mod2','mod3','portal','history','companies','substances','years','audit','tools'`).
  - `logAudit(actionText, moduleName='Sistema', meta={})` con `meta.companyId`, `meta.module`, `meta.kind` y `user` = `ROLE_LABELS[rol] + ' (' + username + ')'`.

- [ ] **Step 1: Prueba que falla** `tests/03-auth.test.js`:
  - `hashPassword` es determinista y coincide con el hash precalculado de la Tarea 2 para `jefe`.
  - `login('JEFE','Demo2026!')` → ok; contraseña mala → `credenciales`; usuario inactivo → `inactivo`.
  - `login without subtle`: con `crypto.subtle` indefinido → `{ok:false, reason:'sin_crypto'}` sin lanzar.
  - Empresa con solicitud pendiente → `empresa_pendiente` con `expiresAt`.
  - `can`: `admin2` puede `editCatalog` en `'2'` y no en `'1'`; `ing` no puede `decide` ni `editCompanies` pero sí `techTools`; `empresa` puede `requestImport` solo en apartados aprobados.
  - `visibleTabs('jefe')` no incluye `'tools'` ni `'portal'`; `visibleTabs(empresa)` es `['portal','history']`.
- [ ] **Step 2: Correr** → FAIL. **Step 3: Implementar.** **Step 4: Correr** `node --test tests/` → PASS.
- [ ] **Step 5: Cerrar.** Commit: `Agrega usuarios, inicio de sesión simulado y permisos por rol`.

### Task 4: Pantallas de login y registro, barra superior y navegación por rol

**Files:**
- Create: `js/views/login.js`
- Modify: `index.html` (contenedor `#auth-screen` de página completa y `#app-shell` oculto hasta iniciar sesión; barra superior: nombre y rol, botón "Cerrar sesión", selector "Cambiar usuario (demo)" que reemplaza a `user-role-selector`; banda fija de "Modo demostración"; botones de barra lateral nuevos `tab-requests`, `tab-history`, `tab-tools`; quitar "Dejar el Sistema en Blanco"), `js/core/app.js` (`renderAll` muestra login si no hay sesión; arma la barra lateral y `mobile-nav-select` con `visibleTabs`; `switchTab` rechaza pestañas no visibles; quita `onRoleSelectorChange`, `renderCompanyMonitorBanner` y el grupo `COMPANY_VIEW`), `js/core/state.js` (`tabs` incluye las nuevas)

**Interfaces:**
- Consumes: Tarea 3 (`login`, `currentUser`, `switchDemoUser`, `visibleTabs`, `ROLE_LABELS`), Tarea 6 (`submitRegistration`, se conecta cuando exista; mientras tanto el formulario valida y llama a `window.submitRegistration` si está definida).
- Produces: `renderAuthScreen(mode='login'|'register') -> void`, `handleLoginSubmit(e)`, `handleRegisterSubmit(e)`.

- [ ] **Step 1: Implementar el login** según §6.1: usuario o correo, contraseña, "Entrar", enlace a registro, lista de usuarios de demo con su contraseña. Cada `reason` de `login` se explica con `customAlert` (pendiente con fecha `dd/mm/aaaa hh:mm`, rechazada con motivo, vencida "puedes volver a solicitar", baja, sin_crypto "ábrelo con doble clic, en localhost o en la liga publicada").
- [ ] **Step 2: Implementar el registro** (§6.1): razón social, RTN, representante legal, correo, teléfono, dirección, contraseña (mínimo 8) y confirmación, y una casilla por apartado con su línea descriptiva; al menos una. Al enviar con éxito: `customAlert('Solicitud enviada', 'Un administrador debe verificar tu registro. Tienes hasta el … (5 días).', 'success')` y regresa al login.
- [ ] **Step 3: Navegación por rol.** Al entrar: Jefe → `requests`; admin → `requests`; ing → `quotas`; empresa → `portal`.
- [ ] **Step 4: Verificar** con `node --test tests/` (sin regresiones) y en el navegador: entrar como cada usuario de demo y comprobar que la barra lateral coincide con §6.9; cerrar sesión regresa al login; recargar la pestaña conserva la sesión.
- [ ] **Step 5: Cerrar.** Commit: `Agrega pantallas de inicio de sesión y registro y la navegación por rol`. **Aviso de hunks:** `index.html` y `app.js` también cambian en tareas posteriores; como cada parche se guarda por tarea, no hace falta `git add -p`.

### Task 5: Firma digital encadenada y folios

**Files:**
- Create: `js/core/signature.js`, `tests/05-signature.test.js`
- Modify: `index.html` (cargar después de `auth.js`)

**Interfaces:**
- Consumes: `nextFolio(state, key)` de la Tarea 2.
- Produces:
  - `signRecord({ folio, requestId, decision, reason, username, timestamp }) -> Promise<{ signature, short }>`: encola en `window.signQueue` (cadena de promesas), toma `prev` de `appState.signatureChain.last || 'GENESIS'`, actualiza `signatureChain = { last: signature, count: count + 1 }` y llama a `savePersistedState`.
  - `shortSignature(hex) -> 'FD-XXXX-XXXX-XXXX-XXXX'`.
  - `verifyChain(records) -> { ok:boolean, brokenAt?:string }` (recalcula en orden por `resolution.at`; los `migrated` se saltan). Lo usa Ing. en Sistemas en Herramientas.
  - `nextFolio(state, key)` formatea `${key}-${String(n).padStart(6,'0')}` y guarda el consecutivo en `state.counters[key]`; claves `SOL-REG-AAAA` y `SOL-IMP-AAAA-Mn`.

- [ ] **Step 1: Prueba que falla:** `shortSignature('a1f39c0e77b204dd…')` → `'FD-A1F3-9C0E-77B2-04DD'`; dos firmas seguidas: la segunda usa como `prev` la primera (recalcular a mano con `crypto.subtle` en la prueba); `signQueue serializes`: lanzar dos `signRecord` sin `await` entre ellos deja `count === 2` y la segunda encadenada a la primera; `nextFolio` reinicia por clave (`SOL-IMP-2026-M1` y `SOL-IMP-2027-M1` empiezan en `000001`); `verifyChain` detecta un motivo alterado.
- [ ] **Step 2: Correr** → FAIL. **Step 3: Implementar.** **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5: Cerrar.** Commit: `Agrega la firma digital encadenada de resoluciones y los folios de solicitud`.

### Task 6: Solicitudes de registro por apartado

**Files:**
- Create: `js/services/requests.js`, `tests/06-registration.test.js`
- Modify: `index.html` (cargar después de `db.js`), `js/core/app.js` (llamar `expireRegistrationRequests()` al iniciar, en cada `renderAll` y con `setInterval` de 60 s)

**Interfaces:**
- Consumes: Tareas 2, 3 y 5.
- Produces:
  - `submitRegistration({ name, rtn, legalRep, email, phone, address, password, modules:string[] }) -> Promise<{ ok:true, company, requests } | { ok:false, error:string }>`. Valida con `validateCompanyData` (más correo con formato y requerido, teléfono, dirección y representante requeridos, contraseña ≥ 8). Si existe una empresa `sin_registro` con el mismo RTN o correo, la **reutiliza** (actualiza datos, usuario y contraseña) en vez de crear otra; si está en `baja`, error "Tu empresa está dada de baja. Comunícate con la UTOH.". Crea un usuario `empresa` con `active:false` y una solicitud por apartado (`expiresAt = createdAt + 5 días`). No crea una solicitud para un apartado que ya tenga `pendiente` o `aprobada`.
  - `requestAdditionalModule(companyId, module) -> { ok, error? }` (desde el portal).
  - `resolveRegistration(requestId, decision:'aprobada'|'rechazada', reason) -> Promise<{ ok, error? }>`: solo si el usuario de sesión puede `decide`, la solicitud está `pendiente` y no vencida, y `reason.trim()` no está vacío. Firma con `signRecord`. Al aprobar: empresa `activa` y usuario `active:true`. Si con un rechazo la empresa queda sin apartados aprobados ni pendientes → `sin_registro` y usuario inactivo.
  - `expireRegistrationRequests(nowMs = Date.now()) -> number` (cuántas venció): pasa a `vencida`, registra en historial y aplica la misma regla de `sin_registro`.
  - `cancelRegistrationRequest(requestId)` (la empresa) → `cancelada`.
  - `approvedModules(companyId) -> string[]`, `pendingRequestsCount(user) -> number`.
  - Cada acción registra `logAudit(..., { companyId, module, kind })` con `kind` en `registro|resolucion|vencimiento|cancelacion`.

- [ ] **Step 1: Prueba que falla:** registro con dos apartados crea 2 solicitudes con folios consecutivos y `expiresAt` correcto; RTN duplicado contra empresa activa → error; reuso de `sin_registro` conserva el `id` de la empresa; empresa en `baja` → error; `resolveRegistration` sin motivo → error; aprobar activa empresa y usuario y guarda `resolution.signature`; `expireRegistrationRequests(createdAt + 5d + 1)` vence y deja `sin_registro`; `resolve twice is rejected` (la segunda llamada concurrente devuelve error, no firma dos veces: marcar `request._resolving = true` antes del `await`); un admin de apartado no puede resolver.
- [ ] **Step 2–4:** FAIL → implementar → `node --test tests/` PASS. Probar en el navegador el registro completo y el login de la empresa pendiente.
- [ ] **Step 5: Cerrar.** Commit: `Agrega las solicitudes de registro de empresa por apartado con vencimiento de 5 días`.

### Task 7: Solicitudes de importación y cuota comprometida

**Files:**
- Create: `tests/07-imports.test.js`
- Modify: `js/core/tco2.js` (`getQuotaBalance`), `js/core/validators.js` (`validateImportData`, `validateQuotaData`), `js/services/requests.js`, `js/modals/import-modal.js` (el modal lo usa la empresa: empresa fija, solo apartados aprobados, título "Solicitar importación"; botón superior visible solo si `can(user,'requestImport')`), `js/core/app.js` (`updateTopRegisterButton`)

**Interfaces:**
- Produces:
  - `getQuotaBalance(company, substance, fy, excludeImportId=null)` devuelve además `pendingTM`, `pendingCO2`, `availTM = limitTM - usedTM - pendingTM`, `availCO2`. `usedTM` cuenta solo `status === 'aprobada'` (o sin `status`, por compatibilidad). `remTM` sigue siendo `limitTM - usedTM`.
  - `validateImportData({..., checkPending=true})`: en el apartado 1 compara contra `availTM`/`availCO2` cuando `checkPending`, y contra `remTM`/`remCO2` cuando `false` (al aprobar se llama con `excludeId` de la propia solicitud y `checkPending:false`).
  - `validateQuotaData`: la cuota no puede bajar de `usedTM + pendingTM`.
  - `submitImportRequest(data) -> { ok, imp?, error? }`: solo empresas con el apartado aprobado; crea la importación con `status:'pendiente'`, `companyId`, `requestFolio` (`SOL-IMP-AAAA-Mn` con el año fiscal de la orden), `requestedBy`, `requestedAt`; **sin** `trackingNumber` ni `authCode` todavía.
  - `resolveImportRequest(impId, decision, reason) -> Promise<{ ok, error? }>`: al aprobar revalida con `validateImportData({..., excludeId: impId, checkPending:false})` y, si pasa, genera `trackingNumber` (`generateTrackingFolio`), `authCode` y `validUntil = authorizationValidity(imp)`; firma en ambos casos.
  - `authorizationValidity(imp) -> 'AAAA-MM-DD'`: `arrivalDate || orderDate` + 30 días; en el apartado 1, tope `AAAA-12-31` del año fiscal.
  - `cancelImportRequest(impId)` (empresa, solo `pendiente`), `annulImport(impId, reason) -> Promise` (Jefe, solo `aprobada`, guarda `anulacion` y firma).

- [ ] **Step 1: Prueba que falla:** una pendiente no resta `usedTM` pero sí `availTM`; `pending counts against quota` (cuota 500, pendiente 400, nueva de 200 → error; de 100 → ok); aprobar revalida contra lo aprobado; rechazar no genera `trackingNumber`; `authorizationValidity` con llegada `2026-12-20` en apartado 1 → `2026-12-31`, en apartado 2 → `2027-01-19`; una empresa sin el apartado 2 aprobado no puede solicitar en el 2; cancelar una aprobada → error; anular sin motivo → error.
- [ ] **Step 2–4:** FAIL → implementar → PASS. En el navegador: como `friomax.sa`, solicitar; como `jefe`, ver que la cuota muestra lo comprometido.
- [ ] **Step 5: Cerrar.** Commit: `Convierte el registro de importaciones en solicitudes que aprueba el Jefe`.

### Task 8: Equipos nuevos y usados

**Files:**
- Create: `tests/08-equipment.test.js`
- Modify: `js/data/substances-catalog.js` (`kind:'parte'` en e15, e16, e17), `js/core/validators.js` (`checkUsedEquipmentRule`), `index.html` (campos del apartado 3 en `#fields-mod3`: estado, tipo, marca o fabricante, país de origen, gas de una lista, texto libre si es "Otro", carga por unidad opcional; quitar `modal_reg_status` y el texto libre `modal_contained_gas`), `js/modals/import-modal.js`, `js/views/module3.js` (pestañas internas "Equipos nuevos" y "Equipos usados", filtro "Equipos completos / Partes y repuestos"), `js/services/requests.js` (`submitImportRequest` guarda los campos nuevos)

**Interfaces:**
- Produces: `checkUsedEquipmentRule({ condition, gasSubstanceId }) -> string|null` (error si `condition==='usado'` y el gas es una sustancia del apartado 1; el texto cita "Art. 70 del Acuerdo 006-2012 y la prohibición de importar equipos usados con gases sujetos a cuota"); `gasOptions() -> [{ value, label, module }]` (apartado 1 con " · sujeta a cuota", apartado 2, y `{ value:'otro', label:'Otro gas no regulado / sin gas' }`); `regulatedLabel(imp) -> string` (deducido del gas).
- Campos guardados: `condition, itemKind, brand, origin, gasSubstanceId|null, gasLabel, gasChargeKg|null`.

- [ ] **Step 1: Prueba que falla:** usado + R-22 → error; usado + R-600a (apartado 2) → `null`; usado + "otro" → `null`; nuevo + R-22 → `null`; parte usada + R-410A → error; la importación migrada `imp4` aparece en la pestaña "nuevos".
- [ ] **Step 2–4:** FAIL → implementar → PASS. En el navegador como `climacorp.equipos.sa`: solicitar un usado con R-22 muestra el SweetAlert de error y no se crea nada.
- [ ] **Step 5: Cerrar.** Commit: `Divide el apartado de equipos en nuevos y usados y bloquea usados con gas sujeto a cuota`.

### Task 9: Bandeja de solicitudes y notificaciones

**Files:**
- Create: `js/views/requests.js`
- Modify: `index.html` (modal `#request-detail-modal`), `js/core/app.js` (contador en `tab-requests`; toasts al entrar)

**Interfaces:**
- Consumes: Tareas 6 y 7.
- Produces: `renderRequests() -> string`, `openRequestDetail(kind:'registro'|'importacion', id)`, `decideRequest(kind, id, decision)` (llama a `askReason`; al aprobar sugiere "Cumple requisitos del Art. 8 del Acuerdo 006-2012" en registro y "Cumple requisitos del Art. 26 del Acuerdo 006-2012" en importación; desactiva los botones mientras firma), `notifyOnLogin(user)`.
- Contenido según §6.8: dos secciones, filtros por apartado y estado, tiempo restante (`3 d 4 h`), detalle con impacto en cuota antes y después y lista de reglas que pasan o fallan. Admins de apartado: solo su apartado y sin botones. Notificaciones: Jefe "Tienes N solicitudes pendientes"; empresa: sus resoluciones con `resolution.at` posterior a `user.lastLoginAt` (guardar `lastLoginAt` al entrar).

- [ ] **Step 1: Implementar** y **Step 2: verificar** en el navegador: como `jefe` aprobar una de registro y rechazar una de importación (ambas piden motivo; sin motivo no avanza); como `admin.cuota` ver solo el apartado 1 sin botones; como empresa ver el toast de la resolución. `node --test tests/` sin regresiones.
- [ ] **Step 3: Cerrar.** Commit: `Agrega la bandeja de solicitudes del Jefe con notificaciones`.

### Task 10: Estado en tablas, comprobante con resolución, QR y verificar.html

**Files:**
- Create: `tests/10-receipt.test.js`
- Modify: `js/views/module1.js`, `module2.js`, `module3.js` (columna Estado con insignia y motivo en `title` y al hacer clic; filtro por estado; los cálculos de cuota usan solo aprobadas), `js/modals/receipt.js` (bloque "Resolución": estado, motivo, Jefe, fecha, `FD-…` copiable completo, vigencia; rechazo titulado "Resolución de rechazo" sin QR; pendiente: "Solicitud en revisión" sin QR), `js/core/receipt-link.js` (campos opcionales `st` y `fd`), `verificar.html` (mostrar "Estado al emitir" y el aviso de anulación; si `localStorage` tiene `utoh_state_v2` y encuentra el folio, comparar y avisar si cambió), `js/core/reports.js` (reportes por apartado: solo aprobadas, más columna Estado), `js/views/company-portal.js` (solo lo necesario para que no se rompa con las pendientes)

**Interfaces:**
- Produces: `statusBadge(status) -> string` (HTML; Pendiente amber, Aprobada emerald, Rechazada red, Cancelada gray, Anulada slate) en `js/core/helpers.js`. `encodeReceiptPayload(imp)` agrega `st` y `fd` solo si existen; `decodeReceiptPayload` los acepta opcionales (`st` en la lista de estados, `fd` con `/^FD(-[0-9A-F]{4}){4}$/`) y sigue aceptando payloads sin ellos.

- [ ] **Step 1: Prueba que falla:** un payload viejo (sin `st`/`fd`) sigue decodificando igual; uno con `st:'aprobada'`, `fd:'FD-A1F3-9C0E-77B2-04DD'` decodifica ambos; `fd` mal formado → `null`; `statusBadge('<b>')` no inyecta HTML.
- [ ] **Step 2–4:** FAIL → implementar → PASS. En el navegador: comprobante de una aprobada con QR que abre `verificar.html` con "Estado al emitir: Aprobada".
- [ ] **Step 5: Cerrar.** Commit: `Muestra el estado y la resolución firmada en tablas, comprobantes y verificación del QR`.

### Task 11: Bajas lógicas en todo el CRUD

**Files:**
- Create: `tests/11-bajas.test.js`
- Modify: `js/modals/edit-delete.js` (`deleteQuota`, `deleteCompany`, `deleteSubstance`, `deleteImport` → `deactivate*` con `askReason`; `reactivate*`; quitar `clearModuleData` y `clearAllDemoDataToBlank`; editar empresa con los campos nuevos y RTN de 14 dígitos), `js/services/db.js` (quitar `saveCompanyToDB` del alta directa; `removeAssignment` → baja lógica de la asignación con `active:false`), `js/views/companies.js` (sin formulario de alta; columnas Estado, RTN con aviso "RTN por corregir"; botones Editar, Dar de baja o Reactivar, Historial; filtro "Mostrar bajas"; solo Jefe edita), `js/views/substances.js`, `js/views/quotas.js`, `js/views/years.js` (filtro "Mostrar bajas" donde aplique y botones según `can`), `js/modals/quick-company.js` y su botón "+ Nueva Empresa" en `index.html` (se retiran), y las vistas que listan empresas, sustancias o cuotas para que excluyan las bajas en selectores

**Interfaces:**
- Produces: `deactivateEntity(kind:'company'|'substance'|'quota'|'assignment', id, reason) -> Promise<{ ok, error? }>` y `reactivateEntity(kind, id, reason)` en `js/services/db.js`, sin DOM; las funciones `window.deactivate*`/`reactivate*` de `edit-delete.js` solo piden el motivo y llaman a estas. Reglas de "no dar de baja si…" (§6.6): cuota con importaciones aprobadas; sustancia con importaciones pendientes. Empresa: motivos sugeridos de §6.6; su usuario `active:false` y sus solicitudes pendientes pasan a `cancelada`. Baja y reactivación de empresa se firman con `signRecord` (folio = `rtn`).
- `isActive(x) -> boolean` (`x.active !== false && x.status !== 'baja'`) en `helpers.js`.

- [ ] **Step 1: Prueba que falla:** dar de baja una sustancia sin motivo → error; con motivo → `active:false` y `baja.reason`, sigue en el arreglo; una cuota con importaciones aprobadas no se da de baja; la empresa dada de baja no puede iniciar sesión (`login` → `empresa_baja`) y su solicitud pendiente queda `cancelada`; reactivar la restaura; ningún arreglo cambia de longitud tras bajas.
- [ ] **Step 2–4:** FAIL → implementar → PASS. En el navegador, comprobar "Mostrar bajas" en cada catálogo.
- [ ] **Step 5: Cerrar.** Commit: `Cambia los borrados por bajas lógicas con motivo y quita el alta directa de empresas`.

### Task 12: Historial por empresa y portal de la empresa

**Files:**
- Create: `js/views/history.js`
- Modify: `js/views/company-portal.js` (Mi Portal: tarjetas por apartado con estado de su solicitud, botón "Solicitar este apartado", "Solicitar importación" por apartado aprobado, cuotas, tabla de mis solicitudes con estado y acceso a comprobante o resolución, "Cancelar" en pendientes), `js/views/audit.js` (admins de apartado ven solo su apartado; filtro por empresa), `js/core/app.js` (pestaña `history`)

**Interfaces:**
- Produces: `companyHistory(companyId, { kind?, from?, to? }) -> auditLog[]` (pura, en `history.js`), `renderHistory(companyId?) -> string` (si el usuario es empresa usa la suya; si no, la elegida desde el catálogo en `appState.historyCompanyId`), `openCompanyHistory(companyId)`, botón "Imprimir" con `window.print()` y estilos de impresión existentes.
- La línea de tiempo muestra fecha, usuario, apartado, acción y, si hay, el `FD-…`.

- [ ] **Step 1: Implementar** y **Step 2: verificar:** como `jefe`, abrir el historial de FrioMax desde el catálogo y ver el registro migrado, la solicitud y la resolución; como empresa, "Mi historial" muestra solo lo suyo; filtros por tipo y periodo. `node --test tests/` sin regresiones.
- [ ] **Step 3: Cerrar.** Commit: `Agrega el historial por empresa y rehace el portal de la empresa`.

### Task 13: Exportar a Excel y Herramientas de Ing. en Sistemas

**Files:**
- Create: `js/services/export-xlsx.js`, `js/views/tools.js`, `tests/13-export.test.js`
- Modify: `index.html` (CDN de SheetJS; botón "Exportar a Excel" en la barra superior visible si `can(user,'export')`; botón "Importar BD" → "Cargar respaldo (JSON)" movido a Herramientas), `js/modals/import-db.js` (validar el respaldo con la forma v2; si llega un respaldo v1, migrarlo con `migrateV1toV2`), `js/core/storage.js` (`resetToDemoData` solo con `can(user,'techTools')`)

**Interfaces:**
- Produces: `sanitizeCell(value) -> value` (si es texto que empieza con `=`, `+`, `-`, `@`, `\t` o `\r`, antepone `'`), `buildExportSheets(user) -> { [sheetName]: object[] }` con las hojas de §6.11 en ese orden (`Empresas`, `Solicitudes de registro`, `Cuotas`, `Sujetas a cuota`, `Sin cuota`, `Equipos`, `Usuarios`, `Historial`), columnas con encabezados en español, bajas incluidas con columna `Estado`; `Usuarios` sin `passwordHash` ni `salt`; admin de apartado: solo `Empresas` y las hojas de su apartado. `exportToExcel() -> void` (usa `XLSX.utils.json_to_sheet`, `book_new`, `book_append_sheet`, `writeFile`; nombre `UTOH_respaldo_AAAA-MM-DD.xlsx`; si `XLSX` no cargó, `customAlert`). `renderTools() -> string` (cargar respaldo, restaurar demo, exportar y "Verificar cadena de firmas" con `verifyChain`).

- [ ] **Step 1: Prueba que falla:** `sanitizeCell('=HYPERLINK("x")')` → `"'=HYPERLINK(\"x\")"`; `sanitizeCell(-5)` → `-5` (números no se tocan); `sanitizeCell('-5')` → `"'-5"`; `buildExportSheets(jefe)` tiene las 8 hojas en orden y `Usuarios[0]` no tiene `passwordHash`; `buildExportSheets(admin2)` solo tiene `Empresas` y `Sin cuota`.
- [ ] **Step 2–4:** FAIL → implementar → PASS. En el navegador descargar el archivo y abrirlo.
- [ ] **Step 5: Cerrar.** Commit: `Agrega la exportación a Excel y la pantalla de Herramientas`.

### Task 14: DECISIONES.md y prueba de humo completa

**Files:**
- Modify: `DECISIONES.md` (sección "Cambios pedidos el 29 de noviembre (cuarta ronda)" según §6.13 y §7, en lenguaje no técnico, incluyendo que las contraseñas y firmas en el navegador no protegen nada y que la modalidad "Caso extraordinario" queda pendiente), `README.md` (cómo probar: usuarios de demo y `node --test tests/`)
- Create: `tests/e2e-smoke.md` (los pasos de la prueba de humo y su resultado)

- [ ] **Step 1: Prueba de humo con Playwright** sobre `python -m http.server 8765` en la raíz (usar `?v=` o recarga forzada para evitar caché de `.js`): registro de empresa nueva con dos apartados → login rechazado por pendiente → Jefe aprueba uno con motivo → la empresa entra, solicita importación → Jefe la aprueba → comprobante con `FD-…` y QR → `verificar.html` muestra el estado → Jefe la anula → historial muestra todo → exportar Excel. Revisar la consola sin errores. Capturas reales, nunca simuladas.
- [ ] **Step 2: Correr** `node --test tests/` → PASS.
- [ ] **Step 3: Cerrar.** Commit: `Documenta la cuarta ronda de cambios y las instrucciones de prueba`.

---

## Self-review (hecho)

- Cobertura de la spec: §6.1 → T3/T4; §6.2 → T2/T5; §6.3 → T6; §6.4 → T7/T10; §6.5 → T8; §6.6 → T11; §6.7 → T12; §6.8 → T9; §6.9 → T3/T4; §6.10 → T1; §6.11 → T13; §6.12 → T2; §6.13 → T14.
- Nota: la línea `counters: { regReq, impReq, resolution }` del modelo en §6.2 quedó vieja; manda el texto de "Folios" de la misma sección (mapa por clave, sin consecutivo de resoluciones).
