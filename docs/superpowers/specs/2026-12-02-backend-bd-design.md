# Backend y base de datos de UTOH — Diseño

Fecha: 2026-12-02 · Estado: borrador para aprobación

## 1. Intención

El sistema UTOH hoy es solo frontend: todo vive en el navegador (`localStorage`), las contraseñas y la firma del Jefe se pueden falsificar y cualquiera puede alterar los datos. Ya se aprobó construir el backend. El objetivo es que **las reglas y los datos vivan en un servidor que no se pueda engañar desde el navegador**, con la mayor seguridad razonable para un sistema de gobierno (Unidad Técnica de Ozono, SERNA, Protocolo de Montreal).

Esta etapa cubre **la base de datos y el backend**. Conectar el frontend a la API es una etapa posterior.

## 2. Metas, no-metas y anti-metas

**Metas**
- Base de datos PostgreSQL con todas las entidades que hoy maneja el frontend y sus reglas como restricciones de la propia base.
- API que reproduzca cada operación del frontend (`requests.js`, `db.js`, `permissions.js`, `validators.js`) con las mismas reglas, ahora del lado del servidor.
- Seguridad en capas: aunque la API tuviera un error, la base debe negarse a romper las reglas críticas (cuota, bitácora, aislamiento entre empresas).
- Cumplir **OWASP ASVS 5.0.0 Nivel 2** como lista de verificación.
- Todo corre en local con Docker y se puede llevar a AWS sin reescribir (RDS, ElastiCache, KMS, Secrets Manager).

**No-metas (por ahora)**
- Conectar el frontend a la API (etapa siguiente).
- Elegir el plan de AWS (A, B o C) y desplegar.
- Envío de correos (recuperar contraseña, avisos), Caso extraordinario (Art. 31), validación del RTN ante el SAR.
- Firma electrónica avanzada en el sentido de la Ley sobre Firmas Electrónicas (Decreto 149-2013): exige un prestador acreditado. La firma del sistema es una firma interna con valor probatorio dentro de la UTOH, no ese tipo de firma.

**Anti-metas** (fracaso aunque funcione)
- Un secreto (contraseña, llave, `.env`) en el repo. El repo es **público** por ahora.
- Una guarda que dependa de una variable de entorno que nadie define (lección de COFEPRIS con `NODE_ENV`): la configuración se valida al arrancar y el servidor **se niega a arrancar** si falta algo.
- Que la bitácora o la cadena de firmas se puedan editar sin que se note.
- Que una empresa vea datos de otra.
- Herramientas que nadie del equipo sepa mantener: cada pieza debe justificar qué protege.

## 3. Restricciones

- Hospedaje final en **AWS**; plan aún no decidido. Nada del diseño puede depender del plan.
- **Sin certbot** (en AWS los certificados los da Certificate Manager) y **sin GitHub Actions**.
- Código en una carpeta `backend/` del repo público `sanchezvargasluisjaziel/UTOH`; después se moverá a un repo privado. Por eso el backend no puede depender de archivos fuera de `backend/`.
- El equipo conoce Node.js/Express y MongoDB/Redis por COFEPRIS.
- GitHub Pages publica la rama `dev` entera: los archivos de `backend/` quedarán visibles como archivos estáticos. Es aceptable (no hay secretos), pero refuerza la regla de cero secretos.

## 4. Enfoques considerados

| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | Node.js + TypeScript, SQL a mano, Kysely | La seguridad vive también en la base (permisos, seguridad por fila, bitácora inalterable). Tipos que atrapan errores. | Más trabajo al inicio. |
| B | Node.js + Prisma | CRUD rápido. | Choca con la seguridad por fila y los roles de base; esa parte quedaría a mano igual, con dos estilos mezclados. |
| C | JavaScript como COFEPRIS (Express + express-validator + `pg`) | El equipo ya lo conoce. | Sin la red de seguridad de los tipos. |

Base de datos: **PostgreSQL** en lugar de MongoDB, porque los datos son relacionales (empresa → cuotas → importaciones) y restar cuota exige transacciones con bloqueo. Julián estuvo de acuerdo con la recomendación.

## 5. Arquitectura

```
Navegador ──HTTPS──> API (Node 22 + Fastify + TypeScript)
                       ├── PostgreSQL 17  (datos, reglas, bitácora, firmas)
                       ├── Redis 7        (sesiones, límites de intentos)
                       └── Firmador       (local: llave ECDSA en archivo · AWS: KMS)
```

