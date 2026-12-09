# Backend UTOH — Etapa 2: API — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir sobre la base de la Etapa 1 la API REST `/api/v1` que reproduce cada operación del frontend con sus mismas reglas, ahora del lado del servidor. Incluye autenticación (Argon2id, sesiones en Redis, TOTP), permisos `can()` iguales a `permissions.js`, firma de resoluciones con confirmación TOTP, exportar a Excel y herramientas del `ing`.

**Architecture:** Fastify 5 + TypeScript. Cada ruta declara con Zod su capacidad, su entrada y su salida. Un envoltorio propio (`ruta()`) valida la entrada, revisa `can()` y pasa la salida por su esquema, de modo que un campo que no está en el esquema nunca sale. Cada petición autenticada corre en `conContexto(db, ctx, fn)` como `utoh_app`, así que la RLS de la Etapa 1 repite la revisión de permisos. Lo que no tiene sesión (registro público, vencimientos, inicio de sesión) usa funciones `security definer` de semántica fija, nunca el contexto `sistema`: la API no puede declararse `sistema` (Etapa 1, I-1).

**Tech Stack:** Node 22, TypeScript ESM `strict`, Fastify 5, `@fastify/helmet`, `@fastify/cors`, `@fastify/cookie`, Zod 4 (validación y OpenAPI con `z.toJSONSchema`), Kysely + `pg`, `ioredis`, `@node-rs/argon2`, `exceljs`, Vitest con `fastify.inject` contra PostgreSQL y Redis reales.

**Spec:** `docs/superpowers/specs/2026-12-02-backend-bd-design.md`, §2, §5, §6.2, §6.4, §7–§11 y §12 (etapa 2). Quien ejecute debe leer ambos. El plan de la Etapa 1 (`docs/superpowers/plans/2026-12-04-backend-bd-etapa1.md`) describe lo que ya existe.

## Global Constraints

