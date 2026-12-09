# Etapa 3: integración del frontend con la API — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el frontend trabaje contra la API real (sesión, segundo factor, firmas, permisos y datos en PostgreSQL) servido desde el mismo origen con una CSP estricta, que la demostración de GitHub Pages siga viva sin servidor, que un respaldo JSON v2 se pueda importar por consola y que el QR del comprobante compruebe la firma con la llave pública.

**Architecture:** La API (Fastify) sirve también los archivos del frontend desde la raíz del repositorio con una lista explícita de rutas permitidas y una CSP propia para ellos. Al cargar, el frontend pregunta `GET /api/v1/config/cliente`: si responde `{ modo: 'api' }` usa `window.datosApi`; si no, `window.datosDemo` (el código de hoy, movido sin cambios de lógica). Las vistas siguen leyendo `window.appState`; en modo API cada escritura llama a la API y después recarga solo las colecciones afectadas, traducidas por funciones puras de `js/datos/traduccion.js`.

**Tech Stack:** Frontend en scripts clásicos (sin módulos ni empaquetador), Tailwind CSS 3 compilado con su CLI, `qrious`, `sweetalert2`, `xlsx` (solo demo) y `@fontsource/inter` copiados a `vendor/`; pruebas con `node --test` y el arnés `vm` existente (`tests/harness.js`) más `jsdom` para lo que toca el DOM. Backend: Fastify 5 + TypeScript ESM, `@fastify/static`, Zod 4, Kysely, Vitest contra PostgreSQL y Redis reales. Extremo a extremo: `@playwright/test` (Chromium) contra la API local.

**Spec:** `docs/superpowers/specs/2026-12-08-integracion-frontend-api-design.md` (vinculante). Base: `docs/superpowers/specs/2026-12-02-backend-bd-design.md`. El plan de la Etapa 2 (`docs/superpowers/plans/2026-12-06-backend-api-etapa2.md`) describe la API que ya existe; quien ejecute debe leer los tres.

**Decisión sobre las pruebas del frontend:** el diseño deja la organización al constructor y sugiere Vitest con jsdom. El repositorio ya tiene un arnés `node --test` con `vm` y 14 archivos de prueba que cargan los scripts clásicos tal cual; se conserva y se amplía (sin Vitest en la raíz) y se agrega `jsdom` solo para las pruebas que necesitan DOM. Así las pruebas del frontend viven en `tests/` (raíz, `node --test`) y nunca tocan las del backend (`backend/test`, Vitest). Playwright vive en `backend/` porque necesita la base, las semillas y el servidor.

## Global Constraints

- Español de México o neutro, sin voseo, en pantallas, mensajes, comentarios y mensajes de commit.
- Commits: uno por task con el mensaje exacto del "Punto de corte", **solo si Julián lo autoriza**. Sin líneas de atribución, sin mencionar herramientas de IA, sin errores ni pendientes en el mensaje. Nunca push. Nunca fusionar a `dev` (publica GitHub Pages). Rama: `feat/integracion/frontend-api`.
- `.serena/`, `.superpowers/` y `.playwright-mcp/` nunca entran a un commit (Task 1 los agrega al `.gitignore` de la raíz).
- Repositorio público: sin secretos, llaves ni datos reales. Las llaves de prueba se generan al correr la prueba. Variables nuevas en `backend/.env.example` con valores obviamente falsos.
- Versiones exactas (`npm install --save-exact`) y `package-lock.json` versionado, en la raíz y en `backend/`. Lo copiado a `vendor/` sale de esas versiones fijadas e incluye su licencia.
- Sin búsquedas web ni context7 (regla de Julián): para conocer una API se lee `node_modules/<paquete>`.
- GitHub Pages sin paso de compilación: `css/app.css` compilado y `vendor/**` se versionan. `index.html` abierto con doble clic, con `python -m http.server` o en Pages funciona en modo demo igual que hoy.
- La demo conserva su comportamiento. `node --test` (raíz) queda en verde al final de cada task; en las pruebas `tests/01…14` el único cambio permitido es volver `async` una prueba y agregar `await`.
- En modo API no se lee ni se escribe `localStorage` ni `sessionStorage` (ni datos de negocio ni sesión); la sesión es solo la cookie de la API. En modo demo no se llama a `fetch` salvo la detección de modo.
- El permiso real lo decide la API; el frontend solo esconde botones con `can()`.
- Los mensajes de error que ve el usuario son el campo `error` de la API. Los únicos textos propios del cliente:
  - `MENSAJE_RED = 'No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.'`
  - `MENSAJE_SESION_TERMINADA = 'Tu sesión terminó. Vuelve a entrar.'`
  - `MENSAJE_EN_CURSO = 'La solicitud ya se está resolviendo.'` (el mismo de la demo)
  - `MENSAJE_CONFIRMACION_CANCELADA = 'Se canceló la confirmación.'`