- **Fastify** en lugar de Express: valida y serializa con esquemas por ruta, de modo que una respuesta nunca incluye campos que no estén en su esquema (no se filtra un hash por accidente). *Decisión del constructor del diseño; el equipo puede pedir Express.*
- **Zod** para validar entradas, configuración y generar la documentación OpenAPI.
- **Kysely** para consultas con tipos; las migraciones son **SQL puro** ejecutado por el migrador de Kysely.
- En local, `docker compose` levanta PostgreSQL y Redis **solo en 127.0.0.1**, con contraseña.

Estructura propuesta:

```
backend/
  src/
    config/        validación de variables de entorno (falla cerrado)
    db/            conexión, contexto por petición, migraciones SQL, semillas
    auth/          contraseñas, sesiones, TOTP, límites de intentos
    firma/         interfaz Firmador + implementación local y KMS
    modulos/       empresas, registro, importaciones, cuotas, catalogo, anios, bitacora, exportar, herramientas
    politicas/     can(usuario, capacidad, apartado): misma tabla que permissions.js
    http/          servidor, cabeceras, CORS, errores, registro de peticiones
  test/            pruebas contra PostgreSQL y Redis reales (contenedores)
  scripts/         seguridad (auditoría de dependencias, secretos, análisis)
  docker-compose.yml · .env.example · package.json
```

## 6. Modelo de datos

Nombres de tablas y columnas en español (`snake_case`), como en COFEPRIS. Identificadores `uuid` (`gen_random_uuid()`), fechas con zona (`timestamptz`, guardadas en UTC), fechas de calendario como `date`, cantidades `numeric(14,2)`. *Decisión del constructor.*

### 6.1 Tablas

| Tabla | Qué guarda | Reglas en la base |
|---|---|---|
| `empresas` | nombre, RTN (`0000-0000-000000`), representante legal, correo, teléfono, dirección, estado (`pendiente`, `activa`, `sin_registro`, `baja`) | Nombre único sin distinguir mayúsculas entre **todas**; RTN único (por sus 14 dígitos) y correo único **solo** entre `pendiente`, `activa` y `baja` (índices únicos parciales), igual que `validateCompanyData`. RTN con `CHECK` de 14 dígitos. |
| `usuarios` | usuario, correo, hash Argon2id, rol (`jefe`, `admin1`, `admin2`, `admin3`, `ing`, `empresa`), empresa, activo, si debe usar segundo factor | Usuario y correo únicos (`citext`). `CHECK`: `rol = 'empresa'` si y solo si tiene empresa. |
| `mfa_totp` | secreto TOTP **cifrado**, fecha de alta, último código usado | Un registro por usuario. El último código evita reusar el mismo. |
| `sustancias` | nombre, fracción arancelaria, apartado (1, 2, 3), PCG, PCG confirmado y su nota, refrigerante, tipo (`equipo`, `parte`) en el apartado 3 | Nombre único por apartado. Fracción con `CHECK` `0000.00.00.00`. PCG > 0 si existe. |
| `anios_fiscales` | año | Único, entre 2000 y 2100. |
| `cuotas` | empresa, sustancia (apartado 1), año fiscal, límite TM, límite TCO₂eq | Única por empresa + sustancia + año. Límites ≥ 0. |
| `asignaciones` | empresa, apartado (2 o 3), sustancia | Única por empresa + apartado + sustancia. |
| `solicitudes_registro` | folio `SOL-REG-AAAA-NNNNNN`, empresa, apartado, estado (`pendiente`, `aprobada`, `rechazada`, `vencida`, `cancelada`), creada, vence (creada + 5 días), resolución | A lo más una `pendiente` o `aprobada` por empresa y apartado (índice único parcial). |
| `importaciones` | folio de solicitud `SOL-IMP-AAAA-Mn-NNNNNN`, folio UTOH, código de autorización, empresa, apartado, sustancia, fracción, cantidad, fecha de orden y de llegada, año fiscal, descripción, campos del apartado 3 (estado nuevo/usado, tipo, marca, origen, gas, carga en kg), PCG y TCO₂eq al aprobar, estado (`pendiente`, `aprobada`, `rechazada`, `cancelada`, `anulada`), vigencia, resolución, anulación | Cantidad > 0, entera en el apartado 3, ≤ 10,000,000. Llegada ≥ orden. Un **disparador** rechaza un equipo usado con gas del apartado 1 (Art. 70). Una aprobada ya no cambia de datos; solo puede pasar a `anulada`. |
| `resoluciones` | cada decisión firmada: tipo de objeto (`registro`, `importacion`, `empresa`), objeto, folio, decisión (`aprobada`, `rechazada`, `anulada`, `baja`, `reactivacion`), motivo, quién, cuándo, hash anterior, hash, firma, llave usada, código corto `FD-XXXX-XXXX-XXXX-XXXX` | **Solo se agrega** (ver 6.3). Motivo obligatorio. |
| `bajas` | historial de bajas y reactivaciones de empresas, sustancias, cuotas y asignaciones: objeto, acción, motivo, quién, cuándo | Solo se agrega. Las tablas de origen llevan `activo` + datos de la baja vigente. |
| `bitacora` | cada acción: cuándo (hora del servidor), usuario y su etiqueta, empresa, apartado, tipo (`registro`, `solicitud`, `resolucion`, `cancelacion`, `vencimiento`, `baja`, `reactivacion`, `cuota`, `asignacion`, `edicion`, `sesion`, `seguridad`, `general`), acción, detalle, id de petición, IP resumida con HMAC, hash anterior, hash | Solo se agrega, encadenada (ver 6.3). |
| `consecutivos` | clave (`SOL-REG-2026`, `SOL-IMP-2026-M1`…) y último número | Se incrementa con `UPDATE … RETURNING` dentro de la transacción: nunca dos folios iguales. |