- Todo vive en `backend/`. Nada del backend importa archivos fuera de `backend/`. Los archivos del frontend (`js/…`) solo se **leen** como referencia de reglas y mensajes.
- Cero secretos en el repo, que es público. Las variables nuevas van en `.env.example` con valores obviamente falsos.
- La configuración falla cerrado. La API usa solo `cargarConfigApi()`: nunca carga `DATABASE_URL_DUENO` ni `DATABASE_URL_SISTEMA`. El servidor **se niega a arrancar** si falta algo.
- La API se conecta solo como `utoh_app` y nunca fija el rol `sistema`. Lo que corre sin sesión pasa por funciones `security definer` con `search_path = utoh, pg_temp`, `revoke … from public` y `grant execute … to utoh_app`.
- Contraseñas: Argon2id con m = 19456 KiB, t = 2, p = 1 como mínimo. Longitud de 12 a 128 caracteres. Se rechazan las comunes de una lista local. No se exigen combinaciones raras.
- Sesión:
  - token aleatorio de 256 bits en la cookie `__Host-utoh_sesion` (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`);
  - en Redis solo se guarda su SHA-256;
  - inactividad de 30 minutos y máximo absoluto de 8 horas.
- TOTP obligatorio para `jefe`, `admin1/2/3` e `ing`, y opcional para `empresa`. Parámetros RFC 6238: SHA-1, 6 dígitos, pasos de 30 s y ventana de ±1 paso.
- CSRF: `SameSite=Strict` más el encabezado `Origin`, que debe estar en `ORIGENES_PERMITIDOS`. Se revisa en toda petición que no sea `GET` o `HEAD`. Si falta o no coincide: 403.
- Errores hacia fuera:
  - los de negocio llevan su mensaje exacto en español;
  - los internos dicen "Ocurrió un error. Intenta de nuevo." y llevan el id de petición, nunca la traza.
- Respuestas: siempre pasan por su esquema Zod. Nunca contienen `hash_contrasena`, `secreto_cifrado`, columnas `*_cifrado` sin descifrar, tokens ni la firma en binario. La firma va en base64 solo donde el esquema la pide.
- `pino` redacta `contrasena`, `contrasenaActual`, `contrasenaNueva`, `codigoTotp`, `cookie`, `set-cookie`, `authorization` y `token`.
- Versiones exactas (`npm install --save-exact`) y `package-lock.json` versionado.
- Pruebas contra PostgreSQL y Redis reales, nunca simulados. Las de HTTP usan `servidor.inject()`.
- Textos, comentarios y mensajes en español neutro o mexicano, sin voseo.
- Commits: un commit por task, con el mensaje del "punto de corte", **solo si Julián lo autoriza**. Nunca push. El mensaje no menciona herramientas de IA y no incluye errores ni pendientes. `.serena/` y `.superpowers/` nunca entran.
- Rama de trabajo: `feat/backend/api`, creada desde `feat/backend/base-de-datos`.

## Review Focus

1. **Reloj de la API adelantado respecto al de la base.** `totp_marcar_paso` lanza 22023 con un paso futuro. Se espera que el usuario vea "Código incorrecto." y nunca un 500. Prueba en Task 4.
2. **Cuerpo con campos de más, `Content-Type` distinto de JSON o cuerpo de más de 100 KB.** Se espera 400, 415 o 413, sin traza y sin efecto en la base. Prueba en Task 2.
3. **Una sesión abierta cuando a su usuario le cambian la contraseña, lo restablecen o dan de baja a su empresa.** Se espera que la siguiente petición con esa cookie reciba 401. Prueba en Task 5 (servicio) y Task 15 (restablecer desde herramientas).
4. **Solicitud de registro con el plazo cumplido que la tarea de vencimientos aún no barrió.** Se espera que se liste como `vencida` y que resolverla responda "La solicitud ya venció.". Prueba en Task 9.
5. **Doble clic: la misma resolución enviada dos veces al mismo tiempo.** Se espera una sola fila en `resoluciones` y que la segunda responda "La solicitud ya no está pendiente.". Prueba en Task 8.

---

## Estructura de archivos

```
backend/src/
  servidor.ts                    main: cargarConfigApi(process.env) → crearServidor → listen; vencimientos cada minuto
  http/servidor.ts               crearServidor(deps): Fastify + helmet + cors + cookie + límites + errores + rutas
  http/ruta.ts                   ruta(app, def): envoltorio Zod + capacidad + contexto
  http/errores.ts                ErrorNegocio, mapeo de errores de Postgres a mensajes
  http/openapi.ts                documento OpenAPI desde las definiciones de ruta
  http/origen.ts                 revisión de Origin (CSRF)
  auth/contrasenas.ts            hashContrasena, verificarContrasena, validarContrasenaNueva
  auth/contrasenas-comunes.txt   lista local
  auth/intentos.ts               límite de intentos por cuenta e IP (Redis)
  auth/totp.ts                   generarSecreto, codigoEn, verificarCodigo, uriOtpauth
  auth/sesiones.ts               crearSesion, leerSesion, avanzarSesion, cerrarSesion, cerrarSesionesDeUsuario
  auth/rutas.ts                  /auth/*
  politicas/can.ts               can(usuario, capacidad, apartado), apartadosAprobados
  firma/resoluciones.ts          registrarResolucion(trx, datos, firmador)
  modulos/registro/…             registro público, apartados adicionales, solicitudes de registro, vencimientos
  modulos/importaciones/…
  modulos/cuotas/…               cuotas y asignaciones
  modulos/catalogo/…             sustancias y años fiscales
  modulos/empresas/…             editar, baja y reactivar; bajas de catálogo
  modulos/consultas/…            historial, bitácora, exportar
  modulos/herramientas/…         verificar cadenas, restablecer contraseña y TOTP
  redis.ts                       crearRedis(url)
  db/migraciones/0005_preparacion_api.sql
scripts/usuario-crear.ts         npm run usuario:crear
test/http-*.test.ts, test/auth-*.test.ts, test/mod-*.test.ts, test/seguridad-*.test.ts
```

Cada carpeta de `modulos/` tiene `esquemas.ts` (Zod de entrada y salida), `servicio.ts` (reglas, recibe `trx`) y `rutas.ts` (declaraciones `ruta()`).

## Tabla de rutas

Todas bajo `/api/v1`. "Cap." es la capacidad de `can()`, con el apartado que se le pasa. "TOTP" indica que la ruta pide la confirmación de §8.

| Método y ruta | Cap. | Notas |
|---|---|---|
| `GET /salud` | pública | `{ ok: true }` sin tocar la base |
| `GET /openapi.json` | pública | documento generado |
| `POST /auth/entrar` | pública | límite de intentos |
| `POST /auth/totp` | sesión `falta_totp` | |
| `POST /auth/totp/inscribir`, `POST /auth/totp/activar` | sesión `inscribir_totp` o completa | |
| `POST /auth/contrasena` | sesión `cambiar_contrasena` o completa | |
| `POST /auth/confirmar` | sesión completa | abre la ventana de 5 min |
| `POST /auth/salir`, `GET /auth/yo` | cualquier sesión | |
| `POST /registro` | pública | 5 por IP por hora |
| `POST /registro/apartados` | empresa en sesión | apartado adicional |
| `POST /registro/solicitudes/:id/cancelar` | empresa dueña | |
| `GET /registro/solicitudes` | `viewRequests` (apartado del filtro) | empresa: las suyas |
| `POST /registro/solicitudes/:id/resolver` | `decide` (apartado de la solicitud) | TOTP |
| `GET /importaciones` | `viewModule` (apartado) o `viewRequests` | filtros apartado, anio, estado, empresa |
| `POST /importaciones` | `requestImport` (apartado) | |
| `POST /importaciones/:id/cancelar` | empresa dueña | |
| `POST /importaciones/:id/resolver` | `decide` (apartado) | TOTP |
| `POST /importaciones/:id/anular` | `annul` (apartado) | TOTP |
| `GET /cuotas`, `POST /cuotas`, `PATCH /cuotas/:id` | `viewModule`/`editQuotas` ('1') | saldo incluido |
| `GET /asignaciones`, `POST /asignaciones` | `viewModule`/`editQuotas` (apartado) | |
| `GET /sustancias`, `POST /sustancias`, `PATCH /sustancias/:id` | sesión/`editCatalog` (apartado) | |
| `GET /anios`, `POST /anios` | sesión/`editYears` | |
| `GET /empresas`, `PATCH /empresas/:id` | sesión/`editCompanies` | empresa: solo la suya |
| `POST /bajas`, `POST /reactivaciones` | según tipo (ver Task 13) | empresa: TOTP |
| `GET /historial/empresas/:id` | `viewModule` o empresa dueña | |
| `GET /bitacora` | `viewAudit` (apartado o ninguno) | |
| `GET /exportar/:tipo` | `export` (apartado) | Excel |
| `POST /herramientas/cadenas/verificar` | `techTools` | |
| `POST /herramientas/usuarios/:id/restablecer-contrasena` | `techTools` o jefe (matriz §7) | |
| `POST /herramientas/usuarios/:id/restablecer-totp` | `techTools` o jefe (matriz §7) | |

---

### Task 1: Migración 0005, preparación de la base para la API

**Files:**
- Create: `backend/src/db/migraciones/0005_preparacion_api.sql`
- Modify: `backend/src/db/tipos.ts` (solo si cambian columnas)
- Test: `backend/test/bd-preparacion-api.test.ts`

**Interfaces:**
- Consumes: los ayudantes de prueba de la Etapa 1 (`dbComo('app'|'sistema'|'lectura')`, `conContexto`).
- Produces, todas `security definer`, `search_path = utoh, pg_temp`, solo `utoh_app` puede ejecutarlas:
  - `utoh.registro_preparar(p_rtn text, p_correo text) returns uuid`. Devuelve el id de la empresa `sin_registro` que se reutiliza (mismo RTN por dígitos o mismo correo), o un uuid nuevo. Lanza P0001 `'Tu empresa está dada de baja. Comunícate con la UTOH.'` si hay una empresa en `baja` con ese RTN o correo.
  - `utoh.registrar_empresa(p_empresa_id uuid, p_nombre text, p_rtn text, p_correo text, p_representante_cifrado text, p_telefono_cifrado text, p_direccion_cifrado text, p_usuario text, p_hash text, p_apartados text[], p_id_peticion text, p_ip_hmac text) returns table(folio text, apartado text)`. Hace en una transacción lo de `submitRegistration` (`js/services/requests.js:68-145`): crea o reutiliza la empresa en `pendiente`, crea o reutiliza su usuario `empresa` inactivo, crea una solicitud por apartado que no esté ocupado (folios de `siguiente_numero`) y escribe bitácora `registro` con `usuario_id` nulo.
  - `utoh.vencer_solicitudes() returns integer`. Pasa a `vencida` las pendientes con `vence_en <= now()`, escribe una bitácora `vencimiento` por cada una, aplica `refreshCompanyRegistrationStatus` (`requests.js:46-59`) y devuelve cuántas venció.
  - `utoh.totp_restablecer(p_usuario uuid) returns void`. Borra el TOTP con la misma matriz de autorización que `totp_guardar` (jefe objetivo: solo sistema).

- [ ] **Step 1: Escribir las pruebas**
  - `la etiqueta de bitácora la fija la base`: un insert con `usuario_etiqueta = 'Jefe'` desde contexto `empresa` queda con el `usuario` real. Con `usuario_id` nulo queda `'Sistema'`.
  - `creada_en, vence_en y resuelta_en los fija la base`: un insert de `solicitudes_registro` con `creada_en` de 2020 y `vence_en` de 2099 queda con `creada_en ≈ now()` y `vence_en = creada_en + 5 días`. Pasar a `cancelada`, `aprobada` o `rechazada` con `resuelta_en` de 2020 deja `resuelta_en ≈ now()`. Lo mismo para `importaciones.creada_en`, `resuelta_en` y `anulada_en`.
  - `registro_preparar` y `registrar_empresa`:
    - empresa nueva: 1 empresa `pendiente`, 1 usuario `empresa` con `activo = false` y 2 solicitudes con folio `SOL-REG-AAAA-NNNNNN`;
    - reutiliza una `sin_registro` con el mismo RTN escrito con espacios;
    - con una empresa en `baja` lanza el mensaje exacto;
    - un nombre repetido viola el índice único.
  - `vencer_solicitudes` vence solo las de plazo cumplido. Una segunda llamada concurrente no duplica la bitácora (dos conexiones a la vez, 1 fila de bitácora por solicitud). La empresa sin aprobadas ni pendientes queda `sin_registro` con su usuario inactivo.
  - `totp_restablecer` como `utoh_app` con contexto `ing` sobre un jefe da 42501; sobre un admin, OK.
  - `ninguna función nueva se puede ejecutar por PUBLIC` (misma consulta que la prueba de la Etapa 1).

- [ ] **Step 2: Correr y ver que fallan.** `npx vitest run test/bd-preparacion-api.test.ts`

- [ ] **Step 3: Escribir `0005_preparacion_api.sql`**
  - Disparador `BEFORE INSERT` en `bitacora` con nombre que ordene **antes** de `zz_bitacora_encadenar`. Es `security definer` y fija `usuario_etiqueta` desde `usuarios.usuario`, o `'Sistema'` si `usuario_id` es nulo.
  - Disparadores que fuerzan `now()`:
    - en `solicitudes_registro`: `creada_en` y `vence_en` al insertar, `resuelta_en` en cualquier transición desde `pendiente`;
    - en `importaciones`: `creada_en`, `resuelta_en` y `anulada_en`.
  - `vencer_solicitudes` **sin candado consultivo**. Dos llamadas simultáneas no duplican porque el `UPDATE … WHERE estado = 'pendiente' … RETURNING` reevalúa la fila tras esperar su candado (lección de I-3).
  - Las cuatro funciones de Interfaces, con `revoke all … from public` y `grant execute … to utoh_app`.

- [ ] **Step 4: Correr la prueba y la suite completa.** `npm test`. Expected: todo en verde, incluida la Etapa 1.

- [ ] **Step 5: Punto de corte.** Mensaje: `Prepara la base para la API: etiqueta y fechas fijadas por la base y funciones de registro y vencimiento`

---

### Task 2: Servidor HTTP base

**Files:**
- Create: `backend/src/http/servidor.ts`, `http/ruta.ts`, `http/errores.ts`, `http/openapi.ts`, `http/origen.ts`, `src/redis.ts`, `src/servidor.ts`
- Modify: `backend/src/db/conexion.ts` (tiempos límite del pool), `backend/package.json` (dependencias y `"iniciar": "tsx src/servidor.ts"`)
- Test: `backend/test/http-base.test.ts`

**Interfaces:**
- Produces:
  - `crearServidor(deps: DepsServidor): Promise<FastifyInstance>`, con `DepsServidor = { config: ConfigApi; db: Kysely<BD>; redis: Redis; cifrador: Cifrador; firmador: Firmador; reloj?: () => Date }`.
  - `ruta(app, def)`, donde `def = { metodo, url, capacidad: Capacidad | 'publica' | 'sesion' | EstadoSesion[], apartado?: (req) => Apartado | null, cuerpo?: ZodType, consulta?: ZodType, params?: ZodType, respuesta: ZodType, manejar: (req, trx | null) => Promise<unknown> }`.
    - Con sesión, `manejar` recibe un `trx` de `conContexto` con el contexto del usuario. En las rutas públicas recibe `null`.
    - La salida pasa por `respuesta.parse()`, y Zod quita lo que no está en el esquema.
  - `class ErrorNegocio extends Error { constructor(mensaje: string, estado = 400) }`.
  - `mapearErrorPg(error)`: convierte las violaciones de restricción conocidas en `ErrorNegocio` con el mensaje del frontend (tabla de nombres de restricción → mensaje) y deja lo demás como error interno.
  - `crearRedis(url: string): Redis` (`ioredis`).

- [ ] **Step 1: Instalar** `npm install --save-exact fastify @fastify/helmet @fastify/cors @fastify/cookie ioredis`. Sin búsquedas web (regla de Julián): se usa lo que resuelva npm. Si `@fastify/*` no es compatible con la versión de `fastify` instalada, se fija la mayor compatible.

- [ ] **Step 2: Escribir las pruebas** (`servidor.inject()` con dependencias reales):
  - `GET /api/v1/salud` da 200 `{ ok: true }` con encabezados `content-security-policy` (incluye `default-src 'none'` y `frame-ancestors 'none'`), `strict-transport-security`, `x-content-type-options: nosniff` y `x-request-id`.
  - Una ruta de prueba `POST` con esquema `{ a: string }` da:
    - 400 `{ error: 'Datos inválidos.' }` con un campo de más (esquemas de entrada `z.strictObject`);
    - 415 con `Content-Type: text/plain`;
    - 413 con 101 KB.
  - Una ruta que lanza un `Error` cualquiera da 500 `{ error: 'Ocurrió un error. Intenta de nuevo.', idPeticion }` sin `stack`. El registro sí tiene la traza.
  - Una ruta que lanza `ErrorNegocio('X', 409)` da 409 `{ error: 'X' }`.
  - Una ruta cuya respuesta trae un campo de más, como `hash_contrasena`, no lo devuelve.
  - Un `POST` sin `Origin`, o con un `Origin` que no está en la lista, da 403. Uno con un `Origin` permitido pasa. Un `GET` no se revisa.
  - CORS: un `OPTIONS` desde un origen permitido devuelve `access-control-allow-origin` igual a ese origen y `access-control-allow-credentials: true`. Uno desde otro origen no lo devuelve.
  - `GET /api/v1/openapi.json` es un OpenAPI 3.1 válido que lista las rutas registradas.
  - `src/servidor.ts` con `DATABASE_URL_APP` ausente termina con código ≠ 0 y su mensaje nombra la variable sin imprimir valores (se lanza como proceso hijo).
  - El pool aplica `statement_timeout`, `idle_in_transaction_session_timeout` y `lock_timeout`: `show statement_timeout` en una conexión de `crearDb` da `10s`.

- [ ] **Step 3: Correr y ver que fallan.**

- [ ] **Step 4: Implementar.**
  - Fastify con `bodyLimit: 102400`, `genReqId` con `randomUUID`, `requestIdHeader: false` (no se confía en el id del cliente) y `logger` con la redacción de Global Constraints.
  - Analizador de contenido solo para `application/json`.
  - `helmet` con CSP `default-src 'none'; frame-ancestors 'none'` (la API no sirve HTML) y HSTS de 1 año con `includeSubDomains`.
  - `@fastify/cors` con `origin` = la lista de la configuración, `credentials: true` y métodos `GET, POST, PATCH`.
  - `crearDb` acepta los tiempos: `statement_timeout` 10 s, `idle_in_transaction_session_timeout` 15 s, `lock_timeout` 5 s. Son pendientes de la Etapa 1, triage T3.
  - El OpenAPI se arma con `z.toJSONSchema()` de cada esquema registrado en `ruta()`.

- [ ] **Step 5: Correr.** Expected: PASS, y `npm test` completo en verde.

- [ ] **Step 6: Punto de corte.** Mensaje: `Agrega el servidor HTTP con cabeceras, CORS, CSRF por origen y errores genéricos`

---

### Task 3: Contraseñas y límite de intentos

**Files:**
- Create: `backend/src/auth/contrasenas.ts`, `auth/contrasenas-comunes.txt`, `auth/intentos.ts`
- Test: `backend/test/auth-contrasenas.test.ts`, `backend/test/auth-intentos.test.ts`

**Interfaces:**
- Produces:
  - `hashContrasena(texto: string): Promise<string>` (Argon2id con m = 19456, t = 2, p = 1).
  - `verificarContrasena(hash: string, texto: string): Promise<boolean>`.
  - `validarContrasenaNueva(texto: string, usuario?: string): string | null`, que devuelve el mensaje de error o `null`.
  - `HASH_FICTICIO: string`, un hash calculado al arrancar para comparar cuando el usuario no existe y emparejar el tiempo de respuesta.
  - `crearLimitador(redis, reloj?)`, que devuelve `{ bloqueadoPor(clave): Promise<number>; registrarFallo(clave): Promise<void>; limpiar(clave): Promise<void> }`. Las claves son `cuenta:<usuario en minúsculas>` e `ip:<hmac>`, bajo el prefijo `utoh:intentos:`.

- [ ] **Step 1: Pruebas**
  - `validarContrasenaNueva`:
    - 11 caracteres da `'La contraseña debe tener entre 12 y 128 caracteres.'`, y lo mismo 129;
    - `'contraseña123'` (está en la lista) da `'Esa contraseña es demasiado común. Elige otra.'`;
    - una contraseña igual al usuario, sin distinguir mayúsculas, da `'La contraseña no puede ser igual al usuario.'`;
    - `'caballo correcto batería grapa'` da `null`.
  - El hash empieza con `$argon2id$v=19$m=19456,t=2,p=1$` y se verifica.
  - Limitador, con reloj inyectado y Redis real:
    - 5 fallos dentro de 15 min bloquean 60 s;
    - el siguiente bloqueo, tras otros 5 fallos, dura 120 s y luego sigue duplicándose hasta un tope de 3600 s;
    - `limpiar` reinicia el conteo y el nivel;
    - las claves expiran (`ttl > 0`).

- [ ] **Step 2: Correr y ver que fallan.**

- [ ] **Step 3: Implementar.**
  - La lista local tiene al menos 500 entradas en minúsculas, entre ellas variantes en español (`contraseña`, `honduras`, `utoh`, `admin`, `123456…`), y se compara en minúsculas.
  - Parámetros del limitador: 5 fallos en una ventana de 15 min; bloqueo de 60 s que se duplica en cada bloqueo consecutivo hasta 3600 s; el nivel se olvida 24 h después del último fallo. (Ruling: valores elegidos por el plan; Julián puede pedir los de COFEPRIS.)

- [ ] **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el hash de contraseñas y el límite de intentos`

---

### Task 4: TOTP

**Files:**
- Create: `backend/src/auth/totp.ts`
- Test: `backend/test/auth-totp.test.ts`

**Interfaces:**
- Produces:
  - `generarSecreto(): string` (20 bytes aleatorios en Base32 sin relleno).
  - `codigoEn(secreto: string, pasoUnix: number): string`.
  - `pasoActual(reloj: Date): number`, que es `floor(ms / 30000)`.
  - `uriOtpauth(secreto, usuario): string` (`otpauth://totp/UTOH:<usuario>?secret=…&issuer=UTOH&algorithm=SHA1&digits=6&period=30`).
  - `verificarYMarcar(trx, cifrador, usuarioId, codigo, reloj): Promise<boolean>`. Lee el secreto con `utoh.totp_obtener`, lo descifra con el contexto `mfa_totp.secreto.<usuarioId>`, busca un paso coincidente en {actual−1, actual, actual+1} con comparación de tiempo constante y lo quema con `utoh.totp_marcar_paso`. Si la base lanza 22023 (paso futuro), devuelve `false` y nunca deja escapar la excepción.
  - `guardarSecreto(trx, cifrador, usuarioId, secreto)`, que cifra y llama a `utoh.totp_guardar`.

- [ ] **Step 1: Pruebas**
  - Vectores del RFC 6238, apéndice B, para SHA-1 (secreto ASCII `12345678901234567890`): en T = 59 da `287082` y en T = 1111111109 da `081804`, ambos a 6 dígitos.
  - `verificarYMarcar`:
    - con el código del paso actual da `true`;
    - el mismo código otra vez da `false` (no se reusa);
    - el código del paso anterior, si no se ha usado, da `true`;
    - un código de hace 3 pasos da `false`.
  - Con un reloj de la API adelantado 2 pasos respecto a la base da `false` sin lanzar (Review Focus 1).
  - El secreto guardado empieza con `v1.`, y descifrarlo con el contexto de otro usuario falla.

- [ ] **Step 2: Correr y ver que fallan.** **Step 3: Implementar** con `node:crypto` (`createHmac('sha1')`), sin dependencias nuevas. **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el segundo factor TOTP`

---

### Task 5: Sesiones y contexto por petición

**Files:**
- Create: `backend/src/auth/sesiones.ts`
- Modify: `backend/src/http/ruta.ts` (carga la sesión y arma el contexto)
- Test: `backend/test/auth-sesiones.test.ts`

**Interfaces:**
- Produces:
  - `type EstadoSesion = 'falta_totp' | 'inscribir_totp' | 'cambiar_contrasena' | 'completa'`.
  - `interface Sesion { usuarioId: string; rol: RolUsuario; empresaId: string | null; estado: EstadoSesion; creadaEn: number; ultimaEn: number; confirmadoMfaHasta: number | null; confirmadoMfaEn: number | null }`.
  - `crearSesion(redis, datos): Promise<string>`, que devuelve el token en claro, solo para la cookie.
  - `leerSesion(redis, token, reloj): Promise<Sesion | null>`. Devuelve `null` si pasaron 30 min sin uso o 8 h desde la creación, y renueva `ultimaEn`.
  - `avanzarSesion(redis, tokenViejo, cambios): Promise<string>`, que rota el token: borra el viejo y crea uno nuevo.
  - `cerrarSesion(redis, token)`.
  - `cerrarSesionesDeUsuario(redis, usuarioId)`.
  - Claves de Redis:
    - `utoh:sesion:<sha256 hex>` es un hash con TTL igual al mínimo entre la inactividad restante y el máximo absoluto restante;
    - `utoh:sesiones_usuario:<usuarioId>` es un set con los SHA-256.
  - Contexto que arma `ruta()`: `{ usuarioId, rol, empresaId, apartado }`. `apartado` vale `'1'`, `'2'` o `'3'` para admin1, admin2 o admin3, y `null` para los demás. Las rutas con capacidad solo aceptan sesiones `completa`.

- [ ] **Step 1: Pruebas** (Redis real, reloj inyectado)
  - En Redis no aparece el token en claro: ninguna clave lo contiene.
  - Con 29 min sin uso la sesión vive. Con 31 min, `null`. Con uso cada 20 min, a las 8 h 1 min da `null`.
  - `avanzarSesion` invalida el token viejo.
  - `cerrarSesionesDeUsuario` invalida todas las sesiones de ese usuario y ninguna de otro (Review Focus 3, parte de servicio).
  - Una ruta de prueba con capacidad, llamada con una sesión `cambiar_contrasena`, da 403 `{ error: 'Debes completar el inicio de sesión.' }`. Sin cookie da 401 `{ error: 'Inicia sesión para continuar.' }`.
  - La cookie se emite como `__Host-utoh_sesion=…; Path=/; HttpOnly; Secure; SameSite=Strict`, sin `Domain`.

- [ ] **Step 2: Correr y ver que fallan.** **Step 3: Implementar.** **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las sesiones en Redis y el contexto por petición`

---

### Task 6: Rutas de autenticación

**Files:**
- Create: `backend/src/auth/rutas.ts`, `backend/src/auth/esquemas.ts`
- Test: `backend/test/auth-rutas.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4 y 5, y `utoh.usuario_para_login`.
- Produces las rutas `/auth/*` de la tabla de rutas.
  - Respuesta de `entrar`, `totp`, `contrasena` y `activar`: `{ estado: EstadoSesion, usuario: { id, usuario, rol, empresaId } }`.
  - `inscribir` devuelve `{ secreto, uri }` **una sola vez**. El secreto queda pendiente en la sesión hasta `activar` con un código correcto.

- [ ] **Step 1: Pruebas** (contra las semillas de demostración sembradas en `utoh_pruebas`):
  - Usuario inexistente y contraseña equivocada dan el mismo 401, `{ error: 'Usuario o contraseña incorrectos.' }`. Un usuario inactivo da el mismo mensaje.
  - Tras 5 fallos, el 6.º intento, incluso con la contraseña correcta, da 429 `{ error: 'Demasiados intentos. Intenta de nuevo más tarde.' }`. Pasa lo mismo cuando la IP acumula fallos repartidos entre usuarios.
  - Orden de estados:
    - un ing con `debe_cambiar_contrasena` y sin TOTP pasa por `cambiar_contrasena`, luego `inscribir_totp`, luego `completa`;
    - un admin con TOTP pasa por `falta_totp` y luego `completa`;
    - una empresa sin TOTP queda directamente en `completa`.
  - Cada avance rota la cookie.
  - `POST /auth/contrasena` con una contraseña común da 400 con el mensaje de la Task 3. Con la contraseña actual equivocada da 400 `{ error: 'La contraseña actual no es correcta.' }`. Cuando la cambia, cierra las **demás** sesiones del usuario.
  - Reinscribir el TOTP con una sesión completa exige `codigoTotp` vigente; sin él da 400 `{ error: 'Confirma con tu código actual para cambiar el segundo factor.' }`. Es pendiente de la Etapa 1, de la ola final.
  - `POST /auth/confirmar` con un código correcto fija `confirmadoMfaHasta = ahora + 5 min`. Con un código incorrecto da 400 `{ error: 'Código incorrecto.' }`.
  - `POST /auth/salir` invalida la cookie.
  - Bitácora `sesion` con el contexto del propio usuario en entrar (sesión completa), salir, cambiar contraseña y activar TOTP. Los intentos fallidos van solo al registro de `pino`, no a la bitácora.
  - La respuesta de `entrar` no contiene `hash` en ningún nivel.

- [ ] **Step 2–4: fallar, implementar, pasar.**
  - Si el usuario no existe, se compara contra `HASH_FICTICIO`.
  - La IP para el limitador es `HMAC-SHA256(HMAC_IP_SECRETO, ip)` en hex. `trustProxy` queda en `false` en esta etapa; el despliegue lo ajusta.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el inicio de sesión con segundo factor y cambio de contraseña`

---

### Task 7: Políticas de permisos

**Files:**
- Create: `backend/src/politicas/can.ts`
- Test: `backend/test/politicas.test.ts`

**Interfaces:**
- Produces:
  - `type Capacidad = 'decide' | 'viewRequests' | 'viewModule' | 'editCatalog' | 'editQuotas' | 'editCompanies' | 'editYears' | 'viewAudit' | 'export' | 'techTools' | 'requestImport' | 'annul'`.
  - `can(usuario: { rol: RolUsuario; apartadosAprobados?: Apartado[] }, capacidad: Capacidad, apartado?: Apartado | null): boolean`. Es la traducción literal de `window.can` (`js/core/permissions.js:35-53`).
  - `apartadosAprobados(trx, empresaId): Promise<Apartado[]>`, desde `solicitudes_registro` con estado `aprobada`. `ruta()` lo carga solo para sesiones `empresa`.

- [ ] **Step 1: Prueba de tabla.** Recorre los 6 roles × 12 capacidades × {sin apartado, '1', '2', '3'} y compara contra una tabla esperada en la prueba, copiada del comportamiento de `permissions.js`. Casos clave:
  - el jefe no tiene `techTools` ni `requestImport`;
  - admin2 con `viewRequests` sin apartado da `true`, y con `'1'` da `false`;
  - el ing solo tiene `viewModule`, `viewAudit`, `export` y `techTools`;
  - una empresa con apartados aprobados `['2']` tiene `requestImport` en `'2'`, no en `'1'`, y no lo tiene sin apartado.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega la tabla de permisos por rol`

---

### Task 8: Resoluciones firmadas y confirmación con TOTP

**Files:**
- Create: `backend/src/firma/resoluciones.ts`
- Modify: `backend/src/http/ruta.ts` (opción `confirmacionTotp: true`)
- Test: `backend/test/firma-resoluciones.test.ts`

**Interfaces:**
- Consumes: `Firmador`, `codigoCorto` y `canonico` de la Etapa 1, `utoh.ultimo_hash('resoluciones')`, y la sesión de la Task 5.
- Produces:
  - `registrarResolucion(trx, firmador, datos: { tipoObjeto: 'registro' | 'importacion' | 'empresa'; objetoId: string; folio: string | null; decision: 'aprobada' | 'rechazada' | 'anulada' | 'baja' | 'reactivacion'; motivo: string; usuarioId: string; usuarioNombre: string; empresaId: string | null; apartado: Apartado | null; confirmadoMfaEn: Date }): Promise<{ codigoCorto: string; idLlave: string }>`.
    1. Toma `hash_anterior` con `ultimo_hash`.
    2. Firma `canonico({ folio, objeto: objetoId, decision, motivo, usuario: usuarioNombre, fecha, hash_anterior })` (spec §8), con `fecha` en ISO.
    3. Inserta la fila con `hash_anterior` explícito, para que la base confirme que coincide con la cabeza.
  - En una ruta con `confirmacionTotp: true`:
    - si el cuerpo trae `codigoTotp` y es válido, se fija `confirmadoMfaHasta` y `confirmadoMfaEn`;
    - si no lo trae y la ventana sigue vigente, se continúa;
    - en otro caso, 403 `{ error: 'Confirma la firma con tu código del segundo factor.' }`.
  - `id_llave` es el SHA-256, en hex y truncado a 16 caracteres, de la llave pública en DER.

- [ ] **Step 1: Pruebas**
  - La firma guardada se verifica con `verificarFirma` sobre el contenido canónico reconstruido de la fila.
  - El `codigo_corto` tiene la forma `FD-XXXX-XXXX-XXXX-XXXX`.
  - Una cookie del jefe sin confirmación da 403 con el mensaje exacto. Con `codigoTotp` correcto, 200. Dentro de los 5 min sin código, 200. A los 5 min 1 s, 403. La resolución guarda `confirmado_mfa_en`.
  - Doble envío simultáneo (Review Focus 5): dos `inject` en paralelo a la misma ruta de resolución dejan una sola fila en `resoluciones`, y la otra respuesta es 409 `{ error: 'La solicitud ya no está pendiente.' }`. La ruta bloquea el objeto con `select … for update` antes de revisar su estado.
  - `verificar_cadena('resoluciones')` queda vacío.

- [ ] **Step 2–4: fallar, implementar, pasar.** La prueba usa una ruta de resolución mínima de prueba. Las rutas reales llegan en las Tasks 9, 10 y 13.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las resoluciones firmadas con confirmación del segundo factor`

---

### Task 9: Registro de empresas y solicitudes de registro

**Files:**
- Create: `backend/src/modulos/registro/{esquemas,servicio,rutas,vencimientos}.ts`
- Modify: `backend/src/servidor.ts` (programa `vencer_solicitudes` cada 60 s con `setInterval` y `unref`)
- Test: `backend/test/mod-registro.test.ts`

**Interfaces:**
- Consumes: las funciones de la Task 1, `hashContrasena` y `validarContrasenaNueva`, `registrarResolucion`, y `cifrador` con los contextos `empresas.representante.<id>`, `empresas.telefono.<id>` y `empresas.direccion.<id>` (los mismos que usan las semillas).
- Produces las rutas `/registro/*` de la tabla.
  - Salida de solicitud: `{ id, folio, empresaId, empresaNombre, apartado, estado, creadaEn, venceEn, resueltaEn, motivo }`.
  - `estado` se informa como `vencida` cuando es `pendiente` y `vence_en <= now()`, aunque la tarea no la haya barrido todavía.

- [ ] **Step 1: Pruebas**
  - Mensajes de `submitRegistration` (`requests.js:89-113`) y de `validateCompanyData` (`validators.js:34-50`), una prueba por mensaje, con dos excepciones:
    - la contraseña usa las reglas de la Task 3 en lugar de "al menos 8";
    - los mensajes de correo repetido (`requests.js:103`, `:113` y `validators.js:48`) se vuelven `'No se pudo completar el registro con esos datos.'` (spec §7).
  - Los mensajes de nombre y RTN repetidos se conservan.
  - El 6.º registro desde la misma IP dentro de una hora da 429 `{ error: 'Demasiados registros desde esta conexión. Intenta más tarde.' }`.
  - En la base, teléfono, dirección y representante quedan cifrados (`v1.`) y el usuario de la empresa queda inactivo.
  - Apartado adicional: los mensajes de `requestAdditionalModule` (`requests.js:150-159`).
  - Cancelar: los mensajes de `cancelRegistrationRequest` (`requests.js:238-241`). Cancelar la de otra empresa da `'No se encontró la solicitud.'`, porque la RLS la oculta.
  - Resolver: los mensajes de `resolveRegistrationRequest` (`requests.js:171-179`).
    - Si la aprueba el jefe, la empresa queda `activa`, su usuario activo, y se escribe la resolución firmada y la bitácora `resolucion`.
    - admin1 recibe 403, porque no tiene `decide`.
  - Plazo cumplido sin barrer (Review Focus 4): `GET` la lista como `vencida`, y resolver responde 409 `'La solicitud ya venció.'`.
  - Vencimientos: con una solicitud de `vence_en` pasado, una llamada a `vencerAhora(db)` la deja `vencida` y escribe la bitácora `vencimiento`.

- [ ] **Step 2–4: fallar, implementar, pasar.**
  - El usuario de la empresa se deriva como `companyUsername` (`js/core/migrate.js:39-55`): minúsculas, sin acentos, sin puntos, el resto de caracteres no alfanuméricos como `.`, y sufijo `.2`, `.3` si ya existe.
  - El servicio llama a `registro_preparar`, cifra con el id que devuelve y llama a `registrar_empresa`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el registro de empresas, las solicitudes de registro y sus vencimientos`

---

### Task 10: Importaciones

**Files:**
- Create: `backend/src/modulos/importaciones/{esquemas,servicio,rutas}.ts`
- Test: `backend/test/mod-importaciones.test.ts`, `backend/test/mod-importaciones-concurrencia.test.ts`

**Interfaces:**
- Consumes: `registrarResolucion`, `utoh.saldo_cuota`, `utoh.siguiente_numero` y `can`.
- Produces las rutas `/importaciones*` de la tabla.
  - Salida: los campos de `TablaImportaciones` en camelCase, más `empresaNombre`, `sustanciaNombre` y `vigencia`.
  - Al aprobar:
    - `folioUtoh = UTOH-<AF>-M<apartado>-<6 dígitos de crypto.randomInt(100000, 1000000)>`; si choca con el índice único, se reintenta hasta 5 veces;
    - `codigoAutorizacion = XXXX-XXXX-XXXX-UTOH-XXXX`, hex en mayúsculas de `crypto.randomBytes`;
    - `vigencia` como `authorizationValidity` (`requests.js:270-281`);
    - `pcg_aplicado` y `tco2 = round(cantidad × pcg, 2)` en el apartado 1.

- [ ] **Step 1: Pruebas**
  - Mensajes de `validateImportData` (`validators.js:69-121`), de `validateEquipmentFields` (`requests.js:290-310`), de `submitImportRequest` (`requests.js:321-338`), de `resolveImportRequest` (`requests.js:395-405`), de `cancelImportRequest` (`requests.js:445-448`) y de `annulImport` (`requests.js:459-465`). Una prueba por mensaje.
  - Cuota, con los mensajes de `validateForApproval` y del saldo del frontend:
    - solicitar por encima de lo disponible, descontando lo pendiente, se rechaza;
    - aprobar por encima de lo aprobado, sin contar la propia, se rechaza.
  - Art. 70: un equipo usado con gas del apartado 1 da el mensaje del frontend. Se traduce del error del disparador con `mapearErrorPg`.
  - Una empresa no ve las importaciones de otra: `GET` devuelve solo las suyas, aunque mande `?empresa=<otra>`.
  - El año fiscal de la solicitud se crea en `anios_fiscales` si no existe, como hace `submitImportRequest`.
  - Anular exige TOTP y deja la resolución `anulada`.
  - **Concurrencia (spec §6.2 y §11):**
    - Solicitudes: con una cuota de 10 TM, dos `POST /importaciones` de 6 TM lanzados en paralelo con `Promise.all` terminan uno con 201 y el otro con el mensaje de cuota.
    - Aprobaciones: con las reglas de la base, dos pendientes que juntas rebasen la cuota no pueden existir (spec §6.2). Para probar la defensa, la prueba siembra el estado sobresuscrito con la conexión de superusuario de pruebas y `set local session_replication_role = replica`: una cuota de 10 TM con dos pendientes de 6 TM. Dos aprobaciones del jefe en paralelo terminan una con 200 y la otra con 409.
    - En ambos casos, lo aprobado no pasa de 10.

- [ ] **Step 2–4: fallar, implementar, pasar.** El servicio de aprobación bloquea la importación y luego la cuota (`select … for update`), en ese orden, el mismo de los disparadores de la Etapa 1, y solo entonces revisa el saldo.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las solicitudes de importación con control de cuota y firma`

---

### Task 11: Cuotas y asignaciones

**Files:**
- Create: `backend/src/modulos/cuotas/{esquemas,servicio,rutas}.ts`
- Test: `backend/test/mod-cuotas.test.ts`

**Interfaces:**
- Produces las rutas `/cuotas` y `/asignaciones`.
  - La salida de cuota incluye `saldo: { usadoTm, pendienteTm, disponibleTm, usadoTco2, pendienteTco2, disponibleTco2 }`, tomado de `saldo_cuota`.
  - `PATCH /cuotas/:id` acepta `limiteTm` y `limiteTco2`.

- [ ] **Step 1: Pruebas**
  - Mensajes de `validateQuotaData` (`validators.js:169-175`) y de `validateAssignmentData` (`validators.js:189-194`), uno por prueba.
  - Bajar una cuota por debajo de aprobado más pendiente se rechaza con el mensaje de la base, traducido.
  - Cuota duplicada (misma empresa, sustancia y año): el mensaje que hoy da `saveQuotaToDB` (`js/services/db.js:7-49`).
  - admin2 no ve cuotas: `GET` devuelve una lista vacía (RLS, ruling T8 de la Etapa 1). admin1 sí las ve.
  - admin3 crea una asignación del apartado 3 y no una del 2 (403).
  - Bitácora `cuota` y `asignacion`.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega la administración de cuotas y asignaciones`

---

### Task 12: Catálogo de sustancias y años fiscales

**Files:**
- Create: `backend/src/modulos/catalogo/{esquemas,servicio,rutas}.ts`
- Test: `backend/test/mod-catalogo.test.ts`

**Interfaces:**
- Produces las rutas `/sustancias` y `/anios`. `GET /sustancias` es para cualquier sesión completa, con filtros `apartado` y `activas`.

- [ ] **Step 1: Pruebas**
  - Mensajes de `validateSubstanceData` (`validators.js:211-219`) y de `validateFiscalYear` (`validators.js:224-225`).
  - admin1 edita una sustancia del apartado 1 y no una del 2 (403). Tampoco puede cambiar una sustancia del 1 al 2.
  - La empresa no escribe: 403 por `can()` y, aunque se salte la ruta, la base lo rechaza (prueba directa con `utoh_app`).
  - El jefe crea un año y el admin no puede (403).
  - Bitácora `edicion`.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el catálogo de sustancias y los años fiscales`

---

### Task 13: Empresas, bajas y reactivaciones

**Files:**
- Create: `backend/src/modulos/empresas/{esquemas,servicio,rutas}.ts`
- Test: `backend/test/mod-empresas.test.ts`

**Interfaces:**
- Consumes: `registrarResolucion` y `cerrarSesionesDeUsuario`.
- Produces:
  - `GET /empresas`. `representante`, `telefono` y `direccion` salen **descifrados** solo para la empresa dueña y el jefe (ver Step 1).
  - `PATCH /empresas/:id`.
  - `POST /bajas` y `POST /reactivaciones`, con cuerpo `{ tipo: 'empresa' | 'sustancia' | 'cuota' | 'asignacion', id: string, motivo: string, codigoTotp?: string }`.
    - Capacidad según `bajaCapability` (`db.js:114-120`).
    - El tipo `empresa` exige TOTP y una resolución firmada (`baja` o `reactivacion`, spec §8).
    - Los demás tipos escriben solo en `bajas`.

- [ ] **Step 1: Pruebas**
  - Mensajes de `updateCompany` (`db.js:263-280`) y de `deactivationBlocker` (`db.js:122-141`), uno por prueba. Excepción: el de correo repetido se conserva aquí, porque solo el jefe edita empresas.
  - Decisión del plan sobre datos personales: el representante, el teléfono y la dirección descifrados solo se devuelven a la propia empresa y al jefe. Admins e ing reciben esos campos como `null`. Si Jaziel quiere otra cosa, es cambiar el esquema de salida.
  - Dar de baja una empresa:
    - cierra las sesiones de su usuario (Review Focus 3): la siguiente petición con su cookie da 401;
    - sin TOTP da 403;
    - escribe la resolución `baja`.
  - Baja de una cuota con importaciones aprobadas da el mensaje exacto de `deactivationBlocker`.
  - El motivo vacío da `'El motivo es obligatorio.'`.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega la edición de empresas y las bajas y reactivaciones`

---

### Task 14: Historial, bitácora y exportar a Excel

**Files:**
- Create: `backend/src/modulos/consultas/{esquemas,servicio,rutas,excel}.ts`
- Test: `backend/test/mod-consultas.test.ts`

**Interfaces:**
- Produces:
  - `GET /historial/empresas/:id`, que es lo que muestra `js/views/history.js`.
  - `GET /bitacora`, con filtros de fecha, tipo y apartado, paginado con `limite` (máximo 200) y `antesDe` (n).
  - `GET /exportar/:tipo`, con una variante por cada exportación de `js/services/export-xlsx.js`, mismas columnas y nombre de archivo. Responde `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` con `Content-Disposition: attachment`.
  - `neutralizarCelda(valor: unknown): unknown`: a un texto que empieza con `=`, `+`, `-`, `@`, tabulador o retorno le antepone `'`.

- [ ] **Step 1: Pruebas**
  - `neutralizarCelda('=HYPERLINK(…)')` da `"'=HYPERLINK(…)"`; un número queda igual.
  - Un nombre de empresa `=1+1`, leído con `exceljs`, queda como texto con `'`.
  - admin2 en la bitácora no ve filas del apartado 1 ni de sesión.
  - La empresa no puede exportar (403).
  - `limite = 201` da 400.

- [ ] **Step 2–4: fallar, implementar, pasar.** `npm install --save-exact exceljs`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el historial, la consulta de bitácora y la exportación a Excel`

---

### Task 15: Herramientas del ing y alta de usuarios por consola

**Files:**
- Create: `backend/src/modulos/herramientas/{esquemas,servicio,rutas}.ts`, `backend/scripts/usuario-crear.ts`
- Modify: `backend/src/config/index.ts` (`ConfigSistema` agrega `redisUrl` para cerrar sesiones), `backend/package.json` (`"usuario:crear": "tsx scripts/usuario-crear.ts"`), `backend/.env.example`
- Test: `backend/test/mod-herramientas.test.ts`, `backend/test/usuario-crear.test.ts`

**Interfaces:**
- Produces:
  - `POST /herramientas/cadenas/verificar`, que devuelve `{ tablas: { tabla, problemas: { n, id, problema }[] }[] }`.
  - `POST /herramientas/usuarios/:id/restablecer-contrasena`. Genera una contraseña temporal de 16 caracteres base64url, que se devuelve **una sola vez** como `{ temporal }`. Pone `debe_cambiar_contrasena`, cierra las sesiones del usuario y escribe bitácora `seguridad`.
  - `POST /herramientas/usuarios/:id/restablecer-totp`. Llama a `totp_restablecer`, cierra las sesiones y escribe bitácora `seguridad`.
  - Matriz de §7: el ing restablece empresas y admins; el jefe restablece al ing y a los admins; nadie desde la API restablece al jefe.
  - CLI `npm run usuario:crear -- --rol <rol> --usuario <u> [--correo <c>]` y `npm run usuario:crear -- --recuperar <usuario>`:
    - se conecta con `cargarConfigSistema()` (`utoh_sistema`) y contexto `sistema`;
    - imprime la contraseña temporal una sola vez;
    - pone `requiere_mfa` según el rol y `debe_cambiar_contrasena = true`;
    - `--recuperar` también restablece el TOTP y cierra las sesiones;
    - cada uso escribe bitácora `seguridad`.

- [ ] **Step 1: Pruebas**
  - Matriz completa: ing→empresa OK, ing→admin OK, ing→ing 403, ing→jefe 403, jefe→ing OK, jefe→jefe 403, admin→empresa 403. Los 403 dicen `'No tienes permiso para esta acción.'`.
  - Tras restablecer, la sesión vieja da 401 (Review Focus 3) y entrar con la temporal deja la sesión en `cambiar_contrasena`.
  - Verificar cadenas con la base íntegra da listas vacías. Con una fila de bitácora alterada (como superusuario, con `session_replication_role = replica`) informa esa posición.
  - CLI:
    - crear un jefe deja `requiere_mfa = true`;
    - `--recuperar jefe` cambia el hash y borra el TOTP;
    - con `ENTORNO` ausente sale con código ≠ 0.

- [ ] **Step 2–4: fallar, implementar, pasar.**

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las herramientas del ingeniero y el alta de usuarios por consola`

---

### Task 16: Pruebas transversales de seguridad y cierre de la etapa

**Files:**
- Create: `backend/test/seguridad-matriz.test.ts`, `backend/test/seguridad-respuestas.test.ts`
- Modify: `backend/README.md`, `docs/superpowers/specs/2026-12-02-backend-bd-design.md` (§6.3: quitar la mención de `pg_advisory_xact_lock`)

**Interfaces:**
- Consumes: la lista de rutas registradas, que expone `crearServidor` por `app.printRoutes()` o por el registro interno de `ruta()`.

- [ ] **Step 1: Matriz rol × ruta.** Para cada ruta registrada y cada rol (jefe, admin1, admin2, admin3, ing, empresa y sin sesión) se arma una petición mínima válida y se espera 2xx/4xx de negocio si `can()` lo permite, o 401/403 si no. La tabla esperada sale de la columna "Cap." de este plan. La prueba falla si se registra una ruta que no está en la tabla.

- [ ] **Step 2: Respuestas limpias.** Recorre las respuestas de todas las rutas `GET` de la matriz y de las respuestas de `entrar` e `inscribir`. Ninguna clave, a cualquier profundidad, se llama `hash_contrasena`, `hash`, `secreto_cifrado` ni termina en `_cifrado`. Ningún valor empieza con `$argon2` ni con `v1.`. El secreto de `inscribir` es la única excepción declarada.

- [ ] **Step 3: README.** Secciones nuevas:
  - cómo arrancar la API (`npm run iniciar`);
  - la tabla de rutas;
  - la frontera de confianza: la API puede actuar como jefe o empresa, nunca como `sistema`;
  - qué protege cada pieza nueva;
  - cómo crear el primer jefe con `usuario:crear`.

- [ ] **Step 4: Verificación completa**

Run: `docker compose down -v && docker compose up -d --wait && npm ci && npm run migrar && npm run semillas:catalogo && DEMO_CONTRASENA='Demo2026!UTOH' npm run semillas:demo && npm test && npm run seguridad`
Expected: todo pasa desde cero. `git status` no muestra `.env`, `secretos/` ni `node_modules/`.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las pruebas transversales de seguridad de la API y su documentación`

---

## Queda para etapas siguientes (no es hueco de este plan)

- **Integración (Etapa 3):** conectar el frontend, importar el respaldo JSON v2 y hacer verificable el QR con la llave pública publicada. Con `SameSite=Strict`, el frontend y la API deben quedar en el **mismo sitio** (mismo dominio registrable). Un frontend en `github.io` con la API en otro dominio no recibiría la cookie. Depende de la pregunta del dominio propio a Jaziel.
- **Despliegue:** `trustProxy` detrás del balanceador, CAPTCHA con AWS WAF, firmador KMS, anclaje WORM en S3 y Secrets Manager.
- Lista de contraseñas comunes más grande, passkeys y recuperación por correo.