- Toda ruta nueva de la API vive bajo `/api/v1`, declara su esquema Zod de salida y se agrega a la tabla de `backend/test/seguridad-matriz.test.ts` (la prueba falla si falta).
- Backend en verde al cerrar cada task que lo toque: `cd backend && npm test && npm run lint && npm run typecheck`.
- Los scripts del frontend siguen siendo clásicos y exponen lo suyo en `window.*`. Nada de `eval`, `new Function`, `on*=` en HTML o en plantillas, ni atributos `style=`.
- CSP de los archivos del frontend, exacta:
  `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  Las respuestas de `/api/v1/**` conservan `default-src 'none'; frame-ancestors 'none'`.

## Review Focus

1. **Error de red o 5xx a la mitad de una escritura.** Se espera que el formulario siga abierto con lo que el usuario escribió, que ninguna fila nueva aparezca en la tabla y que se muestre `MENSAJE_RED` (o el `error` de la API con su referencia). Pruebas en Task 5 (cliente), Task 10 (importaciones, `appState` idéntico antes y después) y Task 15 (`red.spec.ts`).
2. **La sesión vence (401) en medio de una acción.** Se espera que se borren de `appState` los datos de negocio, que aparezca la pantalla de entrar con `MENSAJE_SESION_TERMINADA` y que la escritura no se reintente sola al volver a entrar. Pruebas en Task 6 y Task 15 (`sesion.spec.ts`).
3. **Doble clic al firmar (aprobar, rechazar, anular, dar de baja una empresa).** Se espera una sola petición en vuelo: la segunda llamada responde `MENSAJE_EN_CURSO` sin llamar a `fetch`; si la API responde 409, se muestra su mensaje y se recargan las colecciones afectadas. Pruebas en Task 5 (`unaVez`), Task 10 y Task 15 (`flujo.spec.ts`).
4. **Un modo que se mete en el otro.** Se espera que la demo nunca llame a la API salvo `GET /api/v1/config/cliente`, y que el modo API nunca escriba `localStorage`/`sessionStorage` ni muestre los botones de demo (cambiar de usuario, restaurar, cargar o exportar JSON). Pruebas en Task 4, Task 13 y Task 15 (`csp.spec.ts` revisa `localStorage` vacío).
5. **Una vista que la CSP rompe** (un `onclick` o `style=` olvidado en una plantilla, o una librería que inyecta `<style>`). Se espera cero violaciones de CSP en todas las pestañas de todos los roles. Pruebas en Task 3 (revisión estática) y Task 15 (`csp.spec.ts`).

---

## Estructura de archivos

```
.gitignore                         nuevo: node_modules/, test-results/, playwright-report/, .serena/, .superpowers/, .playwright-mcp/
package.json                       nuevo (privado, "utoh-frontend"): tailwindcss, qrious, sweetalert2, xlsx, @fontsource/inter, jsdom
tailwind.config.js                 content: index.html, verificar.html, js/**/*.js; safelist de clases armadas en JS
scripts/vendor-copiar.mjs          copia de node_modules a vendor/ (archivos + LICENSE)
scripts/revisar-clases.mjs         lista clases usadas que faltan en css/app.css
css/tailwind.src.css               @font-face de Inter + @tailwind base/components/utilities
css/app.css                        compilado y versionado
vendor/{qrious,sweetalert2,xlsx,fuentes}/…
js/core/acciones.js                delegación de eventos con data-accion / data-al-cambiar / data-al-enviar / data-al-escribir
js/core/canonico.js                canonico() igual al de backend/src/cripto/canonico.ts
js/core/verificacion.js            contenido firmado v1/v2, DER→P1363, idDeLlave, verificar con WebCrypto
js/verificar.js                    lo que hoy es el <script> en línea de verificar.html
js/datos/modo.js                   detectarModo, elegirDatos
js/datos/demo.js                   window.datosDemo: las escrituras de hoy, movidas sin cambios de lógica
js/datos/cliente.js                window.clienteApi: fetch, errores, 401, confirmación TOTP, unaVez, archivos
js/datos/traduccion.js             window.traduccion: API → forma de appState (puras)
js/datos/api.js                    window.datosApi: cargar, recargar y cada operación contra la API
js/views/sesion.js                 pantallas de cambiar contraseña, inscribir TOTP y código TOTP (modo API)
js/modals/confirmar-firma.js       pedirCodigoConfirmacion()
tests/dom.js                       arnés jsdom
tests/fetch-falso.js               crearFetchFalso()
tests/15-…test.js … tests/24-…     pruebas nuevas del frontend
backend/src/http/frontend.ts       registrarFrontend, esRutaFrontendPermitida, CSP_FRONTEND, /config/cliente
backend/src/firma/contrato.ts      contenidoFirmadoV1/V2, contenidoFirmado
backend/src/modulos/verificacion/{esquemas,servicio,rutas}.ts   /verificar/:codigo y /llave-publica
backend/src/db/migraciones/0011_firma_v2.sql
backend/src/db/migraciones/0012_importacion_respaldo.sql
backend/src/respaldo/{validar,importar}.ts
backend/scripts/respaldo-importar.ts
backend/playwright.config.ts, backend/e2e/{preparar,ayuda}.ts, backend/e2e/*.spec.ts
```

## Tabla de rutas nuevas o cambiadas

| Método y ruta | Cap. | Notas |
|---|---|---|
| `GET /`, `GET /index.html`, `GET /verificar.html`, `GET /js/**`, `GET /css/**`, `GET /vendor/**` | pública | archivos del frontend con `CSP_FRONTEND`; nada más de la raíz |
| `GET /api/v1/config/cliente` | pública | `{ modo: 'api' }` |
| `GET /api/v1/verificar/:codigo` | pública | 30 por IP por minuto; solo lo del comprobante + firma |
| `GET /api/v1/llave-publica` | pública | `{ pem, idLlave }` |
| `GET /api/v1/herramientas/usuarios` | sesión (jefe o ing, revisado en el servicio) | usuarios que quien pregunta puede restablecer |
| `GET /api/v1/importaciones` | sin cambio | agrega `resolucion` y `anulacion` a cada fila |
| `GET /api/v1/registro/solicitudes` | sin cambio | agrega `resolucion` a cada fila |

---

### Task 1: La API sirve el frontend con su propia CSP

**Files:**
- Create: `backend/src/http/frontend.ts`, `.gitignore` (raíz)
- Modify: `backend/src/http/servidor.ts` (llama a `registrarFrontend(app)` después de las rutas), `backend/package.json` (`@fastify/static`), `backend/.env.example` (`ORIGENES_PERMITIDOS=http://localhost:3000`, con un comentario: el origen donde se abre la página debe estar en la lista), `backend/test/seguridad-matriz.test.ts`
- Test: `backend/test/http-frontend.test.ts`

**Interfaces:**
- Produces:
  - `RAIZ_FRONTEND: string` = la raíz del repositorio, resuelta desde `import.meta.url` de `frontend.ts`.
  - `esRutaFrontendPermitida(ruta: string): boolean`. Permite exactamente `/index.html`, `/verificar.html` y archivos `.js`, `.css`, `.woff2`, `.svg`, `.png` bajo `/js/`, `/css/` y `/vendor/`. Rechaza cualquier ruta con `..`, `\`, `%2e`, `%2f`, `%5c` (sin importar mayúsculas), segmentos que empiecen con `.`, y todo lo demás.
  - `CSP_FRONTEND: string` (Global Constraints, exacta).
  - `registrarFrontend(app: FastifyInstance): Promise<void>`: registra `@fastify/static` con `root: RAIZ_FRONTEND`, `prefix: '/'`, `index: false`, `dotfiles: 'deny'`, `allowedPath` = `esRutaFrontendPermitida`; `GET /` responde `index.html`; un `onSend` que, para toda URL que no empiece con `/api/`, reemplaza `content-security-policy` por `CSP_FRONTEND`; y `ruta()` pública `GET /config/cliente` con respuesta `z.object({ modo: z.literal('api') })`.

- [ ] **Step 1: Instalar.** `cd backend && npm install --save-exact @fastify/static`. Si la mayor no es compatible con `fastify` 5.12.8 (ver `peerDependencies` en `node_modules/@fastify/static/package.json`), fijar la mayor compatible.

- [ ] **Step 2: Escribir las pruebas** (`servidor.inject()` con dependencias reales, como `http-base.test.ts`):
  - `esRutaFrontendPermitida`: `true` para `/index.html`, `/verificar.html`, `/js/core/app.js`, `/css/app.css`, `/vendor/qrious/qrious.min.js`, `/vendor/fuentes/inter-latin-400-normal.woff2`; `false` para `/backend/.env`, `/.env`, `/.gitignore`, `/docs/superpowers/plans/x.md`, `/README.md`, `/package.json`, `/js/../backend/.env`, `/js/%2e%2e/backend/.env`, `/js/..%2Fbackend/.env`, `/tests/harness.js`, `/scripts/vendor-copiar.mjs`, `/js/.oculto.js`, `/index.htm`.
  - `GET /` y `GET /index.html` dan 200 `text/html` con el contenido de `index.html` y `content-security-policy` exactamente igual a `CSP_FRONTEND`.
  - `GET /js/core/app.js` da 200 con `content-type` de JavaScript y la misma CSP.
  - `GET /backend/.env`, `GET /README.md`, `GET /docs/superpowers/specs/2026-12-08-integracion-frontend-api-design.md` dan 404 `{ error: 'No encontrado.' }`.
  - `GET /api/v1/salud` conserva `default-src 'none'; frame-ancestors 'none'`.
  - `GET /api/v1/no-existe` da 404 JSON `{ error: 'No encontrado.' }` (no lo atiende el estático).
  - `GET /api/v1/config/cliente` da 200 `{ modo: 'api' }` sin sesión.

- [ ] **Step 3: Correr y ver que fallan.** `npx vitest run test/http-frontend.test.ts`

- [ ] **Step 4: Implementar** `frontend.ts` según Interfaces y agregar `'GET /config/cliente'` a la tabla de `seguridad-matriz.test.ts` como pública. Crear el `.gitignore` de la raíz con las entradas de la Estructura de archivos.

- [ ] **Step 5: Correr.** `npm test && npm run lint && npm run typecheck`. Expected: todo en verde. `git status` no muestra `.serena/` ni `.superpowers/`.

- [ ] **Step 6: Punto de corte.** Mensaje: `La API sirve los archivos del frontend con su propia política de contenido y anuncia el modo conectado`

---

### Task 2: Dependencias locales, Tailwind compilado y fuentes Inter

**Files:**
- Create: `package.json`, `package-lock.json`, `tailwind.config.js`, `css/tailwind.src.css`, `css/app.css`, `scripts/vendor-copiar.mjs`, `scripts/revisar-clases.mjs`, `vendor/qrious/{qrious.min.js,LICENSE}`, `vendor/sweetalert2/{sweetalert2.min.js,sweetalert2.min.css,LICENSE}`, `vendor/xlsx/{xlsx.full.min.js,LICENSE}`, `vendor/fuentes/{inter-latin-*-normal.woff2,inter-latin-ext-*-normal.woff2,LICENSE}`
- Modify: `index.html` y `verificar.html` (`<head>`: quitar los cuatro CDN y Google Fonts; agregar `css/app.css`, `vendor/sweetalert2/sweetalert2.min.css`, `vendor/qrious/qrious.min.js`, `vendor/sweetalert2/sweetalert2.min.js`, `vendor/xlsx/xlsx.full.min.js`; quitar el `<style>` en línea de `verificar.html`, que pasa a `css/tailwind.src.css`)
- Test: `tests/15-dependencias-locales.test.js`

**Interfaces:**
- Produces: scripts de la raíz `"css:compilar": "tailwindcss -c tailwind.config.js -i css/tailwind.src.css -o css/app.css --minify"`, `"vendor:copiar": "node scripts/vendor-copiar.mjs"`, `"clases:revisar": "node scripts/revisar-clases.mjs"`, `"test": "node --test"`.

- [ ] **Step 1: Instalar** en la raíz (Node 22):
  - `npm install --save-exact --save-dev tailwindcss@3` (la versión 3 es la del CDN `cdn.tailwindcss.com` que se usa hoy: mismo aspecto).
  - `npm install --save-exact qrious@4.0.2 sweetalert2@11 @fontsource/inter@5`
  - `npm install --save-exact https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (la misma 0.20.3 del CDN actual; la de npm es otra versión).
  - Sweetalert2: se usa `sweetalert2.min.js` + `sweetalert2.min.css` (no el `.all`, que inyecta `<style>` y la CSP lo bloquearía).

- [ ] **Step 2: Escribir la prueba** `tests/15-dependencias-locales.test.js`:
  - `index.html y verificar.html no cargan nada de otro origen`: ningún `src=` ni `href=` empieza con `http:`, `https:` o `//`.
  - `todo archivo local referenciado existe`: cada `src`/`href` local de los dos HTML (sin `?v=…`) existe en disco.
  - `cada carpeta de vendor trae su LICENSE`.
  - `css/app.css trae Inter local`: contiene `@font-face`, `font-family:Inter` (o `"Inter"`) y `url(../vendor/fuentes/`.
  - `ninguna clase usada falta en css/app.css`: corre la función exportada por `scripts/revisar-clases.mjs` y espera `[]`.

- [ ] **Step 3: Correr y ver que falla.** `node --test tests/15-dependencias-locales.test.js`

- [ ] **Step 4: Implementar.**
  - `vendor-copiar.mjs` copia desde `node_modules` los archivos listados en Files (fuentes: pesos 300, 400, 500, 600, 700 y 800, subconjuntos `latin` y `latin-ext`).
  - `tailwind.src.css`: un `@font-face` por archivo con `font-display: swap`, `body { font-family: 'Inter', sans-serif; }` y las tres directivas `@tailwind`.
  - `revisar-clases.mjs` exporta `clasesFaltantes(): string[]`: toma las clases de `class="…"`, `className = '…'` y `classList.add/remove/toggle('…')` en los HTML y en `js/**/*.js`; descarta las definidas en `css/styles.css` y las que contienen `${`; devuelve las que no aparecen como selector en `css/app.css`. Las clases armadas por concatenación (por ejemplo `bg-${color}-100`) se buscan con `grep` y se agregan a `safelist` en `tailwind.config.js`.
  - `npm run vendor:copiar && npm run css:compilar`.

- [ ] **Step 5: Verificar.** `node --test` en verde. `python -m http.server 8765` y abrir `http://localhost:8765/index.html` con la red del navegador desconectada de internet (o revisar la pestaña de red): la pantalla de entrada, una tabla, un aviso de SweetAlert, un QR y un Excel exportado se ven y funcionan como antes, sin peticiones a otros dominios.

- [ ] **Step 6: Punto de corte.** Mensaje: `Sirve Tailwind compilado, las fuentes y las librerías desde el repositorio, sin depender de otros sitios`

---

### Task 3: Sin código en línea: delegación de eventos y estilos por clase

**Files:**
- Create: `js/core/acciones.js`, `js/verificar.js`, `tests/dom.js`
- Modify: `index.html` (los ~50 `onclick=`/`onchange=`/`oninput=`/`onsubmit=`; carga `js/core/acciones.js` antes de `js/core/ui.js`), `verificar.html` (el `<script>` en línea pasa a `js/verificar.js`), las plantillas en `js/**` con `on…=` (~66) o `style=` (18: `js/core/helpers.js`, `js/core/reports.js`, `js/views/history.js`), `css/styles.css` (clases que reemplazan los `style=`), `package.json` (`jsdom` exacto como devDependency), `tests/harness.js` (agrega `js/core/acciones.js` a `DEFAULT_FILES`)
- Test: `tests/16-sin-codigo-en-linea.test.js`, `tests/17-acciones.test.js`

**Interfaces:**
- Produces:
  - `window.registrarAccion(nombre: string, fn: (elemento: Element, evento: Event) => void): void`; un nombre repetido lanza `Error('Acción repetida: <nombre>')`.
  - Un solo escucha por tipo en `document`: `click` busca `closest('[data-accion]')`; `change` → `[data-al-cambiar]`; `input` → `[data-al-escribir]`; `submit` → `form[data-al-enviar]` y llama `preventDefault()` antes de la acción. Los argumentos van en `data-*` del elemento (`elemento.dataset`). Una acción no registrada escribe `console.error('Acción no registrada: <nombre>')` y no hace nada más.
  - Nombres de acción: el nombre de la función global que hoy llama el manejador (por ejemplo `data-accion="openReceiptById" data-id="…" data-modo="both"`). Cada archivo registra las suyas al cargar.
  - `tests/dom.js`: `cargarConDom(html: string, archivos: string[], opciones?) → { window, document }` con `jsdom` (`runScripts: 'outside-only'`), que evalúa los scripts clásicos en ese `window`.

- [ ] **Step 1: Escribir las pruebas.**
  - `16-sin-codigo-en-linea`: en `index.html`, `verificar.html` y `js/**/*.js` no hay coincidencias de `/\son[a-z]+\s*=\s*["'`\\]/i`, de `/\sstyle\s*=\s*["'`\\]/i`, de `javascript:` ni de `<script>` sin `src` (en los HTML).
  - `17-acciones`:
    - clic en `<button data-accion="x" data-id="7">` llama a la acción `x` con el botón (`dataset.id === '7'`);
    - clic en un `<span>` dentro de ese botón también la llama;
    - `submit` de `<form data-al-enviar="y">` llama a `y` y el evento queda con `defaultPrevented === true`;
    - `change` en `<select data-al-cambiar="z">` llama a `z`;
    - acción no registrada: `console.error` recibe `'Acción no registrada: nada'` y no lanza;
    - registrar dos veces el mismo nombre lanza `'Acción repetida: x'`;
    - `index.html` cargado en jsdom con todos sus scripts: cada `data-accion`, `data-al-cambiar`, `data-al-enviar` y `data-al-escribir` del HTML y de las plantillas tiene una acción registrada (recorre el texto de los archivos con una expresión regular y compara contra el registro).

- [ ] **Step 2: Correr y ver que fallan.** `node --test tests/16-sin-codigo-en-linea.test.js tests/17-acciones.test.js`

- [ ] **Step 3: Implementar.** Reemplazar cada manejador en línea por `data-*` + `registrarAccion`, sin cambiar lo que hace. Los `style=` se vuelven clases en `css/styles.css` (o de Tailwind si existen). Un valor de estilo calculado (por ejemplo, el ancho de una barra de avance) se asigna con `elemento.style.width = …` después de insertar el HTML, nunca en la plantilla. Volver a compilar `css/app.css` si cambian clases.

- [ ] **Step 4: Correr.** `node --test` en verde y `npm run clases:revisar` sin faltantes. Prueba manual con `python -m http.server 8765`: entrar como `jefe`, `admin.cuota`, `ing.sistemas` y `friomax.sa`, abrir cada pestaña, cada modal y el comprobante; todo responde igual que antes.

- [ ] **Step 5: Punto de corte.** Mensaje: `Cambia los manejadores y estilos en línea por delegación de eventos y clases`

---

### Task 4: Capa `datos` y modo de funcionamiento

**Files:**
- Create: `js/datos/modo.js`, `js/datos/demo.js`, `tests/fetch-falso.js`
- Modify: `js/services/db.js`, `js/services/requests.js`, `js/core/auth.js`, `js/core/state.js`, `js/core/storage.js`, `js/core/helpers.js` (`logAudit`), `js/core/app.js` (arranque), `js/views/{substances,years,company-portal,requests,login,tools}.js`, `js/modals/{edit-delete,import-modal,import-db,receipt}.js`, `js/services/export-xlsx.js` (llamadas que ahora esperan una promesa), `index.html` (carga `js/datos/modo.js` y `js/datos/demo.js` antes de `js/services/db.js`), `tests/harness.js`, `tests/01…14` (solo `async`/`await`)
- Test: `tests/18-modo-y-datos.test.js`

**Interfaces:**
- Produces:
  - `window.detectarModo(fetchFn = window.fetch): Promise<'api' | 'demo'>`: `GET /api/v1/config/cliente` con `credentials: 'same-origin'` y límite de 3000 ms (`AbortController`). Es `'api'` solo si la respuesta es 2xx, su `content-type` incluye `application/json` y el cuerpo es `{ modo: 'api' }`; cualquier otra cosa (404 de Pages, `file://`, error de red, tiempo agotado) es `'demo'`.
  - `window.elegirDatos(modo: 'api' | 'demo'): void`: fija `window.UTOH_MODO = modo` y `window.datos = modo === 'api' ? window.datosApi : window.datosDemo`.
  - `window.datosDemo`: objeto con estas operaciones, cada una con la forma de resultado que tiene hoy pero envuelta en `Promise`:
    - arranque: `iniciar()` (lo que hoy hace `hydrateFromStorage` al cargar `state.js`);
    - sesión: `login`, `logout`, `switchDemoUser`;
    - registro: `submitRegistration`, `requestAdditionalModule`, `cancelRegistrationRequest`, `resolveRegistration`, `expireRegistrationRequests`;
    - importaciones: `submitImportRequest`, `cancelImportRequest`, `resolveImportRequest`, `annulImport`;
    - cuotas: `saveQuotaToDB`, `editQuota(quotaId, limit, limitCO2)`, `saveAssignmentToDB`;
    - catálogo: `addSubstance(campos)`, `editSubstance(subId, campos)`, `addFiscalYear(year)`, `editFiscalYear(yearId, year)`;
    - empresas: `updateCompany`, `deactivateEntity`, `reactivateEntity`;
    - consultas y herramientas: `exportToExcel`, `verifySignatureChain()`;
    - solo demo: `resetToDemoData`, `restoreUTOHCatalog`, `applyBackupState`, `retryLegacyMigration`.
    `editQuota`, `addSubstance`, `editSubstance`, `addFiscalYear` y `editFiscalYear` se extraen de `saveEdit` (`js/modals/edit-delete.js`), `js/views/substances.js` y `js/views/years.js`: la parte que lee el DOM se queda en la vista y la que escribe estado pasa a `datosDemo`.
  - Los nombres globales de hoy se conservan como delegadores: `window.submitImportRequest = (...a) => window.datos.submitImportRequest(...a)`, y así cada operación. Las funciones que solo leen (`approvedModules`, `authorizationValidity`, `pendingRequestsCount`, `deactivationBlocker`, `currentUser`…) no se mueven.
  - `window.esModoApi(): boolean`. En modo API, `savePersistedState`, `loadPersistedState` y `logAudit` no hacen nada (la bitácora la escribe la API).
  - `tests/harness.js`: `loadApp(files, { …, modo = 'demo', fetch })`. Agrega `js/datos/modo.js` y `js/datos/demo.js` a `DEFAULT_FILES`; al terminar de cargar llama a `elegirDatos(modo)` y, en demo, a `datosDemo.iniciar()` (así las pruebas viejas siguen viendo el estado hidratado).
  - `tests/fetch-falso.js`: `crearFetchFalso(rutas: Record<string, Respuesta | Respuesta[] | ((peticion) => Respuesta)>) → fetch` con `fetch.llamadas: { metodo, url, cuerpo }[]`. La llave es `'MÉTODO /ruta'` sin la cadena de consulta; un arreglo se consume en orden; `Respuesta = { estado: number, cuerpo?: unknown, encabezados?: Record<string,string> }` o `{ red: true }` para rechazar como error de red. Lo que no coincide responde 404 `{ error: 'No encontrado.' }`.

- [ ] **Step 1: Escribir las pruebas** `tests/18-modo-y-datos.test.js`:
  - `detectarModo`: `{ modo: 'api' }` JSON → `'api'`; 404 HTML → `'demo'`; 200 con `text/html` → `'demo'`; `{ modo: 'demo' }` → `'demo'`; error de red → `'demo'`; una respuesta que nunca llega → `'demo'` en menos de 3500 ms.
  - `en demo solo se llama a fetch para detectar el modo`: con `crearFetchFalso`, `detectarModo` y luego `submitRegistration`, `login` de `friomax.sa`, `submitImportRequest`, `saveQuotaToDB`, `deactivateEntity('quota', …)`, `addFiscalYear(2030)`; `fetch.llamadas` tiene exactamente una entrada, `GET /api/v1/config/cliente`.
  - `cada delegador llama a window.datos`: con un `datos` espía que registra el nombre, llamar cada global de la lista de Interfaces registra ese mismo nombre.
  - `datosDemo conserva la lógica`: `JSON.stringify(appState)` después de la misma secuencia de operaciones es igual con la versión de antes (se compara contra un resultado fijo calculado antes de mover el código y guardado como literal en la prueba, sin fechas: `now` fijo).
  - `en modo API no se guarda nada en el navegador`: `loadApp(…, { modo: 'api' })`; `savePersistedState()` y `logAudit('x')` dejan `localStorage.length === 0` y `appState.auditLogs` sin cambios.

- [ ] **Step 2: Correr y ver que fallan.** `node --test tests/18-modo-y-datos.test.js`

- [ ] **Step 3: Implementar.** Mover los cuerpos sin cambiar su lógica. Las vistas que usaban el resultado de forma síncrona ahora hacen `await` (los manejadores registrados con `registrarAccion` pueden ser `async`). `app.js`, en `DOMContentLoaded`: `elegirDatos(await detectarModo()); await window.datos.iniciar(); renderAll();`. `state.js` ya no hidrata al cargar: define `window.hydrateFromStorage` y la llama `datosDemo.iniciar`. `window.datosApi` todavía no existe: `elegirDatos('api')` sin él lanza `Error('Modo API no disponible')` (lo agrega Task 5).

- [ ] **Step 4: Correr.** `node --test` en verde (en `tests/01…14` solo `async`/`await`). Prueba manual de humo en demo (`python -m http.server 8765`): los pasos 1 a 15 de `tests/e2e-smoke.md` dan el mismo resultado.

- [ ] **Step 5: Punto de corte.** Mensaje: `Separa las escrituras en una capa de datos y elige el modo demo o conectado al cargar`

---

### Task 5: Cliente de la API y traducción al estado de la aplicación

**Files:**
- Create: `js/datos/cliente.js`, `js/datos/traduccion.js`, `js/datos/api.js`
- Modify: `index.html` (carga los tres después de `js/datos/demo.js`), `tests/harness.js` (los agrega a `DEFAULT_FILES`)
- Test: `tests/19-cliente-api.test.js`, `tests/20-traduccion.test.js`

**Interfaces:**
- Consumes: `elegirDatos`, `crearFetchFalso`, `loadApp(…, { modo: 'api', fetch })` (Task 4).
- Produces:
  - `window.clienteApi.pedir(metodo: 'GET'|'POST'|'PATCH', ruta: string, cuerpo?: object, opciones?: { sinSesion?: boolean, consulta?: Record<string,string|number> }): Promise<Resultado>`, con `Resultado = { ok: true, estado: number, datos: unknown } | { ok: false, estado: number, error: string }`. Prefijo `/api/v1`, `credentials: 'same-origin'`, `Content-Type: application/json` solo si hay cuerpo. Reglas:
    - error de red → `{ ok: false, estado: 0, error: MENSAJE_RED }`;
    - 401 (salvo con `sinSesion`) → llama a `window.alTerminarSesion()` y devuelve `{ ok: false, estado: 401, error: MENSAJE_SESION_TERMINADA }`;
    - 403 con `error === 'Confirma la firma con tu código del segundo factor.'` → `await window.pedirCodigoConfirmacion()`; si es `null` devuelve `MENSAJE_CONFIRMACION_CANCELADA`; si no, `POST /auth/confirmar { codigoTotp }`; si falla devuelve ese error; si pasa, repite la petición original **una sola vez** y devuelve lo que responda (aunque vuelva a ser 403);
    - 5xx con `idPeticion` → `error` = `` `${error} (referencia ${idPeticion})` ``;
    - respuesta que no es JSON → `'Ocurrió un error. Intenta de nuevo.'`.
  - `window.clienteApi.pedirArchivo(ruta: string): Promise<{ ok: true, blob: Blob, nombre: string } | { ok: false, error: string }>`; `nombre` sale de `content-disposition`.
  - `window.clienteApi.pedirTodo(ruta: string, limite: number, consulta?): Promise<Resultado>`: pagina con `limite`/`desplazamiento` hasta recibir menos de `limite` filas.
  - `window.clienteApi.unaVez(clave: string, fn: () => Promise<T>): Promise<T | { ok: false, error: MENSAJE_EN_CURSO }>`: mientras una `clave` está en vuelo, otra llamada con la misma clave responde `MENSAJE_EN_CURSO` sin llamar a `fn`.
  - `window.traduccion`, funciones puras (no leen `window.appState`):
    - `empresa(api)` → `{ id, name: nombre, rtn, email: correo ?? '', legalRep: representante ?? '', phone: telefono ?? '', address: direccion ?? '', status: estado, active: activo, createdAt: creadaEn, baja: bajaEn ? { at: bajaEn, reason: bajaMotivo } : undefined, assignments: [] }`;
    - `sustancia(api)` → `{ id, name: nombre, tariff: fraccion, module: apartado, gwp: pcg, gwpConfirmed: pcgConfirmado, gwpPending: !pcgConfirmado && pcg === null, gwpNote: pcgNota, refrigerant: refrigerante, kind: tipo ?? undefined, active: activo }` (confirmar los nombres exactos de campo contra `js/data/substances-catalog.js` y `js/views/substances.js` antes de escribir la prueba);
    - `anio(api)` → `{ id: 'fy_' + anio, year: anio }`;
    - `cuota(api)` → `{ id, company: empresaNombre, companyId: empresaId, substance: sustanciaNombre, substanceId: sustanciaId, limit: limiteTm, limitCO2: limiteTco2, year: anio, active: activo, saldo }`;
    - `asignar(empresas, asignacionesApi)` → copia de `empresas` con `assignments: [{ module: apartado, substance: sustanciaNombre, apiId: id, active: activo }]`;
    - `importacion(api)` → los campos de `appState.imports` que crea `submitImportRequest` (`module`, `company`, `companyId`, `type`, `tariff`, `qty`, `orderDate`, `arrivalDate`, `fiscalYear`, `productDescription`, `condition`, `itemKind`, `brand`, `origin`, `gasSubstanceId`, `gasLabel`, `status`, `requestFolio`, `trackingNumber`, `authCode`, `validUntil`, `requestedAt`) más `resolution` y `anulacion` con la forma de la demo (`{ decision, reason, by, at, short }`) a partir de `resolucion`/`anulacion` de la API (Task 7);
    - `solicitud(api)` → `{ id, folio, companyId: empresaId, module: apartado, status: estado, createdAt: creadaEn, expiresAt: venceEn, resolution, reutiliza, anterior, propuesta }`;
    - `movimiento(api)` → `{ id: 'n' + n, timestamp: 'AAAA-MM-DD HH:MM' en hora local, user: usuario ?? 'Sistema', module: nombre del apartado o 'Sistema', moduleId: apartado ?? undefined, companyId: empresaId ?? undefined, action: accion, kind: tipo }`;
    - `usuarioSesion(api)` → `{ id, username: usuario, role: rol, companyId: empresaId, active: true }`.
  - `window.datosApi` (esqueleto de esta task): `iniciar()`, `cargarTodo()`, `recargar(colecciones: Coleccion[])`, `vaciar()`, con `Coleccion = 'empresas' | 'sustancias' | 'anios' | 'cuotas' | 'asignaciones' | 'importaciones' | 'solicitudes' | 'bitacora'`, y `COLECCIONES_POR_OPERACION`:
    - registro y solicitudes: `['solicitudes', 'empresas', 'bitacora']`;
    - importaciones: `['importaciones', 'cuotas', 'bitacora']`;
    - cuotas: `['cuotas', 'bitacora']`; asignaciones: `['asignaciones', 'bitacora']`;
    - sustancias: `['sustancias', 'bitacora']`; años: `['anios', 'bitacora']`; editar empresa: `['empresas', 'bitacora']`;
    - baja/reactivación: empresa → todas menos `anios`; sustancia → `['sustancias', 'cuotas', 'asignaciones', 'bitacora']`; cuota → `['cuotas', 'bitacora']`; asignación → `['asignaciones', 'bitacora']`.
    `recargar` pide cada colección (empresas con `pedirTodo(…, 500)`, sustancias 1000, el resto 200; bitácora solo la primera página de 200 y solo si `can(usuario, 'viewAudit')`), traduce y reemplaza la colección en `appState` **solo si todas las peticiones pasaron**; si alguna falla, no toca `appState` y devuelve el error. Las operaciones que una escritura falle con 409 también recargan sus colecciones.

- [ ] **Step 1: Escribir las pruebas.**
  - `19-cliente-api`: cada regla de `pedir` con `crearFetchFalso`:
    - red → `MENSAJE_RED`, `estado 0`;
    - 401 → `alTerminarSesion` llamado una vez y `MENSAJE_SESION_TERMINADA`; con `sinSesion` no se llama;
    - 403 de confirmación + código `'123456'` + confirmar 200 + reintento 200 → `ok: true` y `fetch.llamadas` = `[POST /importaciones/1/resolver, POST /auth/confirmar, POST /importaciones/1/resolver]`, el cuerpo de confirmar es `{ codigoTotp: '123456' }`;
    - mismo caso con `pedirCodigoConfirmacion` → `null`: `MENSAJE_CONFIRMACION_CANCELADA` y una sola llamada;
    - confirmar responde 400 `{ error: 'Código incorrecto.' }` → ese error, sin reintento;
    - reintento vuelve a dar 403 → se devuelve, sin un segundo diálogo;
    - 500 `{ error: 'Ocurrió un error. Intenta de nuevo.', idPeticion: 'abc' }` → `'Ocurrió un error. Intenta de nuevo. (referencia abc)'`;
    - `pedirTodo` con 450 filas y límite 200 hace 3 peticiones con `desplazamiento` 0, 200 y 400;
    - `unaVez`: dos llamadas simultáneas con la misma clave → la segunda resuelve `MENSAJE_EN_CURSO` y `fn` corre una vez; al terminar, una tercera vuelve a correr `fn`.
  - `20-traduccion`: un caso por función con una respuesta de API escrita a mano (copiar la forma de los esquemas Zod de `backend/src/modulos/*/esquemas.ts`) y el objeto esperado completo. Además: `recargar(['cuotas'])` con la segunda página en error deja `appState.quotas` igual que antes y devuelve el error; `vaciar()` deja vacías todas las colecciones y `appState.usuarioSesion === null`.

- [ ] **Step 2: Correr y ver que fallan.** `node --test tests/19-cliente-api.test.js tests/20-traduccion.test.js`

- [ ] **Step 3: Implementar** los tres archivos según Interfaces. `alTerminarSesion` por ahora llama a `datosApi.vaciar()` (Task 6 le agrega la pantalla).

- [ ] **Step 4: Correr.** `node --test` en verde.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el cliente de la API y la traducción de sus respuestas al estado de la aplicación`

---

### Task 6: Entrar, estados de sesión, segundo factor y confirmación de firma

**Files:**
- Create: `js/views/sesion.js`, `js/modals/confirmar-firma.js`
- Modify: `js/datos/api.js` (sesión), `js/views/login.js`, `js/core/auth.js` (`currentUser` en modo API), `js/core/app.js` (ocultar en modo API el selector de usuario de demo y los avisos de demo), `index.html` (contenedor de las pantallas nuevas y carga de los dos archivos)
- Test: `tests/21-sesion-api.test.js`

**Interfaces:**
- Consumes: `clienteApi.pedir`, `traduccion.usuarioSesion`, `datosApi.cargarTodo/vaciar` (Task 5).
- Produces, en `datosApi`:
  - `login(identificador, contrasena)` → `POST /auth/entrar { usuario, contrasena }` con `sinSesion`; responde `{ ok: true, estado }` (estado de la API: `'falta_totp' | 'inscribir_totp' | 'cambiar_contrasena' | 'completa'`) o `{ ok: false, reason: 'api', error }`. Con `'completa'`, fija `appState.usuarioSesion` y llama a `cargarTodo()`.
  - `enviarCodigoTotp(codigo)` → `POST /auth/totp { codigoTotp }`.
  - `inscribirTotp()` → `POST /auth/totp/inscribir {}` → `{ ok: true, secreto, uri }`.
  - `activarTotp(codigo)` → `POST /auth/totp/activar { codigoTotp }`.
  - `cambiarContrasena(actual, nueva)` → `POST /auth/contrasena { contrasenaActual, contrasenaNueva }`.
  - Las cuatro devuelven `{ ok: true, estado }` y, si el estado es `'completa'`, cargan todo como `login`.
  - `logout()` → `POST /auth/salir {}` y `vaciar()`, aunque la petición falle.
  - `iniciar()` → `GET /auth/yo` con `sinSesion`: 200 con `'completa'` carga todo; 200 con otro estado muestra su pantalla; 401 muestra entrar.
  - `window.currentUser()` en modo API devuelve `appState.usuarioSesion`.
  - Botón "Cambiar contraseña" en la barra superior (solo modo API) que abre la misma pantalla de `'cambiar_contrasena'` con sesión completa; al terminar vuelve a la pestaña en que estaba.
  - `window.alTerminarSesion()`: `vaciar()`, `renderAuthScreen('login')` y el aviso `MENSAJE_SESION_TERMINADA` en la pantalla de entrar.
  - `window.renderPantallaSesion(estado)` en `js/views/sesion.js`: `'cambiar_contrasena'` (campos actual, nueva y repetir; si no coinciden: `'Las contraseñas no coinciden.'` sin llamar a la API), `'inscribir_totp'` (QR de `uri` con `new QRious({ value: uri, size: 200 })`, el secreto en texto agrupado de 4 en 4 y el campo de código), `'falta_totp'` (campo de código). Botón "Salir" en las tres.
  - `window.pedirCodigoConfirmacion(): Promise<string | null>` con `Swal.fire({ title: 'Confirma con tu código', text: 'Escribe el código de 6 dígitos de tu aplicación de autenticación. La confirmación dura 5 minutos.', input: 'text', inputAttributes: { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' }, showCancelButton: true, confirmButtonText: 'Confirmar', cancelButtonText: 'Cancelar', inputValidator: v => /^\d{6}$/.test(String(v).replace(/\s+/g, '')) ? null : 'Escribe los 6 dígitos.' })`; cancelar → `null`.

- [ ] **Step 1: Escribir las pruebas** `tests/21-sesion-api.test.js` (`loadApp(…, { modo: 'api', fetch })`; las de pantallas con `cargarConDom`):
  - `entrar completa carga el estado`: entrar 200 `completa` → se piden `/empresas`, `/sustancias`, `/anios`, `/cuotas`, `/asignaciones`, `/importaciones`, `/registro/solicitudes` y, para `jefe`, `/bitacora`; `currentUser().role === 'jefe'`.
  - `una empresa no pide la bitácora`.
  - `entrar con contraseña mala`: 401 `{ error: 'Usuario o contraseña incorrectos.' }` (el texto que dé la API; tomarlo de `backend/src/auth/rutas.ts`) → `{ ok: false, reason: 'api', error }` y `alTerminarSesion` **no** se llama.
  - `cada estado lleva a su pantalla`: `falta_totp`, `inscribir_totp` y `cambiar_contrasena` muestran su pantalla; la de inscribir tiene un `<canvas>` o `<img>` del QR y el secreto en texto.
  - `contraseñas distintas no llaman a la API`.
  - `cambiar la contraseña con sesión completa` envía `{ contrasenaActual, contrasenaNueva }` a `POST /auth/contrasena` y no vacía el estado.
  - `401 a media acción`: con sesión completa y datos cargados, `pedir('POST', '/cuotas', …)` responde 401 → `appState.companies`, `quotas`, `imports` vacíos, `usuarioSesion === null`, se ve la pantalla de entrar con `MENSAJE_SESION_TERMINADA` y `fetch.llamadas` no tiene un segundo `POST /cuotas` (Review Focus 2).
  - `salir vacía el estado aunque falle la red`.
  - `en modo API no hay selector de usuario de demo ni botón de restaurar` en el DOM.
  - `ninguna operación de sesión escribe localStorage ni sessionStorage` (cuenta `setItem` = 0).

- [ ] **Step 2: Correr y ver que fallan.** `node --test tests/21-sesion-api.test.js`

- [ ] **Step 3: Implementar.** `handleLoginSubmit` muestra `result.error` cuando `reason === 'api'` y, con `ok`, llama a `renderPantallaSesion(estado)` o entra a la aplicación si es `'completa'`.

- [ ] **Step 4: Correr.** `node --test` en verde.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las pantallas de entrada conectada, segundo factor, cambio de contraseña y confirmación de firma`

---

### Task 7: Contrato de firma v2, firmante guardado y verificación pública

**Files:**
- Create: `backend/src/db/migraciones/0011_firma_v2.sql`, `backend/src/firma/contrato.ts`, `backend/src/modulos/verificacion/{esquemas,servicio,rutas}.ts`
- Modify: `backend/src/firma/resoluciones.ts`, `backend/src/db/tipos.ts`, `backend/src/http/servidor.ts` (registra las rutas de verificación), `backend/src/modulos/importaciones/{esquemas,servicio}.ts` y `backend/src/modulos/registro/{esquemas,servicio}.ts` (campos `resolucion`/`anulacion`), `backend/test/seguridad-matriz.test.ts`, `backend/test/firma-resoluciones.test.ts`
- Test: `backend/test/firma-contrato.test.ts`, `backend/test/mod-verificacion.test.ts`

**Interfaces:**
- Produces:
  - Migración `0011_firma_v2.sql`:
    - columnas en `resoluciones`: `usuario_nombre text`, `contrato_firma smallint not null default 1` (check `in (1, 2)`), `importada boolean not null default false`, `fecha_original timestamptz`;
    - `firma`, `id_llave`, `confirmado_mfa_en` y `usuario_id` aceptan nulo solo si `importada`: check `importada or (firma is not null and id_llave is not null and confirmado_mfa_en is not null and usuario_id is not null)` y otro check `not importada or (firma is null and fecha_original is not null and usuario_nombre is not null)` (una fila v1 sigue siendo válida: `contrato_firma = 1` y `usuario_nombre` nulo);
    - `contenido_canonico('resoluciones', fila)` con versión 2 = los campos de la versión 1 más `usuario_nombre`, `contrato_firma`, `importada` y `fecha_original` (la versión 1 queda igual: las filas viejas siguen verificando);
    - `encadenar()` pone `version_canonica := 2` en `resoluciones` y `1` en las otras dos tablas;
    - `utoh.verificar_resolucion(p_codigo text)`, `security definer`, `search_path = utoh, pg_temp`, solo `utoh_app` la ejecuta: devuelve una fila con los datos de la resolución por `codigo_corto` (incluido `usuario_nombre`, o `usuarios.usuario` si es nulo en una fila v1) y, si `tipo_objeto = 'importacion'`, los del comprobante (folio UTOH, empresa, apartado, sustancia, fracción, cantidad, tCO2, fecha de orden, año fiscal, descripción y estado actual); ninguna fila si no existe.
  - `contrato.ts`:
    - `contenidoFirmadoV1(f: { folio: string | null; objeto: string; decision: string; motivo: string; usuario: string; fecha: string; hash_anterior: string })` → el objeto de hoy;
    - `contenidoFirmadoV2(f: …V1 & { tipo_objeto: string; empresa_id: string | null; apartado: string | null; id_llave: string })` → `{ v: 2, …todos esos campos }`;
    - `contenidoFirmado(fila)` elige por `contrato_firma`.
  - `registrarResolucion` firma `canonico(contenidoFirmadoV2(…))` y guarda `usuario_nombre`, `contrato_firma = 2`. Devuelve lo mismo que hoy.
  - `GET /verificar/:codigo` (params: `codigo` con la forma `^FD-[0-9A-F]{4}(-[0-9A-F]{4}){3}$`, otro valor da 400): 30 por IP por minuto con la clave `utoh:verificar_ip:<hmac>` (mismo patrón que `contarRegistroPorIp`); al pasarse, 429 `'Demasiadas consultas. Intenta de nuevo en un minuto.'`; sin fila, 404 `'No se encontró el comprobante.'`. Respuesta:
    `{ codigoCorto, contrato: 1 | 2, importada: boolean, firmado: Record<string, unknown> | null, firma: string | null (base64 del DER), idLlave: string | null, fechaOriginal: string | null, comprobante: { folio, empresa, apartado, sustancia, fraccion, cantidad, tco2, fechaOrden, anioFiscal, descripcion, decision, estadoActual } | null }`. `firmado` es exactamente el objeto que se pasó a `canonico` (null si `importada`).
  - `GET /llave-publica` → `{ pem: firmador.llavePublicaPem(), idLlave: idDeLlave(pem) }`.
  - `respuestaImportacion` agrega `resolucion: { codigoCorto, decision, motivo, por, creadaEn } | null` (la de aprobar o rechazar) y `anulacion: { codigoCorto, motivo, por, creadaEn } | null`; `respuestaSolicitud` agrega `resolucion` con la misma forma. `por` = `usuario_nombre` (o el usuario actual en filas v1).

- [ ] **Step 1: Escribir las pruebas.**
  - `firma-contrato`:
    - vector compartido con el frontend (Task 8 usa el mismo literal): `canonico(contenidoFirmadoV2({ folio: 'SOL-IMP-2026-M1-000003', objeto: '00000000-0000-4000-8000-000000000001', tipo_objeto: 'importacion', decision: 'aprobada', motivo: 'Cumple «requisitos»', usuario: 'jefe', empresa_id: '00000000-0000-4000-8000-000000000002', apartado: '1', fecha: '2026-12-08T15:00:00.000Z', hash_anterior: '0'.repeat(64), id_llave: '0123456789abcdef' }))` es igual a `'{"apartado":"1","decision":"aprobada","empresa_id":"00000000-0000-4000-8000-000000000002","fecha":"2026-12-08T15:00:00.000Z","folio":"SOL-IMP-2026-M1-000003","hash_anterior":"' + '0'.repeat(64) + '","id_llave":"0123456789abcdef","motivo":"Cumple «requisitos»","objeto":"00000000-0000-4000-8000-000000000001","tipo_objeto":"importacion","usuario":"jefe","v":2}'`;
    - una resolución nueva queda con `contrato_firma = 2`, `usuario_nombre = 'jefe'` y su firma verifica con `verificarFirma(canonico(contenidoFirmado(fila)), …)`;
    - una fila v1 insertada antes de la migración (con la función de firma de antes, copiada en la prueba) sigue verificando con `contenidoFirmadoV1`;
    - `verificar_cadena('resoluciones')` no reporta problemas con filas v1 y v2 mezcladas.
  - `mod-verificacion`:
    - un código de una importación aprobada → 200 con `firmado.v === 2`, `firmado.usuario === 'jefe'`, `comprobante.estadoActual === 'aprobada'`, y la firma verifica con la llave de `GET /llave-publica`;
    - tras anularla, el mismo código da `estadoActual: 'anulada'` y `decision: 'aprobada'`;
    - la respuesta no trae ninguna llave `hash`, `usuario_id`, `representante`, `telefono`, `direccion`, `rtn` ni `correo` a ninguna profundidad;
    - `FD-0000-0000-0000-0000` da 404 `'No se encontró el comprobante.'`; `hola` da 400;
    - la consulta 31 desde la misma IP en un minuto da 429 con el mensaje exacto;
    - `GET /importaciones` como la empresa dueña trae `resolucion.codigoCorto` y `resolucion.por === 'jefe'`.
  - Agregar `'GET /verificar/:codigo'` y `'GET /llave-publica'` como públicas a `seguridad-matriz.test.ts`.

- [ ] **Step 2: Correr y ver que fallan.** `npx vitest run test/firma-contrato.test.ts test/mod-verificacion.test.ts`

- [ ] **Step 3: Implementar** según Interfaces. Actualizar el comentario de contrato en `resoluciones.ts` para describir v1 y v2.

- [ ] **Step 4: Correr.** `npm test && npm run lint && npm run typecheck` en verde.

- [ ] **Step 5: Punto de corte.** Mensaje: `Firma las resoluciones con el contrato v2, guarda quién firmó y publica la verificación del comprobante`

---

### Task 8: `verificar.html` comprueba la firma en el navegador

**Files:**
- Create: `js/core/canonico.js`, `js/core/verificacion.js`
- Modify: `js/verificar.js` (modo `?c=`), `verificar.html` (carga `js/core/canonico.js` y `js/core/verificacion.js`; el pie de página explica la verificación), `js/core/receipt-link.js` (`buildVerifyUrl` en modo API), `tests/harness.js`
- Test: `tests/22-verificacion.test.js`

**Interfaces:**
- Consumes: `GET /api/v1/verificar/:codigo`, `GET /api/v1/llave-publica` (Task 7); `traduccion.importacion` deja `imp.resolution.short` (Task 5).
- Produces:
  - `window.canonico(valor): string`, mismas reglas que `backend/src/cripto/canonico.ts` (incluidos los rechazos).
  - `window.derAP1363(der: Uint8Array): Uint8Array` (64 bytes: `r` y `s` de 32 bytes cada uno, sin el cero de signo y con relleno a la izquierda); lanza con un DER mal formado.
  - `window.idDeLlave(pem: string): Promise<string>`: SHA-256 hex del DER SPKI, primeros 16 caracteres (igual que `idDeLlave` del backend).
  - `window.verificarComprobante(respuesta, llave: { pem, idLlave }): Promise<'valida' | 'no_valida' | 'historico'>`: `importada` → `'historico'`; en v2, `firmado.id_llave` distinto de `llave.idLlave` o de `idDeLlave(pem)` → `'no_valida'`; si no, `crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, llave P-256 importada como 'spki', derAP1363(firma), UTF-8 de canonico(firmado))`.
  - `buildVerifyUrl(imp)`: en modo API devuelve `verificar.html?c=<imp.resolution.short>`; en demo, la de hoy (`?d=`).
  - `js/verificar.js`: con `?c=` pide las dos rutas y muestra el título `'Firma válida'`, `'Firma no válida'` o `'Comprobante histórico'` (texto: `'Comprobante histórico importado, sin firma verificable.'`); con 404, `'No se encontró el comprobante.'`; con error de red, `'No se pudo consultar el comprobante.'`; si `estadoActual` difiere de `decision`, el aviso de hoy (`'El estado cambió después de emitirse…'`). Muestra lo firmado (folio, decisión, motivo, quién firmó y fecha) y el comprobante con `textContent`. Con `?d=` hace lo de hoy.

- [ ] **Step 1: Escribir las pruebas** `tests/22-verificacion.test.js`:
  - `canonico` da el mismo literal que el vector compartido de Task 7 (copiarlo exacto) y rechaza `undefined`, `NaN`, `new Date()` y referencias circulares.
  - `derAP1363`: con una firma generada en la prueba por `crypto.sign('sha256', datos, { key, dsaEncoding: 'der' })` es igual a la misma firma con `dsaEncoding: 'ieee-p1363'`; repetir con 200 firmas para cubrir `r`/`s` con cero de signo y cortos.
  - `verificarComprobante`: con una llave P-256 generada en la prueba y una respuesta armada como la de la API → `'valida'`; cambiar `firmado.motivo` → `'no_valida'`; `idLlave` distinto → `'no_valida'`; `importada: true` → `'historico'`; una respuesta v1 (`contrato: 1`, sin `v`) firmada con su contenido → `'valida'`.
  - `buildVerifyUrl` en modo API termina en `verificar.html?c=FD-A1F3-9C0E-77B2-04DD`; en demo conserva `?d=`.
  - `js/verificar.js` en jsdom con `crearFetchFalso`: cada uno de los cinco resultados muestra su título exacto; un `motivo` con `<img src=x onerror=…>` aparece como texto (no hay `<img>` en el DOM).

- [ ] **Step 2: Correr y ver que fallan.** `node --test tests/22-verificacion.test.js`

- [ ] **Step 3: Implementar** según Interfaces.

- [ ] **Step 4: Correr.** `node --test` en verde.

- [ ] **Step 5: Punto de corte.** Mensaje: `La página de verificación comprueba la firma de la resolución con la llave pública`

---

### Task 9: Modo API: registro de empresas y solicitudes de registro

**Files:**
- Modify: `js/datos/api.js`, `js/views/login.js` (mensaje de registro con lo que devuelva la API), `js/views/requests.js` y `js/views/company-portal.js` (botones deshabilitados mientras la operación está en vuelo)
- Test: `tests/23-api-operaciones.test.js` (sección "registro")

**Interfaces:**
- Consumes: `clienteApi`, `COLECCIONES_POR_OPERACION`, `recargar` (Task 5).
- Produces, en `datosApi`:
  - `submitRegistration(input)` → `POST /registro { nombre, rtn, correo, representante, telefono, direccion, contrasena, apartados }` con `sinSesion`, a partir de los campos que hoy recibe la versión demo; responde `{ ok: true, folios, usuario, mensaje }` o `{ ok: false, error }`.
  - `requestAdditionalModule(companyId, module)` → `POST /registro/apartados { apartado }`.
  - `cancelRegistrationRequest(requestId)` → `POST /registro/solicitudes/:id/cancelar {}`.
  - `resolveRegistration(requestId, decision, reason)` → `unaVez('registro:' + requestId, …)` con `POST /registro/solicitudes/:id/resolver { decision, motivo }`; responde `{ ok: true, codigoCorto }`.
  - `expireRegistrationRequests()` → `recargar(['solicitudes'])` (la API vence sola).
  - Todas recargan sus colecciones al terminar, también con 409.

- [ ] **Step 1: Escribir las pruebas** (`loadApp(…, { modo: 'api', fetch })` con sesión de `jefe` o de empresa cargada):
  - `registrar envía el cuerpo exacto` y no envía `apartados` repetidos.
  - `resolver envía decision y motivo y recarga solicitudes, empresas y bitácora`.
  - `resolver dos veces a la vez hace una sola petición` y la segunda responde `MENSAJE_EN_CURSO`.
  - `resolver con 409 'La solicitud ya no está pendiente.'` devuelve ese error y recarga las solicitudes.
  - `la confirmación TOTP se pide y se reintenta` (403 de confirmación → diálogo → confirmar → reintento → `ok`).

- [ ] **Step 2–4: fallar, implementar, pasar.** `node --test tests/23-api-operaciones.test.js`, luego `node --test`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Conecta el registro de empresas y la resolución de solicitudes de registro con la API`

---

### Task 10: Modo API: importaciones y comprobante

**Files:**
- Modify: `js/datos/api.js`, `js/modals/import-modal.js` (no cierra el modal ni borra los campos si la operación falla), `js/views/requests.js` y `js/modals/edit-delete.js` (`annulImportPrompt`: botón deshabilitado en vuelo), `js/modals/receipt.js` (en modo API, el comprobante usa `imp.resolution` traducido)
- Test: `tests/23-api-operaciones.test.js` (sección "importaciones")

**Interfaces:**
- Produces, en `datosApi`:
  - `submitImportRequest(data)` → `POST /importaciones { apartado, sustanciaId, fraccion, cantidad, fechaOrden, fechaLlegada, descripcion, estadoEquipo, tipoArticulo, marca, origen, gasSustanciaId, gasTexto, cargaGasKg }`, con `sustanciaId`/`gasSustanciaId` buscados por nombre y apartado en `appState.substances` (si no se encuentra: `{ ok: false, error: 'Selecciona una sustancia del catálogo.' }` sin llamar a la API); responde `{ ok: true, imp }` con la fila traducida.
  - `cancelImportRequest(impId)` → `POST /importaciones/:id/cancelar {}`.
  - `resolveImportRequest(impId, decision, reason)` → `unaVez('importacion:' + impId, …)` con `POST /importaciones/:id/resolver { decision, motivo }`.
  - `annulImport(impId, reason)` → `unaVez('importacion:' + impId, …)` con `POST /importaciones/:id/anular { motivo }`.

- [ ] **Step 1: Escribir las pruebas:**
  - `solicitar envía el cuerpo exacto` para apartado 1 y apartado 3 (con los campos de equipo).
  - `error de red al solicitar no cambia nada` (Review Focus 1): `JSON.stringify(appState)` idéntico antes y después, resultado `{ ok: false, error: MENSAJE_RED }`; en jsdom, el modal sigue abierto y los campos conservan lo escrito.
  - `500 al solicitar` muestra el error con su referencia y tampoco cambia `appState`.
  - `aprobar recarga importaciones, cuotas y bitácora`, y el comprobante de esa importación tiene `resolution.short` igual al `resolucion.codigoCorto` de la API.
  - `doble clic al aprobar` (Review Focus 3): dos llamadas simultáneas → una sola `POST …/resolver` y `MENSAJE_EN_CURSO`; 409 en la primera → su mensaje y recarga.
  - `anular pide confirmación cuando la API la exige`.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Conecta las solicitudes de importación, su resolución y su anulación con la API`

---

### Task 11: Modo API: cuotas, asignaciones, catálogo y años fiscales

**Files:**
- Modify: `js/datos/api.js`, `js/views/years.js` y `js/modals/edit-delete.js` (en modo API se oculta "Editar año": la API no tiene esa ruta)
- Test: `tests/23-api-operaciones.test.js` (sección "catálogo y cuotas")

**Interfaces:**
- Produces, en `datosApi` (las que hoy devuelven `boolean` y muestran su aviso siguen así: el aviso usa el `error` de la API):
  - `saveQuotaToDB(company, substance, limit, year, limitCO2)` → si existe cuota activa para empresa, sustancia y año en `appState.quotas`, `PATCH /cuotas/:id { limiteTm, limiteTco2 }`; si no, `POST /cuotas { empresaId, sustanciaId, anio, limiteTm, limiteTco2 }`.
  - `editQuota(quotaId, limit, limitCO2)` → `PATCH /cuotas/:id { limiteTm, limiteTco2 }`.
  - `saveAssignmentToDB(company, module, substance)` → `POST /asignaciones { empresaId, apartado, sustanciaId }`.
  - `addSubstance(campos)` → `POST /sustancias { nombre, fraccion, apartado, pcg, refrigerante }`; `editSubstance(subId, campos)` → `PATCH /sustancias/:id` con solo los campos cambiados.
  - `addFiscalYear(year)` → `POST /anios { anio }`; `editFiscalYear` → `{ ok: false, error: 'Los años fiscales no se editan. Agrega el año correcto.' }` sin llamar a la API.

- [ ] **Step 1: Escribir las pruebas:** el cuerpo exacto de cada operación; `saveQuotaToDB` elige `PATCH` cuando la cuota ya existe y `POST` cuando no; cada una recarga sus colecciones; un 400 de la API (por ejemplo `'Capture un año válido.'`) llega tal cual al aviso; `editFiscalYear` no llama a `fetch`.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Conecta las cuotas, las asignaciones, el catálogo y los años fiscales con la API`

---

### Task 12: Modo API: empresas, bajas y reactivaciones

**Files:**
- Modify: `js/datos/api.js`, `js/modals/edit-delete.js` (botones de baja deshabilitados en vuelo)
- Test: `tests/23-api-operaciones.test.js` (sección "empresas y bajas")

**Interfaces:**
- Produces, en `datosApi`:
  - `updateCompany(id, fields)` → `PATCH /empresas/:id` con `{ nombre, rtn, correo, representante, telefono, direccion }` (solo los cambiados, traducidos de `name`, `rtn`, `email`, `legalRep`, `phone`, `address`).
  - `deactivateEntity(kind, id, reason)` → `POST /bajas { tipo, id, motivo }` y `reactivateEntity` → `POST /reactivaciones { … }`, con `tipo` = `{ company: 'empresa', substance: 'sustancia', quota: 'cuota', assignment: 'asignacion' }[kind]`. Para `assignment`, `id` llega como `companyId|module|substance` (la clave de la demo) y se envía el `apiId` de esa asignación. La de empresa va con `unaVez('empresa:' + id, …)` porque se firma.

- [ ] **Step 1: Escribir las pruebas:** cuerpo exacto para cada `kind`, incluida la traducción de la clave de asignación a su `apiId`; recarga según `COLECCIONES_POR_OPERACION`; la baja de empresa pide confirmación TOTP y no se envía dos veces en paralelo; `deactivationBlocker` sigue avisando antes de pedir el motivo con los datos traducidos.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Conecta la edición de empresas y las bajas y reactivaciones con la API`

---

### Task 13: Modo API: historial, bitácora, exportar y herramientas

**Files:**
- Modify: `js/datos/api.js`, `js/views/history.js`, `js/views/audit.js`, `js/views/tools.js`, `js/services/export-xlsx.js`, `backend/src/modulos/herramientas/{esquemas,servicio,rutas}.ts`, `backend/test/seguridad-matriz.test.ts`
- Test: `tests/23-api-operaciones.test.js` (sección "consultas"), `backend/test/mod-herramientas.test.ts` (casos nuevos)

**Interfaces:**
- Produces:
  - `datosApi.cargarHistorial(companyId, { kind, from, to })` → `GET /historial/empresas/:id?tipo=&desde=&hasta=&limite=200`; guarda en `appState.historial[companyId] = { movimientos, firmas }` (traducidos). En modo API, `renderHistory` lee de ahí y llama a cargar al abrir la vista o cambiar un filtro; `companyHistory`/`companySignedRecords` de demo no cambian.
  - `datosApi.cargarBitacora({ tipo, desde, hasta, apartado, antesDe })` → `GET /bitacora`; botón "Ver más" con `siguiente` como `antesDe`.
  - `datosApi.exportToExcel()` → `pedirArchivo('/exportar/respaldo')` y descarga con un `<a download>` sobre `URL.createObjectURL(blob)`; en modo API no se carga `xlsx` para exportar.
  - `datosApi.verifySignatureChain()` → `POST /herramientas/cadenas/verificar {}`; la vista muestra "Sin problemas" o la lista `{ tabla, n, problema }`.
  - `GET /api/v1/herramientas/usuarios` (backend): sesión; si el rol no es `jefe` ni `ing`, 403 `'No tienes permiso para esta acción.'`. Devuelve `[{ id, usuario, rol, empresaNombre: string | null, activo }]` solo de los usuarios que quien pregunta puede restablecer según la matriz de la Etapa 2 (ing: empresas y admins; jefe: ing y admins).
  - `datosApi.cargarUsuarios()`, `restablecerContrasena(userId)` → `POST /herramientas/usuarios/:id/restablecer-contrasena {}` (muestra la temporal una sola vez en un aviso con botón copiar, nunca la guarda en `appState`), `restablecerTotp(userId)` → `POST …/restablecer-totp {}`.
  - En modo API, `renderTools` muestra solo "Exportar a Excel", "Verificar cadena de firmas" y "Restablecer acceso" (lista de `cargarUsuarios`); oculta "Cargar respaldo (JSON)", "Restaurar datos de demostración" y "Reintentar migración".

- [ ] **Step 1: Escribir las pruebas.**
  - Frontend: la URL exacta del historial con filtros; "Ver más" envía `antesDe`; exportar llama a `GET /api/v1/exportar/respaldo` y crea el enlace con el nombre de `content-disposition`; en modo API `renderTools()` no contiene `'Restaurar demostración'` ni `'Cargar respaldo'` (Review Focus 4); la contraseña temporal no queda en `JSON.stringify(appState)`.
  - Backend: `GET /herramientas/usuarios` como ing incluye empresas y admins pero no al jefe ni a sí mismo; como jefe incluye ing y admins pero no jefes ni empresas; como admin1 o empresa da 403; ninguna fila trae `hash_contrasena` ni `secreto_cifrado`. Agregar la fila a `seguridad-matriz.test.ts`.

- [ ] **Step 2–4: fallar, implementar, pasar.** `node --test` y `cd backend && npm test && npm run lint && npm run typecheck`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Conecta el historial, la bitácora, la exportación y las herramientas con la API`

---

### Task 14: Importar un respaldo JSON v2 por consola

**Files:**
- Create: `backend/src/db/migraciones/0012_importacion_respaldo.sql`, `backend/src/respaldo/validar.ts`, `backend/src/respaldo/importar.ts`, `backend/scripts/respaldo-importar.ts`
- Modify: `backend/src/config/index.ts` (`cargarConfigImportacion`), `backend/package.json` (`"respaldo:importar": "tsx scripts/respaldo-importar.ts"`), `backend/.env.example` (comentario: el comando lee `DATABASE_URL_SISTEMA`, `REDIS_URL` y `LLAVE_DATOS_ARCHIVO`)
- Test: `backend/test/respaldo-validar.test.ts`, `backend/test/respaldo-importar.test.ts`

**Interfaces:**
- Produces:
  - `0012_importacion_respaldo.sql`:
    - `utoh.consecutivo_al_menos(p_clave text, p_minimo bigint) returns void`, `security definer`, solo `utoh_sistema` la ejecuta: deja `consecutivos.ultimo = greatest(ultimo, p_minimo)`;
    - los disparadores de la migración 0005 que fuerzan `now()` en `creada_en`, `vence_en`, `resuelta_en` y `anulada_en` conservan el valor recibido solo cuando `utoh.ctx_rol() = 'sistema'` (que únicamente `utoh_sistema` o el dueño pueden fijar); para la API todo sigue igual.
  - `ConfigImportacion = ConfigSistema & { llaveDatosArchivo: string }` y `cargarConfigImportacion(env)`.
  - `analizarRespaldo(json: unknown): AnalisisRespaldo`, pura: reutiliza las reglas de `validateV2Backup`/`validateDatabasePayload` (`js/modals/import-db.js`) portadas a TypeScript y devuelve `{ errores: string[], importable: { sustancias, anios, empresas, usuariosEmpresa, cuotas, asignaciones, solicitudes, importaciones, resolucionesHistoricas, entradasBitacora: number }, omitidos: { elemento: string, motivo: string }[] }`. Los usuarios del personal se omiten con el motivo `'Usuario del personal: créalo con usuario:crear.'`.
  - `importarRespaldo(trx, analisis, deps: { cifrador, reloj }): Promise<{ resumen, temporales: { usuario, correo, temporal }[] }>`, dentro de una transacción con contexto `sistema`:
    - antes de escribir, si ya existe una empresa con el mismo RTN (por dígitos) o el mismo nombre, lanza `'La base ya tiene la empresa "<nombre>". No se importó nada.'`;
    - sustancias por nombre y apartado (reutiliza las del catálogo sembrado), años, empresas (representante, teléfono y dirección cifrados con `cifrador`), usuarios `empresa` con contraseña temporal de 16 caracteres base64url, `debe_cambiar_contrasena = true` y `activo` del respaldo, cuotas, asignaciones, solicitudes de registro e importaciones con su estado y sus fechas;
    - cada resolución del respaldo con `short` se guarda en `resoluciones` con `importada = true`, `codigo_corto = short`, `usuario_nombre = by`, `fecha_original = at`, sin firma;
    - avanza los consecutivos con `consecutivo_al_menos` para cada prefijo de folio importado;
    - escribe una fila `seguridad` `'Importó un respaldo JSON v2'` con el resumen, y la bitácora vieja resumida: una fila `general` por empresa (y una sin empresa) con `detalle.entradas` = las 500 más recientes `{ fecha, usuario, modulo, accion }` con su fecha original y `detalle.omitidas` = el resto.
  - CLI `npm run respaldo:importar -- <archivo.json> [--confirmar]` (en desarrollo: `node --env-file=.env --import tsx scripts/respaldo-importar.ts …`, como `usuario:crear`):
    - sin `--confirmar` imprime el análisis y termina sin escribir;
    - con `--confirmar` importa y escribe `secretos/importacion-<AAAA-MM-DD-HHMMSS>.csv` (columnas `usuario,correo,contrasena_temporal`) con modo `0o600`, e imprime solo la ruta del archivo, nunca las contraseñas;
    - archivo de más de 10 MB, JSON inválido o con `errores` → código de salida ≠ 0 y nada escrito.

- [ ] **Step 1: Escribir las pruebas.**
  - `respaldo-validar`: el estado de `buildDemoStateV2()` (generado con el arnés del frontend y guardado como `backend/test/fixtures/respaldo-demo-v2.json`, sin datos reales) da `errores: []` y los conteos esperados; los 5 usuarios del personal quedan en `omitidos` con el motivo exacto; un respaldo sin `companies` o con un `id` repetido da el mismo mensaje que `validateDatabasePayload`.
  - `respaldo-importar` (contra `utoh_pruebas`):
    - sin `--confirmar` no cambia ningún conteo de tablas;
    - con `--confirmar`: las empresas tienen `representante_cifrado` que se descifra al original; los usuarios importados tienen `debe_cambiar_contrasena = true` y entrar con la temporal del CSV deja la sesión en `cambiar_contrasena`; el CSV tiene modo `0o600` (se omite la comprobación de modo en `win32`);
    - una importación aprobada conserva `folio_utoh`, `codigo_autorizacion`, `creada_en` y `resuelta_en` del respaldo;
    - `GET /verificar/<short importado>` responde `importada: true`, `firmado: null`, `fechaOriginal` igual a la del respaldo;
    - una solicitud nueva creada por la API después de importar recibe un folio mayor que el mayor importado;
    - correr la importación dos veces: la segunda falla con `'La base ya tiene la empresa "FrioMax S.A.". No se importó nada.'` y los conteos no cambian;
    - `verificar_cadena` de las tres tablas no reporta problemas;
    - con `ENTORNO` ausente, el comando termina con código ≠ 0.
  - Fuera de `sistema` nada cambia: como `utoh_app` con contexto `jefe`, un `update` que pasa una solicitud a `aprobada` con `resuelta_en` de 2020 queda con `resuelta_en ≈ now()`, y un `insert` de importación con `creada_en` de 2020 queda con `now()`.

- [ ] **Step 2–4: fallar, implementar, pasar.** `npm test && npm run lint && npm run typecheck && npm run seguridad`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega la importación por consola de un respaldo JSON v2 del navegador`

---

### Task 15: Pruebas de extremo a extremo contra la API local

**Files:**
- Create: `backend/playwright.config.ts`, `backend/e2e/preparar.ts`, `backend/e2e/ayuda.ts`, `backend/e2e/sesion.spec.ts`, `backend/e2e/flujo.spec.ts`, `backend/e2e/csp.spec.ts`, `backend/e2e/red.spec.ts`
- Modify: `backend/package.json` (`@playwright/test` exacto y `"e2e": "playwright test"`), `backend/eslint.config.js` y `backend/tsconfig.json` (incluyen `e2e/` si hace falta para lint y tipos), `backend/vitest.config.ts` (sin cambio: su `include` es `test/**`)

**Interfaces:**
- Consumes: todas las tasks anteriores; `asegurarSuperLocal` (`backend/test/global.ts`), `migrarHastaUltima`, las semillas (`npm run semillas:catalogo`, `semillas:demo`) y `codigoEn` de `backend/src/auth/totp.ts`.
- Produces:
  - `preparar.ts` (`globalSetup`, devuelve el `teardown`):
    - recrea la base `utoh_e2e` igual que `test/global.ts` recrea `utoh_pruebas` (mismos permisos), la migra y la siembra con `DEMO_CONTRASENA='Demo2026!UTOH'`;
    - borra en Redis las llaves `utoh:registro_ip:*`, `utoh:verificar_ip:*` y `utoh:intentos:*`;
    - arranca `tsx src/servidor.ts` como proceso hijo con `PUERTO=3100`, `DATABASE_URL_APP` apuntando a `utoh_e2e` y `ORIGENES_PERMITIDOS=http://localhost:3100`, espera `GET /api/v1/salud` y lo detiene en el `teardown`.
    - **Nunca** corre `docker compose down -v` ni toca la base `utoh`.
  - `playwright.config.ts`: `baseURL: 'http://localhost:3100'`, solo Chromium, `workers: 1`, `globalSetup: './e2e/preparar.ts'`.
  - `ayuda.ts`:
    - `entrarComo(page, usuario, contrasena = 'Demo2026!UTOH')` atraviesa el estado que aparezca: cambia la contraseña (y la recuerda para ese usuario), inscribe el TOTP leyendo el secreto en pantalla y escribiendo `codigoEn`, o escribe el código;
    - `siguienteCodigo(usuario)` espera al siguiente paso de 30 s si el último código de ese usuario fue del mismo paso (la API no acepta un código dos veces);
    - `erroresCsp(page)` junta los mensajes de consola que contienen `'Content Security Policy'`.
  - Especificaciones:
    - `sesion.spec.ts`: el jefe entra, inscribe el TOTP y llega a su pantalla; sale; `ing.sistemas` entra; a media sesión se borran las cookies y un clic en "Exportar a Excel" lleva a la pantalla de entrar con `MENSAJE_SESION_TERMINADA` (Review Focus 2).
    - `flujo.spec.ts`: una empresa nueva se registra en los apartados 1 y 3; el jefe aprueba el apartado 1 escribiendo el código en el diálogo de confirmación; asigna 50 TM de R-134a; la empresa entra (cambia su contraseña si se la piden) y solicita 10 TM; el jefe hace doble clic en "Aprobar" y queda una sola resolución (Review Focus 3); el comprobante muestra la firma `FD-…`; abrir la liga del QR muestra `'Firma válida'`; el jefe anula y la misma liga muestra el aviso de estado cambiado.
    - `csp.spec.ts`: para `jefe`, `admin.cuota`, `admin.sincuota`, `admin.equipos`, `ing.sistemas` y `friomax.sa`, abrir cada pestaña visible y cada modal principal; `erroresCsp` vacío; `await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)])` da `[[], []]`; no se ve el selector de usuario de demo (Review Focus 4 y 5).
    - `red.spec.ts`: con `page.route('**/api/v1/importaciones', r => r.abort())` la empresa envía una solicitud: el modal sigue abierto con lo escrito, se ve `MENSAJE_RED` y la tabla no muestra una fila nueva (Review Focus 1).

- [ ] **Step 1: Instalar.** `cd backend && npm install --save-exact --save-dev @playwright/test` y `npx playwright install chromium` (descarga el navegador; no es una búsqueda web).

- [ ] **Step 2: Escribir `preparar.ts`, `ayuda.ts` y las cuatro especificaciones.**

- [ ] **Step 3: Correr.**

  Run (desde `backend/`, con los contenedores ya arriba): `docker compose up -d --wait && npm run e2e`
  Expected: las cuatro especificaciones pasan. Si `__Host-utoh_sesion` no se conserva en `http://localhost`, detenerse y reportar: no se debilita la cookie.

- [ ] **Step 4: Correr todo.** `npm test && npm run lint && npm run typecheck`, y en la raíz `node --test`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega pruebas de extremo a extremo del frontend conectado a la API local`

---

### Task 16: Documentación y cierre de la etapa

**Files:**
- Modify: `README.md` (raíz), `backend/README.md`, `index.html` y `verificar.html` (todos los `?v=` pasan a `?v=20261208`), `tests/e2e-smoke.md` (nota: la prueba manual de la demo sigue igual; la conectada vive en `backend/e2e/`)
- Test: `tests/24-version-recursos.test.js`

- [ ] **Step 1: Escribir la prueba** `tests/24-version-recursos.test.js`: todo `src`/`href` local de `index.html` y `verificar.html` termina en `?v=20261208`.

- [ ] **Step 2: Correr y ver que falla; cambiar los `?v=`; correr y ver que pasa.**

- [ ] **Step 3: README de la raíz.** Secciones nuevas o cambiadas:
  - los dos modos (demo en Pages o con doble clic; conectado cuando lo sirve la API) y qué cambia en cada uno;
  - cómo recompilar el CSS (`npm ci && npm run css:compilar`) y actualizar `vendor/` (`npm run vendor:copiar`), y que ambos resultados se versionan;
  - las pruebas: `node --test` (raíz) y `npm run e2e` (en `backend/`, con los contenedores arriba; nunca `docker compose down -v`).
- [ ] **Step 4: README del backend.** Secciones nuevas:
  - abrir el sistema conectado: `npm run iniciar` y `http://localhost:3000` (el origen debe estar en `ORIGENES_PERMITIDOS`);
  - las rutas nuevas (tabla de este plan) y la CSP del frontend;
  - el contrato de firma v1 y v2 y cómo verifica `verificar.html`;
  - `respaldo:importar`: qué importa, qué no, dónde queda el CSV de contraseñas temporales y que se borra después de entregarlas.

- [ ] **Step 5: Verificación completa.**

  Run (en `backend/`): `docker compose up -d --wait && npm ci && npm run migrar && npm test && npm run lint && npm run typecheck && npm run seguridad && npm run e2e`
  Run (en la raíz): `npm ci && npm run css:compilar && git diff --exit-code css/app.css && node --test`
  Expected: todo pasa; `css/app.css` no cambia al recompilar; `git status` no muestra `.env`, `secretos/`, `node_modules/`, `.serena/` ni `.superpowers/`.

- [ ] **Step 6: Punto de corte.** Mensaje: `Documenta los dos modos del frontend, la verificación del comprobante y la importación del respaldo`

---

## Queda para etapas siguientes (no es hueco de este plan)

- **Despliegue (Etapa 4):** KMS para firmar (con rotación: `id_llave` ya viaja en el contrato v2), WAF y CAPTCHA, S3 WORM, Secrets Manager y `trustProxy` detrás del balanceador (el límite por IP de `/verificar` depende de él).
- Passkeys y recuperación por correo.