Funciones de la base que reproducen reglas del frontend: `anio_fiscal(fecha)` (el 1 de enero cuenta para el año anterior, igual que `calculateFiscalYear`) y `saldo_cuota(empresa, sustancia, anio)` (usado, pendiente y disponible en TM y TCO₂eq, igual que `getQuotaBalance`).

### 6.2 Cuota sin carreras

Solicitar y aprobar una importación del apartado 1, y cambiar o dar de baja una cuota, ocurren en una transacción que primero bloquea la fila de la cuota (`SELECT … FOR UPDATE`), recalcula el saldo y solo entonces escribe. Dos aprobaciones simultáneas que juntas rebasen la cuota: una espera a la otra y la segunda se rechaza. Hay una prueba automática exactamente de ese caso.

Se conservan las dos reglas del frontend:
- **Al solicitar** se compara contra lo disponible descontando lo aprobado **y** lo pendiente (`checkPending = true`).
- **Al aprobar** se compara contra lo aprobado, sin contar la propia solicitud (`checkPending = false`).

Como al solicitar ya se descuenta lo pendiente, y una cuota no puede bajar de lo aprobado más lo pendiente (`validateQuotaData`), la suma de aprobado y pendiente nunca rebasa la cuota.

### 6.3 Bitácora y firmas a prueba de alteraciones

- `bitacora`, `resoluciones` y `bajas` tienen disparadores que **rechazan `UPDATE`, `DELETE` y `TRUNCATE`** (el `TRUNCATE` necesita su propio disparador de sentencia; un disparador por fila no lo atrapa).
- El usuario de base de la aplicación solo tiene `INSERT` y `SELECT` sobre ellas, y **no es dueño** de las tablas (el dueño puede desactivar disparadores).
- Cada fila guarda el hash SHA-256 de su contenido en forma canónica más el hash de la fila anterior. El orden lo fija un candado sobre la fila de la cabeza de cada cadena, que solo alcanzan funciones internas. Una función `verificar_cadena()` recorre la tabla y dice dónde se rompió.
- En AWS, el último hash se copiará cada día a un bucket S3 con bloqueo de objetos (WORM), fuera del alcance de quien administre la base. *Pendiente de la etapa de despliegue.*
- Se dice "**a prueba de alteraciones no detectadas**", no "inalterable": un superusuario puede alterar, pero la cadena lo delata.

### 6.4 Aislamiento entre empresas y apartados (seguridad por fila)

Cada petición abre una transacción y fija, con `set_config(…, true)` (solo para esa transacción), el usuario, su rol, su empresa y su apartado. Las tablas siguientes tienen **seguridad por fila forzada** (`FORCE ROW LEVEL SECURITY`). Lo que ve cada rol reproduce lo que hoy muestra el frontend:

| Tabla | `empresa` | `admin1/2/3` | `jefe` | `ing` |
|---|---|---|---|---|
| `empresas` | solo la suya | todas (el catálogo de empresas ya las muestra completas) | todas | todas |
| `usuarios` | solo el suyo | ninguno | todos | todos |
| `solicitudes_registro`, `importaciones` | las de su empresa | las de su apartado | todas | todas |
| `cuotas`, `asignaciones` | las de su empresa | las de su apartado | todas | todas |
| `resoluciones`, `bajas` | las de su empresa | las de su apartado | todas | todas |
| `bitacora` | las de su empresa | las de su apartado; las que no tienen apartado (sesión, seguridad) **no** | todas | todas |
| `mfa_totp` | ninguna (solo la API, mediante funciones `security definer` sobre una tabla sin permisos para `utoh_app`: el mismo aislamiento, sin un segundo pool de conexiones) | ninguna | ninguna | ninguna |

Sustancias, años fiscales y consecutivos no llevan seguridad por fila: son catálogo común. El `ing` lee todo pero no escribe solicitudes ni resoluciones.

Esto **repite** la revisión de permisos de la API (`politicas/can`): si una ruta olvidara revisar, la base igual no devuelve filas ajenas.

### 6.5 Usuarios de base de datos

| Rol | Puede |
|---|---|
| `utoh_dueno` | Dueño del esquema; solo lo usan las migraciones. Nunca la API. |
| `utoh_app` | Lo que la API necesita: `SELECT/INSERT/UPDATE` en tablas de negocio, solo `INSERT/SELECT` en las de solo-agregar, sin `DELETE` en ninguna (todo es baja lógica). |
| `utoh_lectura` | Solo `SELECT`, para reportes o soporte. |

### 6.6 Cifrado

- **En tránsito:** TLS obligatorio entre la API y PostgreSQL/Redis en AWS (`rds.force_ssl`, TLS en ElastiCache).
- **En reposo:** RDS y ElastiCache cifrados con KMS; respaldos y copias cifrados.
- **Por columna** (cifrado sobre cifrado): el secreto TOTP, el teléfono, la dirección y el representante legal se cifran **en la API** con AES-256-GCM antes de guardarse; la llave de datos viene de KMS en AWS y de un archivo local ignorado por git en desarrollo. La base nunca ve la llave. RTN y correo **no** se cifran, porque deben ser únicos y buscables (el RTN de una empresa es un dato público tributario). *Decisión del constructor.*

## 7. Autenticación y sesiones

- **Contraseñas:** Argon2id (`@node-rs/argon2`), parámetros de OWASP o mayores medidos en el servidor (mínimo m = 19 MiB, t = 2, p = 1). Mínimo **12 caracteres**, máximo 128, se rechazan las contraseñas más comunes (lista local) y no se exigen combinaciones raras (NIST SP 800-63B-4).
- **Límite de intentos:** el mismo algoritmo de COFEPRIS en Redis, por cuenta y por IP, con bloqueo que se duplica hasta un tope. Mensaje de error idéntico para "usuario no existe" y "contraseña incorrecta".
- **Segundo factor:** TOTP **obligatorio** para `jefe`, `admin1/2/3` e `ing`; opcional para empresas. Passkeys (WebAuthn) quedan para una etapa siguiente.
- **Sesiones:** token aleatorio de 256 bits en una cookie `HttpOnly`, `Secure`, `SameSite=Strict`, `__Host-`. En Redis se guarda solo su SHA-256. Inactividad 30 minutos, máximo absoluto 8 horas. Se regenera al iniciar sesión y al activar el segundo factor. Cambiar contraseña o dar de baja cierra todas las sesiones del usuario.
- **CSRF:** `SameSite=Strict` + revisión del encabezado `Origin` contra una lista permitida en toda petición que cambie datos.
- **Restablecer contraseña** (sin correo por ahora): se genera una contraseña temporal que se muestra una sola vez y obliga a cambiarla al entrar. Queda en bitácora.
- **Quién puede restablecer a quién** (contraseña o TOTP perdido):
  - el `ing` restablece a empresas y a `admin1/2/3`;
  - el `jefe` restablece al `ing` y a los admins;
  - **nadie desde la API restablece al Jefe**, para que controlar la cuenta `ing` no sirva para suplantarlo y firmar.
- **Cuentas del personal en producción:** se crean con un script de línea de comandos (`npm run usuario:crear`) que solo puede ejecutar quien tiene acceso al servidor y a la base. Con ese script se crea al primer Jefe y se recupera al Jefe si pierde su acceso. Cada uso queda en bitácora como `seguridad`. El primer inicio de sesión obliga a cambiar la contraseña e inscribir el TOTP.
- **Registro público de empresas** (sin sesión):
  - límite de 5 registros por IP por hora en Redis;
  - los mensajes de nombre o RTN repetido y de empresa dada de baja se conservan como hoy, porque el nombre y el RTN de una empresa son datos públicos;
  - el de correo repetido se vuelve genérico ("No se pudo completar el registro con esos datos"), para no revelar qué correos tienen cuenta.

  El CAPTCHA queda para el despliegue (AWS WAF lo trae).

## 8. Firma digital del Jefe

- Interfaz `Firmador` con `firmar(bytes) → firma` y `llavePublica()`.
  - **Local:** llave ECDSA P-256 en un archivo generado por un script e ignorado por git.
  - **AWS:** llave asimétrica de KMS `ECC_NIST_P256`; la llave privada nunca sale de KMS.
- Se firma el contenido canónico `{folio, objeto, decision, motivo, usuario, fecha, hash_anterior}`. Se guarda la firma, el identificador de la llave y el código corto.
- La llave pública se publica para que, en la etapa de integración, el QR pueda comprobarse de verdad (hoy solo muestra datos).
- **Confirmación al firmar:** aprobar, rechazar, anular, dar de baja y reactivar piden el código TOTP del momento, además de la sesión. Así, quien robe la cookie del Jefe no puede firmar. Para no pedirlo en cada clic, un código correcto vale 5 minutos para varias firmas seguidas. La prueba de que se confirmó queda en la resolución.

## 9. API

- REST JSON bajo `/api/v1`, documentada con OpenAPI generado de los esquemas Zod.
- Grupos de rutas: `auth` (entrar, salir, segundo factor, cambiar contraseña), `registro` (registrar empresa, pedir apartado, cancelar), `solicitudes` (bandeja, aprobar, rechazar), `importaciones` (solicitar, cancelar, anular, consultar), `cuotas`, `asignaciones`, `catalogo` (sustancias), `anios`, `empresas` (editar, baja, reactivar), `historial` y `bitacora`, `exportar` (Excel), `herramientas` (`ing`: verificar cadenas, restablecer contraseña).
- **Permisos:** `politicas/can(usuario, capacidad, apartado)` con exactamente la tabla de `permissions.js` (Jefe todo menos herramientas y solicitar; admins su apartado sin decidir; `ing` consulta y herramientas; empresa sus apartados aprobados). Cada ruta declara su capacidad; una prueba recorre la matriz rol × ruta.
- **Errores:** mensajes genéricos hacia fuera, sin trazas; el detalle va al registro con el id de petición.
- **Cabeceras:** `@fastify/helmet` (CSP estricta, HSTS, `nosniff`, `frame-ancestors 'none'`), CORS con lista explícita, límite de tamaño del cuerpo, solo `application/json`.
- **Registro:** `pino` con redacción de contraseñas, tokens, cookies y encabezado `authorization`.
- **Vencimientos:** una tarea cada minuto vence las solicitudes de registro con más de 5 días, protegida con un candado de base para que solo una instancia la ejecute; además, toda consulta trata como vencida una pendiente con plazo cumplido.
- **Exportar a Excel:** `exceljs` en el servidor, neutralizando fórmulas (`=`, `+`, `-`, `@` al inicio), igual que el frontend.

## 10. Herramientas de seguridad (sin GitHub Actions)

`npm run seguridad` corre, antes de cada PR:
- `npm audit --omit=dev` (dependencias vulnerables),
- **gitleaks** (secretos en el repo),
- **Semgrep** (análisis del código, reglas de Node/TypeScript),
- ESLint con `eslint-plugin-security`.

Además: versiones exactas en `package.json` y `npm ci` con el archivo de bloqueo; alertas de Dependabot del propio GitHub (no usan Actions).

## 11. Pruebas

- **Vitest** contra PostgreSQL y Redis reales en contenedores; sin simular la base.
- Pruebas de seguridad obligatorias:
  - una empresa no lee filas de otra **ni con SQL directo** como `utoh_app`;
  - `UPDATE`, `DELETE` y `TRUNCATE` sobre bitácora, resoluciones y bajas fallan;
  - alterar una fila rompe `verificar_cadena()` en esa posición;
  - dos aprobaciones simultáneas no rebasan la cuota;
  - matriz rol × ruta;
  - límite de intentos y bloqueo;
  - una respuesta nunca contiene `hash`, secretos ni campos fuera de su esquema;
  - el servidor no arranca con configuración incompleta.
- Reglas de negocio: cada mensaje de error de `validators.js` y `requests.js` tiene su prueba equivalente en la API.

## 12. Etapas

1. **Base de datos y cimientos:** Docker local, configuración que falla cerrado, migraciones (tablas, restricciones, roles, seguridad por fila, disparadores, cadenas), semillas de demostración, firmador local, pruebas de base.
2. **API:** autenticación y sesiones, permisos, cada módulo de negocio, exportar, herramientas, pruebas de API y de seguridad.
3. **Integración** (diseño aparte): conectar el frontend, importar el respaldo JSON v2 del navegador, QR verificable.
4. **Despliegue en AWS** (diseño aparte, cuando se elija el plan).

## 13. Lo que queda al constructor

Nombres internos de archivos y funciones, organización de las pruebas, parámetros exactos de Argon2id según la medición, y la lista local de contraseñas comunes, siempre dentro de lo fijado arriba.
