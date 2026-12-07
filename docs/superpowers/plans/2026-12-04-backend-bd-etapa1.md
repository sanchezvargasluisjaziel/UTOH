# Backend UTOH — Etapa 1: base de datos y cimientos — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dejar en `backend/` una base PostgreSQL 17 que haga cumplir por sí misma las reglas críticas de UTOH (unicidad, cuota, Art. 70, aislamiento por fila, bitácora encadenada que solo se agrega). Junto con ella van los cimientos en TypeScript que usará la API de la Etapa 2: configuración que falla cerrado, conexión con contexto por petición, cifrado por columna, firmador local y semillas.

**Architecture:** Docker local levanta Postgres y Redis solo en 127.0.0.1. Las migraciones son SQL puro, numeradas, ejecutadas como `utoh_dueno` por un proveedor propio sobre el `Migrator` de Kysely. La aplicación se conecta como `utoh_app`, que no es dueño de nada. Cada operación corre en una transacción que fija el contexto (`utoh.usuario`, `utoh.rol`, `utoh.empresa`, `utoh.apartado`) con `set_config(…, true)`, y las políticas RLS leen ese contexto. Sin contexto no se ve ninguna fila.

**Tech Stack:** Node 22, TypeScript (ESM, `strict`), Kysely + `pg`, Zod, Vitest, PostgreSQL 17, Redis 7, Docker Compose, ESLint + `eslint-plugin-security`, gitleaks y Semgrep (por Docker).

**Spec:** `docs/superpowers/specs/2026-12-02-backend-bd-design.md` (§12, etapa 1). Quien ejecute debe leer ambos.

## Global Constraints

- Todo vive en `backend/`; nada del backend importa archivos fuera de `backend/`. La única excepción es el script de extracción del catálogo (Task 9), que se usa una sola vez.
- Cero secretos en el repo, que es público: `.env`, `backend/secretos/`, llaves y respaldos van en `backend/.gitignore`. `.env.example` lleva solo nombres y valores de ejemplo obviamente falsos.
- La configuración se valida al arrancar; si falta algo, el proceso termina. Ninguna variable tiene valor por defecto que relaje la seguridad. `ENTORNO` es obligatoria y no tiene default.
- Postgres y Redis se publican solo en `127.0.0.1` y siempre con contraseña.
- Nombres de tablas y columnas en español `snake_case`, en el esquema `utoh`. Llaves `uuid` con `gen_random_uuid()`. Momentos en `timestamptz`, fechas de calendario en `date`, cantidades en `numeric(14,2)`.
- Rol de la API: `utoh_app`. Sin `DELETE` en ninguna tabla. Solo `INSERT`/`SELECT` en `bitacora`, `resoluciones` y `bajas`. Nunca es dueño.
- `package.json` con versiones exactas (`npm install --save-exact`) y `package-lock.json` versionado.
- Pruebas contra Postgres y Redis reales (los contenedores de `docker compose`), nunca simulados.
- Textos, comentarios y mensajes en español neutro o mexicano, sin voseo.
- Commits: el ejecutor **no** hace commit ni push. Cada task termina en un "punto de corte" con el mensaje sugerido; Julián decide cuándo se hace. El mensaje no menciona herramientas de IA y no incluye errores ni pendientes.
- `.serena/` nunca entra a un commit.

## Review Focus

1. **Un pool que reutiliza conexiones no debe arrastrar el contexto de una petición a la siguiente.** Se espera que el contexto muera con la transacción. Prueba en Task 3: con un pool de 1 conexión, una transacción sin contexto después de una con contexto ve `current_setting('utoh.rol', true)` vacío y no ve filas.
2. **RTN escrito con espacios, sin guiones o con mayúsculas en el correo.** Se espera que choque igual con el existente. Prueba en Task 4: `0801 1990 100001` contra `0801-1990-100001` y `Contacto@FrioMax.demo` contra `contacto@friomax.demo` violan el índice único. En `sin_registro` no chocan.
3. **El dueño de las tablas intentando editar la bitácora.** Se espera que también falle, porque los disparadores aplican al dueño. Prueba en Task 6: `UPDATE` como `utoh_dueno` es rechazado. Solo un superusuario con `session_replication_role = replica` puede alterar, y entonces `verificar_cadena` lo detecta.
4. **Una importación aprobada a la que se intenta cambiar la cantidad, o regresar de `anulada` a `aprobada`.** Se espera rechazo. Prueba en Task 5.
5. **Correr las semillas de demostración con `ENTORNO=produccion`.** Se espera que se nieguen sin tocar la base. Prueba en Task 9.

---

## Estructura de archivos

```
backend/
  package.json · package-lock.json · tsconfig.json · vitest.config.ts · eslint.config.js
  .gitignore · .env.example · docker-compose.yml · README.md
  docker/postgres/00-roles.sh          crea BD y roles con contraseñas del entorno
  src/config/index.ts                  cargarConfig(env) → Config (Zod, falla cerrado)
  src/db/conexion.ts                   crearDb(url) → Kysely<BD>
  src/db/contexto.ts                   conContexto(db, ctx, fn)
  src/db/tipos.ts                      interfaz BD de Kysely (tablas)
  src/db/migrar.ts                     ProveedorSql + migrarHastaUltima(); CLI `npm run migrar`
  src/db/migraciones/0001_catalogo_y_empresas.sql
  src/db/migraciones/0002_solicitudes_e_importaciones.sql
  src/db/migraciones/0003_bitacora_y_resoluciones.sql
  src/db/migraciones/0004_seguridad_por_fila.sql
  src/db/semillas/catalogo.json        sustancias + PCG (generado una vez desde el frontend)
  src/db/semillas/sembrar.ts           sembrarCatalogo(), sembrarDemo(); CLI
  src/cripto/cifrado.ts                crearCifrador(llave)
  src/cripto/canonico.ts               canonico(valor) → string
  src/firma/firmador.ts                interfaz Firmador + verificarFirma()
  src/firma/local.ts                   crearFirmadorLocal(pemPrivada)
  scripts/generar-llaves.ts            crea secretos/llave-datos.bin y secretos/firma-*.pem
  scripts/extraer-catalogo.mjs         una sola vez: js/data → catalogo.json
  scripts/seguridad.mjs                npm audit + gitleaks + semgrep + eslint
  test/global.ts                       globalSetup: recrea utoh_pruebas y migra
  test/ayuda.ts                        conexiones por rol para las pruebas
  test/*.test.ts
```

---

### Task 1: Esqueleto del proyecto y contenedores

**Files:**
- Create: `backend/package.json`, `backend/tsconfig.json`, `backend/vitest.config.ts`, `backend/eslint.config.js`, `backend/.gitignore`, `backend/.env.example`, `backend/docker-compose.yml`, `backend/docker/postgres/00-roles.sh`, `backend/README.md`
- Test: `backend/test/contenedores.test.ts`

**Interfaces:**
- Produces: variables de entorno que usarán todas las tasks:
  - `ENTORNO`, `POSTGRES_PASSWORD` (superusuario, solo local y pruebas), `UTOH_DUENO_PASSWORD`, `UTOH_APP_PASSWORD`, `UTOH_LECTURA_PASSWORD`, `REDIS_PASSWORD`.
  - `DATABASE_URL_DUENO`, `DATABASE_URL_APP`, `DATABASE_URL_SUPER` (solo pruebas), `REDIS_URL`.
  - `LLAVE_DATOS_ARCHIVO`, `LLAVE_FIRMA_ARCHIVO`, `HMAC_IP_SECRETO`, `ORIGENES_PERMITIDOS`.
- Produces: scripts npm `test`, `lint`, `typecheck`, `migrar`, `semillas:catalogo`, `semillas:demo`, `llaves:generar`, `seguridad`.

- [ ] **Step 1: Crear `package.json` (`"type": "module"`, `"engines": {"node": ">=22"}`, `"private": true`) e instalar con `--save-exact`**: `kysely pg zod`; dev: `typescript tsx vitest @types/pg @types/node eslint typescript-eslint eslint-plugin-security`. Usar `tsconfig` con `strict`, `noUncheckedIndexedAccess`, `module`/`moduleResolution` `NodeNext` y `target` `ES2023`.

- [ ] **Step 2: Crear `backend/.gitignore`** con `node_modules/`, `dist/`, `.env`, `.env.*` excepto `!.env.example`, `secretos/`, `*.pem`, `*.bin`, `*.dump`, `*.sql.gz` y `coverage/`.

- [ ] **Step 3: Crear `docker-compose.yml`**:
  - `postgres:17-alpine`, puerto `127.0.0.1:5433:5432`, volumen nombrado y `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256`. Monta `docker/postgres` en `/docker-entrypoint-initdb.d:ro` y le pasa las tres contraseñas de rol. Healthcheck con `pg_isready`.
  - `redis:7-alpine`, puerto `127.0.0.1:6380:6379`, sin persistencia en disco (`--save "" --appendonly no`). ACL por argumentos: `--user default off --user utoh on >${REDIS_PASSWORD} ~utoh:* &* +@all -@dangerous`. Healthcheck con `redis-cli --user utoh --pass … ping`.
  - Las variables salen de `backend/.env`. Compose falla si falta alguna: sintaxis `${VAR:?falta VAR}`.

- [ ] **Step 4: Crear `docker/postgres/00-roles.sh`** (`set -euo pipefail`, `psql -v ON_ERROR_STOP=1`):
  - Crea los roles `LOGIN` `utoh_dueno`, `utoh_app` y `utoh_lectura` con sus contraseñas, pasadas como variables `psql -v`, nunca concatenadas en el SQL.
  - Crea la base `utoh` con dueño `utoh_dueno`.
  - En `utoh` ejecuta `REVOKE ALL ON DATABASE utoh FROM PUBLIC`, `GRANT CONNECT` a los tres roles y `REVOKE CREATE ON SCHEMA public FROM PUBLIC`.
  - `utoh_app` y `utoh_lectura` llevan `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`.

- [ ] **Step 5: Crear `.env.example`** con todas las variables de las Interfaces y valores como `cambia-esto-por-una-contrasena-larga`. Las URL apuntan a `127.0.0.1:5433` y `127.0.0.1:6380`.

- [ ] **Step 6: Escribir `test/contenedores.test.ts`** (carga `.env` con `process.loadEnvFile('.env')` en `test/global.ts`, Task 3; aquí basta cargarlo directo):
  - `postgres responde como utoh_app`: `select current_user` devuelve `utoh_app`.
  - `utoh_app no puede crear tablas en public`: `create table public.x(i int)` rechaza con código `42501`.
  - `redis rechaza al usuario default`: conectar sin usuario y hacer `PING` falla con `NOAUTH` o `WRONGPASS`. Usar `node:net` y el protocolo RESP (`AUTH`), sin dependencia nueva.

- [ ] **Step 7: Levantar y probar**

Run: `cd backend && cp .env.example .env` (editar contraseñas), `docker compose up -d --wait` y `npx vitest run test/contenedores.test.ts`.
Expected: 3 pruebas PASS. `docker compose ps` muestra los puertos en `127.0.0.1` y no en `0.0.0.0`.

- [ ] **Step 8: `README.md` del backend**: requisitos, `cp .env.example .env`, `docker compose up -d --wait`, `npm ci`, `npm run llaves:generar`, `npm run migrar`, `npm run semillas:demo` y `npm test`. Avisar que nunca se sube `.env` ni `secretos/`.

- [ ] **Step 9: Punto de corte.** Mensaje sugerido: `Agrega el esqueleto del backend con Postgres y Redis locales`. Verificar con `git status` que `.env` no aparece.

---

### Task 2: Configuración que falla cerrado

**Files:**
- Create: `backend/src/config/index.ts`
- Test: `backend/test/config.test.ts`

**Interfaces:**
- Produces: `cargarConfig(env: Record<string, string | undefined>): Config` y `class ErrorConfig extends Error { faltantes: string[] }`.
- Produces el tipo `Config`:
  `{ entorno: 'desarrollo'|'pruebas'|'produccion'; db: { urlApp: string; urlDueno: string }; redisUrl: string; llaveDatosArchivo: string; llaveFirmaArchivo: string; hmacIpSecreto: Buffer; origenesPermitidos: string[] }`.

- [ ] **Step 1: Escribir las pruebas**
  - `rechaza si falta ENTORNO`: espera `ErrorConfig` con `faltantes` que contiene `'ENTORNO'`.
  - `reporta todas las faltantes a la vez`: con `{}`, `faltantes.length` es igual al número de variables obligatorias (8).
  - `rechaza ENTORNO desconocido`: `'production'` (en inglés) se rechaza.
  - `rechaza HMAC_IP_SECRETO de menos de 32 bytes`: se pasa en base64.
  - `en produccion exige TLS`:
    - se rechaza `DATABASE_URL_APP` sin `sslmode=verify-full`;
    - se rechaza `REDIS_URL` con esquema `redis://`, porque debe ser `rediss://`;
    - se rechaza `ORIGENES_PERMITIDOS` con algún origen `http://`.
  - `origenes se separan por coma y se validan como URL de origen sin ruta`: `https://a.gob.hn/x` se rechaza.
  - `el mensaje de error no incluye valores`: con una URL que contiene la contraseña `s3cr3t0`, el `message` no contiene `s3cr3t0`.
  - `config valida de desarrollo carga`.

- [ ] **Step 2: Correr y ver que fallan.** Run: `npx vitest run test/config.test.ts`. Expected: FAIL, módulo no existe.

- [ ] **Step 3: Implementar con un esquema Zod** que solo contiene campos obligatorios, sin `.default()`. Recorrer `issues` para llenar `faltantes` y `message` solo con nombres de variables. La función es pura: no lee `process.env` ni archivos.

- [ ] **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Valida la configuración del backend al arrancar`.

---

### Task 3: Conexión, migrador SQL y contexto por petición

**Files:**
- Create: `backend/src/db/conexion.ts`, `backend/src/db/migrar.ts`, `backend/src/db/contexto.ts`, `backend/src/db/tipos.ts` (vacío por ahora: `export interface BD {}`), `backend/test/global.ts`, `backend/test/ayuda.ts`, `backend/src/db/migraciones/0000_esquema.sql`
- Test: `backend/test/contexto.test.ts`, `backend/test/migrar.test.ts`

**Interfaces:**
- Consumes: `Config` (Task 2).
- Produces:
  - `crearDb(url: string, opciones?: { max?: number }): Kysely<BD>`.
  - `migrarHastaUltima(db: Kysely<any>): Promise<string[]>`, que devuelve las migraciones aplicadas.
  - `type Contexto = { usuarioId: string | null; rol: 'jefe'|'admin1'|'admin2'|'admin3'|'ing'|'empresa'|'sistema'; empresaId: string | null; apartado: '1'|'2'|'3' | null }`.
  - `conContexto<T>(db: Kysely<BD>, ctx: Contexto, fn: (trx: Transaction<BD>) => Promise<T>): Promise<T>`.
  - Ayudas de prueba: `dbComo(rol: 'app'|'dueno'|'super'|'lectura'): Kysely<BD>` (apunta a `utoh_pruebas`) y `cerrarTodas()`.

- [ ] **Step 1: `0000_esquema.sql`** (como dueño):
  - `create extension if not exists pgcrypto; create extension if not exists citext;` Las dos son "trusted" desde PG 13, así que las puede crear el dueño de la base; en RDS también.
  - `create schema utoh authorization utoh_dueno;`
  - `revoke all on schema utoh from public; grant usage on schema utoh to utoh_app, utoh_lectura;`
  - `alter default privileges` no se usa: los permisos se dan tabla por tabla en cada migración, para que sean explícitos.

- [ ] **Step 2: `ProveedorSql`** implementa `MigrationProvider` de Kysely:
  - Lee `src/db/migraciones/*.sql` ordenados por nombre.
  - Cada migración ejecuta el archivo completo con `sql.raw(...)` en `up`; `down` lanza error, porque no se baja de versión.
  - La tabla de control vive en el esquema `utoh` (`migrationTableSchema: 'utoh'`).
  - CLI `npm run migrar`: carga `.env`, valida con `cargarConfig` y conecta con `DATABASE_URL_DUENO`.

- [ ] **Step 3: `test/global.ts`** (globalSetup de Vitest):
  - `process.loadEnvFile('.env')`.
  - Con `DATABASE_URL_SUPER`: `drop database if exists utoh_pruebas with (force)`, luego `create database utoh_pruebas owner utoh_dueno`, luego `grant connect` a `utoh_app` y `utoh_lectura`.
  - Migra como dueño sobre `utoh_pruebas`.
  - `vitest.config.ts`: `fileParallelism: false`, porque comparten base.

- [ ] **Step 4: Escribir pruebas**
  - `migrar.test.ts` › `aplicar dos veces no hace nada la segunda`.
  - `migrar.test.ts` › `utoh_app no es dueño de ningún objeto de utoh`: consulta `pg_class` con `relowner` y `pg_proc` con `proowner` en el esquema `utoh` contra el oid de `utoh_app`; espera 0 filas.
  - `contexto.test.ts` › `fija los cuatro valores dentro de la transacción`: `current_setting('utoh.rol', true)` es igual a `'jefe'`, etc.
  - `contexto.test.ts` › `el contexto no sobrevive a la transacción` (Review Focus 1): con `crearDb(url, {max: 1})`, después de `conContexto` una consulta suelta ve `''` o `null` en `utoh.rol`.
  - `contexto.test.ts` › `si fn lanza, se revierte y el error se propaga`.
  - `contexto.test.ts` › `rechaza un rol fuera de la lista` antes de tocar la base.

- [ ] **Step 5: Correr y ver que fallan.** Run: `npm test`.

- [ ] **Step 6: Implementar `conContexto`:**
  - Usa `db.transaction().execute(...)`.
  - Primero ejecuta una sola sentencia con cuatro `set_config('utoh.x', $n, true)` parametrizados, con `''` para null.
  - Luego llama `fn(trx)`.
  - Valida `ctx` con Zod antes de abrir la transacción.

- [ ] **Step 7: Correr.** Expected: PASS.

- [ ] **Step 8: Punto de corte.** Mensaje: `Agrega el migrador SQL y el contexto por petición`.

---

### Task 4: Migración 0001 — catálogo, empresas y usuarios

**Files:**
- Create: `backend/src/db/migraciones/0001_catalogo_y_empresas.sql`
- Modify: `backend/src/db/tipos.ts` (tablas de esta migración)
- Test: `backend/test/bd-catalogo-empresas.test.ts`

**Interfaces:**
- Produces las tablas `utoh.empresas`, `utoh.usuarios`, `utoh.mfa_totp`, `utoh.sustancias`, `utoh.anios_fiscales`, `utoh.cuotas`, `utoh.asignaciones` y `utoh.consecutivos`.
- Produces las funciones:
  - `utoh.anio_fiscal(fecha date) returns int` (`immutable`).
  - `utoh.solo_digitos(t text) returns text` (`immutable`).
  - `utoh.siguiente_numero(clave text) returns bigint`.
- Columnas cifradas: `text` con el sufijo `_cifrado` (`representante_cifrado`, `telefono_cifrado`, `direccion_cifrado`, `secreto_cifrado`). La base solo guarda el texto `v1:…` que produce Task 7.

- [ ] **Step 1: Escribir pruebas** (como `utoh_dueno` con contexto `sistema`; la RLS aún no existe):
  - `anio_fiscal: 2027-01-01 → 2026, 2027-01-02 → 2027, 2026-12-31 → 2026`.
  - `nombre de empresa único sin mayúsculas entre todas`: `FrioMax S.A.` contra `friomax s.a.` choca aunque la primera esté en `sin_registro`.
  - `RTN único por dígitos solo entre pendiente/activa/baja` (Review Focus 2): `0801 1990 100001` choca con `0801-1990-100001` activa. Si la primera pasa a `sin_registro`, la segunda entra.
  - `correo único sin mayúsculas solo entre pendiente/activa/baja` (citext).
  - `RTN debe tener 14 dígitos`: `0801-1990-10000` viola el CHECK.
  - `usuarios: rol empresa exige empresa_id y los demás roles lo prohíben`.
  - `usuario y correo de usuario únicos sin mayúsculas`.
  - `sustancia única por apartado sin mayúsculas; fracción con formato 0000.00.00.00; pcg > 0 si existe; tipo solo en apartado 3`.
  - `anios_fiscales entre 2000 y 2100`.
  - `cuota única por empresa+sustancia+año, límites ≥ 0, y la sustancia debe ser del apartado 1` (disparador).
  - `asignación única por empresa+apartado+sustancia; apartado de la asignación igual al de la sustancia y solo 2 o 3`.
  - `siguiente_numero da 1, 2, 3 para la misma clave y 1 para otra`.
  - `siguiente_numero no repite con 20 llamadas concurrentes`: `Promise.all` de 20 transacciones con pool de 10; el conjunto de resultados tiene tamaño 20.

- [ ] **Step 2: Correr y ver que fallan.**

- [ ] **Step 3: Escribir la migración**, con estos valores fijos:
  - `empresas`:
    - `nombre text check (char_length(btrim(nombre)) between 2 and 120)`, `rtn text check (utoh.solo_digitos(rtn) ~ '^\d{14}$')`, `correo citext`.
    - `estado text check (estado in ('pendiente','activa','sin_registro','baja'))`.
    - `activo boolean`, `baja_motivo`, `baja_en`, `creada_en timestamptz default now()`.
    - Índices:
      - `unique (lower(btrim(nombre)))`;
      - `unique (utoh.solo_digitos(rtn)) where estado in ('pendiente','activa','baja')`;
      - `unique (correo) where estado in ('pendiente','activa','baja') and correo is not null`.
  - `usuarios`:
    - `usuario citext unique`, `correo citext unique`, `hash_contrasena text not null`.
    - `rol text check in ('jefe','admin1','admin2','admin3','ing','empresa')`, `empresa_id uuid references empresas`.
    - `activo`, `requiere_mfa boolean`, `debe_cambiar_contrasena boolean default true`.
    - `check ((rol = 'empresa') = (empresa_id is not null))`.
  - `mfa_totp`: `usuario_id uuid primary key references usuarios`, `secreto_cifrado text not null`, `alta_en`, `ultimo_paso bigint` (el último paso de 30 s usado, para no reusar códigos).
  - `sustancias`:
    - `apartado text check in ('1','2','3')`.
    - `fraccion text check (fraccion ~ '^\d{4}\.\d{2}\.\d{2}\.\d{2}$')`.
    - `nombre check 2..150`, `unique (apartado, lower(btrim(nombre)))`.
    - `pcg numeric check (pcg > 0)`, `pcg_confirmado boolean`, `pcg_nota text`.
    - `refrigerante text check (char_length <= 100)`.
    - `tipo text check (tipo in ('equipo','parte'))` y `check (tipo is null or apartado = '3')`.
    - `activo` + datos de baja.
  - `cuotas`: `limite_tm numeric(14,2) check (>= 0 and <= 10000000)`, `limite_tco2 numeric(14,2) check (>= 0)` nulo permitido. Tiene `activo` y datos de baja. Un disparador exige que la sustancia sea del apartado 1.
  - `asignaciones`: `apartado text check in ('2','3')`. Un disparador exige `sustancias.apartado = asignaciones.apartado`. Tiene `activo` y datos de baja.
  - `consecutivos(clave text primary key, ultimo bigint not null)`. `siguiente_numero` hace `insert … on conflict (clave) do update set ultimo = consecutivos.ultimo + 1 returning ultimo`.
  - Permisos: `grant select, insert, update` a `utoh_app` en las tablas de negocio (también `consecutivos`), salvo `mfa_totp`, que no recibe ningún grant (Task 8). `grant select` a `utoh_lectura` en todas menos `mfa_totp` y `usuarios`. `grant execute` de las funciones a `utoh_app`. Sin `DELETE` para nadie.

- [ ] **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega las tablas de catálogo, empresas y usuarios con sus reglas`.

---

### Task 5: Migración 0002 — solicitudes de registro, importaciones y saldo de cuota

**Files:**
- Create: `backend/src/db/migraciones/0002_solicitudes_e_importaciones.sql`
- Modify: `backend/src/db/tipos.ts`
- Test: `backend/test/bd-solicitudes.test.ts`, `backend/test/bd-saldo.test.ts`

**Interfaces:**
- Produces las tablas `utoh.solicitudes_registro` y `utoh.importaciones`.
- Produces `utoh.saldo_cuota(p_empresa uuid, p_sustancia uuid, p_anio int, p_excluir uuid default null)`:
  - Devuelve `table(cuota_id uuid, cuota_activa boolean, limite_tm, usado_tm, pendiente_tm, restante_tm, disponible_tm, limite_tco2, usado_tco2, pendiente_tco2, restante_tco2, disponible_tco2 numeric)`.
  - Es `security invoker`, para que respete la RLS.

- [ ] **Step 1: Escribir pruebas**
  - **Solicitudes de registro:**
    - `una sola pendiente o aprobada por empresa y apartado`: la segunda pendiente choca y una `rechazada` previa no estorba.
    - `vence = creada + 5 días por defecto`.
    - `estado final no cambia`: una `rechazada` no pasa a `aprobada`, y una `cancelada` no pasa a nada.
    - `folio con formato SOL-REG-AAAA-NNNNNN` (CHECK).
  - **Importaciones:**
    - `cantidad > 0 y ≤ 10,000,000; entera en apartado 3`.
    - `llegada ≥ orden`.
    - `anio_fiscal se calcula de la fecha de orden y no se puede fijar a mano` (columna generada con `utoh.anio_fiscal(fecha_orden)`).
    - `Art. 70: equipo usado con gas del apartado 1 se rechaza`: el mensaje del error contiene `Art. 70`. Equipo usado con gas del apartado 2 o con `gas_texto` libre sí entra.
    - `los datos de la solicitud no cambian después de insertarse` (Review Focus 4): `update … set cantidad = 1` rechaza en cualquier estado.
    - `transiciones`: se permiten `pendiente → aprobada|rechazada|cancelada` y `aprobada → anulada`, y nada más. `anulada → aprobada` rechaza.
    - `aprobar exige pcg/tco2 en apartado 1 si la sustancia tiene PCG, folio UTOH y código de autorización; anular exige motivo` (CHECK por estado).
  - **Saldo (`bd-saldo.test.ts`)**, con cuota de 500 TM de R-22 (PCG 1810):
    - aprobada 120 y pendiente 50 → `usado_tm=120, pendiente_tm=50, restante_tm=380, disponible_tm=330`.
    - `usado_tco2 = 217200.00` y `disponible_tco2 = (500−170)·1810 = 597300.00`.
    - `limite_tco2` manual de 900000 se usa en lugar de `500·1810`.
    - sin PCG: las columnas tco2 vienen `null`.
    - `p_excluir` quita esa importación de la suma.
    - las `rechazada`, `cancelada` y `anulada` no cuentan.
    - sin cuota: se devuelve una fila con `cuota_id null` y límites 0, igual que `getQuotaBalance`.

- [ ] **Step 2: Correr y ver que fallan.**

- [ ] **Step 3: Escribir la migración.** Columnas de `importaciones`:
  - `folio_solicitud text unique check (~ '^SOL-IMP-\d{4}-M[123]-\d{6}$')`, `folio_utoh text unique`, `codigo_autorizacion text unique`.
  - `empresa_id`, `apartado text check in ('1','2','3')`, `sustancia_id`, `fraccion`, `cantidad numeric(14,2)`.
  - `fecha_orden date`, `fecha_llegada date`, `anio_fiscal int generated always as (utoh.anio_fiscal(fecha_orden)) stored`.
  - `descripcion text check (char_length <= 200)`.
  - Apartado 3: `estado_equipo text check in ('nuevo','usado')`, `tipo_articulo check in ('equipo','parte')`, `marca` y `origen` (≤ 100), `gas_sustancia_id uuid references sustancias`, `gas_texto text (≤ 100)` y `carga_gas_kg numeric check (> 0 and <= 10000)`. CHECK: en apartado 3 los cuatro primeros son obligatorios y hay exactamente uno de `gas_sustancia_id` / `gas_texto`. En apartados 1 y 2 todos son nulos.
  - `pcg_aplicado numeric`, `tco2 numeric(14,2)`, `vigencia date`.
  - `estado text check in ('pendiente','aprobada','rechazada','cancelada','anulada')`, `creada_en`, `resuelta_en`, `resuelta_por`, `anulada_en`, `anulada_por`, `motivo_anulacion`.
  - El disparador `before update` compara `OLD` y `NEW` en las columnas de datos (de `empresa_id` a `carga_gas_kg`) y valida la tabla de transiciones. Se escribe con `IS DISTINCT FROM` columna por columna.
  - El disparador del Art. 70 (`before insert`) usa este texto exacto: `No se puede solicitar un equipo o parte usado con <nombre>, un gas sujeto a cuota. Art. 70 del Acuerdo 006-2012 y la prohibición de importar equipos usados con gases sujetos a cuota.`, con `errcode = 'check_violation'`.
  - `saldo_cuota` redondea a 2 decimales con `round(x, 2)`. El límite tco2 es el manual si existe; si no, `limite_tm × pcg`, o `null` si no hay PCG. Las columnas tco2 son `null` si no hay límite tco2 o no hay PCG, igual que `getQuotaBalance` en `js/core/tco2.js`.
  - Permisos: `select, insert, update` a `utoh_app` y `select` a `utoh_lectura`. `execute` de `saldo_cuota` a ambos.

- [ ] **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega solicitudes de registro, importaciones y saldo de cuota`.

---

### Task 6: Migración 0003 — bitácora, resoluciones y bajas a prueba de alteraciones

**Files:**
- Create: `backend/src/db/migraciones/0003_bitacora_y_resoluciones.sql`, `backend/src/cripto/canonico.ts`
- Modify: `backend/src/db/tipos.ts`
- Test: `backend/test/bd-cadena.test.ts`, `backend/test/canonico.test.ts`

**Interfaces:**
- Produces las tablas `utoh.bitacora`, `utoh.resoluciones` y `utoh.bajas`, cada una con:
  - `n bigint generated always as identity unique`, el orden de la cadena;
  - `hash_anterior bytea not null` (32 bytes en cero para la primera);
  - `hash bytea not null`.
- Produces `utoh.ultimo_hash(p_tabla text) returns bytea`: toma `pg_advisory_xact_lock(hashtext('utoh.cadena.' || p_tabla))` y devuelve el hash guardado en `utoh.cadena_cabeza` para esa tabla (32 bytes en cero si está vacía). Es `security definer`. La API de la Etapa 2 la llama antes de firmar una resolución, porque la firma incluye `hash_anterior`.
- Produces `utoh.verificar_cadena(p_tabla text) returns table(n bigint, id uuid, problema text)`: devuelve vacío si la cadena está íntegra, o las filas rotas en orden. `problema` vale `'hash_anterior'` o `'contenido'`.
- Produces `canonico(valor: unknown): string`: JSON con llaves ordenadas en todos los niveles, sin espacios, que rechaza `undefined`, funciones y números no finitos. Lo usa el firmador (Task 7).

- [ ] **Step 1: Escribir pruebas**
  - `canonico.test.ts`: llaves ordenadas en objetos anidados; `canonico({b:1,a:[{d:1,c:2}]}) === '{"a":[{"c":2,"d":1}],"b":1}'`; `NaN` y `undefined` lanzan error.
  - `bd-cadena.test.ts`, para cada tabla de las tres (`describe.each`):
    - `UPDATE rechazado como utoh_app` (código `42501`, porque no tiene el permiso);
    - `UPDATE rechazado como utoh_dueno` (Review Focus 3; hacerlo dentro de una transacción con contexto `sistema` vía `set_config`, para que la prueba siga siendo válida cuando la Task 8 active la RLS forzada, que también aplica al dueño; mensaje del disparador `solo se permite agregar`);
    - `DELETE rechazado como dueño`;
    - `TRUNCATE rechazado como dueño`;
    - `el hash lo calcula la base`: insertar con `hash` inventado lo reemplaza por el bueno;
    - `hash_anterior enviado que no coincide con el último se rechaza`;
    - `tres inserciones encadenan`: la fila 2 tiene `hash_anterior` igual al `hash` de la fila 1;
    - `verificar_cadena vacío en cadena íntegra`;
    - `alterar una fila como superusuario se detecta en esa posición`: con `set session_replication_role = replica`, un `update` del `detalle` de la fila 2 hace que `verificar_cadena` devuelva `n=2, problema='contenido'`;
    - `inserciones concurrentes quedan en una sola cadena`: 10 inserciones paralelas y luego `verificar_cadena` vacío.

- [ ] **Step 2: Correr y ver que fallan.**

- [ ] **Step 3: Escribir la migración**
  - Columnas de `bitacora`:
    - `id uuid`, `n`, `creada_en timestamptz default now()` (la hora la pone el servidor);
    - `usuario_id`, `usuario_etiqueta text`, `empresa_id`, `apartado text null check in ('1','2','3')`;
    - `tipo text check in ('registro','solicitud','resolucion','cancelacion','vencimiento','baja','reactivacion','cuota','asignacion','edicion','sesion','seguridad','general')`;
    - `accion text not null`, `detalle jsonb`, `id_peticion text`, `ip_hmac text`, `hash_anterior`, `hash`.
  - Columnas de `resoluciones` (spec §6.1):
    - `tipo_objeto check in ('registro','importacion','empresa')`, `objeto_id`, `folio`;
    - `decision check in ('aprobada','rechazada','anulada','baja','reactivacion')`, `motivo text not null check (char_length(btrim(motivo)) > 0)`;
    - `usuario_id`, `empresa_id`, `apartado`, `creada_en`;
    - `firma bytea not null`, `id_llave text not null`, `codigo_corto text unique check (~ '^FD-[0-9A-F]{4}(-[0-9A-F]{4}){3}$')`, `confirmado_mfa_en timestamptz not null`.
  - Columnas de `bajas`: `tipo_objeto check in ('empresa','sustancia','cuota','asignacion')`, `objeto_id`, `accion check in ('baja','reactivacion')`, `motivo not null`, `usuario_id`, `empresa_id`, `apartado`, `creada_en`.
  - **Cabeza de la cadena** (necesaria porque la Task 8 activa RLS forzada, y un disparador que leyera "la última fila" de la tabla solo vería las filas visibles para quien inserta y calcularía un `hash_anterior` equivocado):
    - tabla `utoh.cadena_cabeza(tabla text primary key, n bigint not null, hash bytea not null)`, sin RLS y sin ningún grant para `utoh_app` ni `utoh_lectura`;
    - la función del disparador es `security definer` (dueño `utoh_dueno`, `set search_path = utoh, pg_temp`). Lee y actualiza `cadena_cabeza`, nunca la tabla encadenada.
  - Un disparador `before insert` por tabla:
    1. Toma el candado de la tabla y lee el último hash.
    2. Si `NEW.hash_anterior` viene y no coincide, lanza error. Si no viene, lo llena.
    3. Calcula `NEW.hash = sha256(hash_anterior || convert_to(utoh.contenido_canonico(NEW)::text, 'UTF8'))`. `contenido_canonico` es `to_jsonb(NEW) - 'hash' - 'hash_anterior' - 'n'`; `jsonb::text` ya ordena las llaves de forma estable.
  - `before update or delete … for each row` y `before truncate … for each statement`, que lanzan `solo se permite agregar a <tabla>`.
  - `verificar_cadena` recorre por `n`, recalcula y compara. Al final compara el hash de la última fila con `cadena_cabeza` (`problema = 'cabeza'` si no coinciden, lo que delata filas borradas al final). `p_tabla` se valida contra la lista de las tres tablas; se usa `format('%I')` y nunca concatenación.
  - Permisos: solo `select, insert` a `utoh_app` y `select` a `utoh_lectura`. `execute` de `ultimo_hash` a `utoh_app`; `execute` de `verificar_cadena` a `utoh_app` y `utoh_lectura`.

- [ ] **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega la bitácora, las resoluciones y las bajas encadenadas que solo se agregan`.

---

### Task 7: Cifrado por columna, firmador local y generación de llaves

**Files:**
- Create: `backend/src/cripto/cifrado.ts`, `backend/src/firma/firmador.ts`, `backend/src/firma/local.ts`, `backend/scripts/generar-llaves.ts`
- Test: `backend/test/cifrado.test.ts`, `backend/test/firma.test.ts`

**Interfaces:**
- Consumes: `canonico` (Task 6).
- Produces `crearCifrador(llave: Buffer): Cifrador`, con `Cifrador = { cifrar(texto: string, contexto: string): string; descifrar(cifrado: string, contexto: string): string }`.
  - Formato: `v1.<iv b64url>.<tag b64url>.<datos b64url>`, AES-256-GCM con IV aleatorio de 12 bytes.
  - `contexto` es el AAD: `'<tabla>.<columna>.<id>'`. Así un valor copiado a otra fila o a otra columna no se descifra.
- Produces `interface Firmador { idLlave(): string; llavePublicaPem(): string; firmar(datos: Uint8Array): Promise<Buffer> }`, con firma ECDSA P-256 SHA-256 en DER, el mismo formato que devuelve KMS.
- Produces `verificarFirma(datos: Uint8Array, firma: Buffer, pemPublica: string): boolean`.
- Produces `codigoCorto(hash: Buffer): string`, que da `FD-XXXX-XXXX-XXXX-XXXX` con los primeros 8 bytes del hash en hex mayúsculas.
- Produces `crearFirmadorLocal(pemPrivada: string): Firmador`. `idLlave` = `local:` + los primeros 16 hex del SHA-256 del SPKI DER.
- Produces `npm run llaves:generar`:
  - crea `backend/secretos/llave-datos.bin` (32 bytes aleatorios), `firma-privada.pem` (PKCS#8) y `firma-publica.pem`;
  - aplica `chmod 600` donde el sistema lo permita;
  - **se niega a sobrescribir** si ya existen y se niega con `ENTORNO=produccion`, donde las llaves vienen de KMS.

- [ ] **Step 1: Escribir pruebas**
  - `cifrado.test.ts`:
    - ida y vuelta con acentos y emojis;
    - mismo texto cifrado dos veces da resultados distintos;
    - descifrar con otro `contexto` lanza error;
    - cambiar un byte de `datos` lanza error;
    - llave de 31 bytes lanza error al crear;
    - prefijo `v2.` lanza "versión no soportada";
    - el texto cifrado no contiene el claro.
  - `firma.test.ts`:
    - firmar y verificar con la pública es `true`;
    - un byte cambiado en los datos da `false`;
    - `idLlave` es estable para la misma llave;
    - `codigoCorto` cumple la regex del CHECK de Task 6;
    - una llave RSA en `crearFirmadorLocal` lanza "se requiere P-256";
    - `generar-llaves` en un directorio temporal crea los 3 archivos y la segunda corrida termina con código ≠ 0 sin cambiarlos. Llamar a la función exportada `generarLlaves(dir, entorno)`, no al proceso.

- [ ] **Step 2: Correr y ver que fallan.**

- [ ] **Step 3: Implementar con `node:crypto`**: `createCipheriv('aes-256-gcm')`, `sign('sha256', datos, { key, dsaEncoding: 'der' })` y `generateKeyPairSync('ec', { namedCurve: 'P-256' })`. Sin dependencias nuevas.

- [ ] **Step 4: Correr.** Expected: PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Agrega el cifrado por columna y el firmador local`. Verificar que `git status` no muestra `secretos/`.

---

### Task 8: Migración 0004 — seguridad por fila y acceso al segundo factor

**Files:**
- Create: `backend/src/db/migraciones/0004_seguridad_por_fila.sql`
- Test: `backend/test/bd-rls.test.ts`

**Interfaces:**
- Consumes: `conContexto` (Task 3) y todas las tablas.
- Produces funciones de contexto `utoh.ctx_usuario() uuid`, `utoh.ctx_rol() text`, `utoh.ctx_empresa() uuid` y `utoh.ctx_apartado() text` (`stable`, con `nullif(current_setting('utoh.x', true), '')`).
- Produces funciones `security definer` (dueño `utoh_dueno`, `set search_path = utoh, pg_temp`, `execute` solo para `utoh_app`):
  - `utoh.usuario_para_login(p_usuario citext) returns table(id, hash_contrasena, rol, empresa_id, activo, requiere_mfa, debe_cambiar_contrasena)`. Hace falta antes de que exista contexto.
  - `utoh.totp_obtener(p_usuario uuid) returns table(secreto_cifrado text, ultimo_paso bigint)`.
  - `utoh.totp_guardar(p_usuario uuid, p_secreto_cifrado text)`.
  - `utoh.totp_marcar_paso(p_usuario uuid, p_paso bigint) returns boolean`: devuelve `false` si `p_paso <= ultimo_paso`, para no reusar el código.
- **Nota para el spec:** §6.4 dice que `mfa_totp` se accede "con un rol aparte". Se implementa con funciones `security definer` sobre una tabla sin permisos para `utoh_app`. Da el mismo aislamiento sin un segundo pool de conexiones. Actualizar esa línea del spec en este task.

- [ ] **Step 1: Escribir pruebas** (como `utoh_app` vía `conContexto`, con dos empresas A y B, apartados 1 y 2 y filas en cada tabla):
  - **Sin contexto:** `select count(*)` de cada tabla con RLS da 0, y un `insert` en `importaciones` falla.
  - **Rol desconocido:** `rol='otro'` no ve nada. Se fija con `set_config` crudo, porque `conContexto` lo rechazaría.
  - **Empresa A:**
    - en `empresas` ve solo la suya; en `usuarios`, solo el suyo;
    - en `importaciones`, `solicitudes_registro`, `cuotas`, `asignaciones`, `resoluciones`, `bajas` y `bitacora`, solo filas de A;
    - insertar una importación con `empresa_id = B` falla por `WITH CHECK`;
    - actualizar una fila de B afecta 0 filas.
  - **admin1:**
    - ve todas las empresas;
    - en `usuarios`, 0 filas;
    - en importaciones, cuotas, resoluciones y bajas, solo apartado 1;
    - en bitácora, solo apartado 1 y **no** las de `apartado is null`.
  - **jefe y ing:** ven todo. `ing` no puede insertar en `importaciones`, `solicitudes_registro` ni `resoluciones`, ni actualizarlas.
  - **`mfa_totp`:** `select` directo como `utoh_app` da `42501` con cualquier rol. `totp_guardar`, `totp_obtener` y `totp_marcar_paso(…, 5)` dan `true`, y luego `totp_marcar_paso(…, 5)` da `false`.
  - **Login:** `usuario_para_login('JEFE')` encuentra a `jefe`; con un usuario inexistente devuelve 0 filas.
  - **`utoh_lectura`:** no puede ejecutar `usuario_para_login` (`42501`).
  - **`saldo_cuota`:** como empresa B, sobre una cuota de A, devuelve `cuota_id null`, porque la RLS aplica dentro de la función.
  - **Catálogo común:** `sustancias`, `anios_fiscales` y `consecutivos` se leen con cualquier rol válido.

- [ ] **Step 2: Correr y ver que fallan.**

- [ ] **Step 3: Escribir la migración**
  - `alter table … enable row level security; alter table … force row level security;` en `empresas`, `usuarios`, `mfa_totp`, `solicitudes_registro`, `importaciones`, `cuotas`, `asignaciones`, `resoluciones`, `bajas` y `bitacora`.
  - Políticas `to utoh_app, utoh_lectura` según la tabla de §6.4 del spec:
    - `jefe`, `ing` y `sistema` ven todo.
    - `empresa` ve `empresa_id = ctx_empresa()`; en `empresas`, `id = ctx_empresa()`; en `usuarios`, `id = ctx_usuario()`.
    - `admin1/2/3` ven `apartado = ctx_apartado()`; en `empresas`, todas; en `cuotas`, solo `admin1`, porque las cuotas son del apartado 1 (spec §6.4: "las de su apartado").
    - `verificar_cadena` lanza `verificar_cadena requiere rol jefe, ing o sistema` con cualquier otro contexto, porque con RLS solo verían parte de la cadena. Agregar esa guarda en esta migración y una prueba: como `admin1`, la llamada lanza ese mensaje.
    - Separar `for select` de `for insert/update`: `ing` solo tiene `select`; `empresa` puede `insert` en `importaciones` y `solicitudes_registro` solo con su empresa; `admin*` no inserta solicitudes.
  - `mfa_totp`: RLS sin políticas y sin grants (ya en Task 4). Funciones `security definer` como arriba.
  - `utoh_dueno` también queda sujeto a RLS por el `FORCE`. Las semillas (Task 9) usan contexto `sistema`.

- [ ] **Step 4: Correr** `npm test` completo: las pruebas de las Tasks 4 a 6 ya usan contexto `sistema` y deben seguir pasando con la RLS activa. Expected: todo PASS.

- [ ] **Step 5: Punto de corte.** Mensaje: `Aísla los datos por empresa y apartado con seguridad por fila`.

---

### Task 9: Semillas de catálogo y de demostración

**Files:**
- Create: `backend/scripts/extraer-catalogo.mjs`, `backend/src/db/semillas/catalogo.json`, `backend/src/db/semillas/sembrar.ts`
- Test: `backend/test/semillas.test.ts`

**Interfaces:**
- Consumes: `conContexto`, `crearCifrador` y `cargarConfig`.
- Produces `sembrarCatalogo(db): Promise<{ insertadas: number }>`, idempotente (`on conflict do nothing` por apartado+nombre).
- Produces `sembrarDemo(db, cifrador, entorno): Promise<void>`. Lanza `'Las semillas de demostración no se permiten en producción'` si `entorno === 'produccion'`, **antes** de abrir conexión.
- Produces los CLI `npm run semillas:catalogo` y `npm run semillas:demo`.

- [ ] **Step 1: `extraer-catalogo.mjs`.** Carga `../js/data/substances-catalog.js` y `../js/data/pcg-honduras.js` con `node:vm`, en un contexto con un objeto `window` vacío. Une el PCG por id y escribe `catalogo.json` como un arreglo `{ nombre, fraccion, apartado, pcg, pcg_confirmado, pcg_nota, refrigerante, tipo }`. Correrlo una vez y versionar el JSON. El script deja dicho en su encabezado que solo se usa para regenerar.

- [ ] **Step 2: Escribir pruebas**
  - `sembrarCatalogo dos veces deja el mismo número de sustancias`, igual al largo del JSON.
  - `R-22 queda con pcg 1810 y apartado 1`.
  - `las sustancias con PCG pendiente quedan con pcg_confirmado=false`.
  - `sembrarDemo rechaza produccion sin conectarse` (Review Focus 5): se le pasa un `db` cuyo método `transaction` lanza si se llama, y se espera el mensaje exacto.
  - `sembrarDemo crea las 3 empresas, 8 usuarios, 3 cuotas de 2026, 3 asignaciones (EcoGas 2, ClimaCorp 1) y las 4 importaciones de demostración aprobadas`.
  - `los datos sensibles quedan cifrados`: `telefono_cifrado` empieza con `v1.` y no contiene `2550-1001`, y se descifra con el contexto `empresas.telefono.<id>`.
  - `sembrarDemo dos veces no duplica`.
  - `deja una entrada de bitácora tipo general` y `verificar_cadena('bitacora')` vacío.

- [ ] **Step 3: Correr y ver que fallan.**

- [ ] **Step 4: Implementar `sembrarDemo`** con los datos de `js/data/demo-data.js` y los usuarios de `README.md` (jefe, admin.cuota, admin.sincuota, admin.equipos, ing.sistemas, friomax.sa, ecogas.honduras, climacorp.equipos.sa):
  - **Contraseña demo:** `Demo2026!UTOH`. La del frontend (`Demo2026!`) no cumple el mínimo de 12. Se toma de la variable `DEMO_CONTRASENA`, que es obligatoria para este comando y no tiene default.
  - **Hash:** la Etapa 1 no trae Argon2. El hash se calcula con `@node-rs/argon2` (m = 19456 KiB, t = 2, p = 1), instalado aquí con `--save-exact`, porque la Etapa 2 lo usará igual.
  - **Usuarios del personal:** `requiere_mfa = true` y `debe_cambiar_contrasena = false` en demo.
  - **Registro y folios:** las solicitudes de registro aprobadas para cada apartado de cada empresa usan folios de `siguiente_numero`.
  - **Contexto:** todo en una transacción con contexto `sistema`.

- [ ] **Step 5: Correr.** Expected: PASS.

- [ ] **Step 6: Punto de corte.** Mensaje: `Agrega las semillas del catálogo oficial y de la demostración`.

---

### Task 10: Herramientas de seguridad y cierre de la etapa

**Files:**
- Create: `backend/scripts/seguridad.mjs`, `backend/.semgrepignore`, `backend/.gitleaks.toml` (solo si hace falta excluir `catalogo.json` o `.env.example` de falsos positivos)
- Modify: `backend/eslint.config.js`, `backend/README.md`

**Interfaces:**
- Produces `npm run seguridad`, que termina con código ≠ 0 si cualquier paso falla e imprime un resumen por paso.

- [ ] **Step 1: ESLint**: `typescript-eslint` recomendado con tipos, `eslint-plugin-security` recomendado y `no-console` como error en `src/`. Permitido en `scripts/`.

- [ ] **Step 2: `seguridad.mjs`** corre en orden y sin abortar al primero:
  1. `npm audit --omit=dev --audit-level=moderate`
  2. `docker run --rm -v <repo>:/repo zricethezav/gitleaks:<versión fija> detect --source /repo --no-banner --redact`, sobre **todo el repo** y su historial.
  3. `docker run --rm -v <backend>:/src semgrep/semgrep:<versión fija> semgrep scan --config p/typescript --config p/nodejs --config p/secrets --error --metrics=off`
  4. `npx eslint .`
  5. `npx tsc --noEmit`

  Las versiones de imagen se fijan por etiqueta exacta, nunca `latest`.

- [ ] **Step 3: Correr**

Run: `npm run seguridad`
Expected: los 5 pasos en verde. Si gitleaks encuentra algo en el historial del frontend, **no se reescribe el historial**: se reporta a Julián.

- [ ] **Step 4: Verificación completa**

Run: `docker compose down -v && docker compose up -d --wait && npm ci && npm run llaves:generar && npm run migrar && npm run semillas:catalogo && npm run semillas:demo && npm test && npm run seguridad`
Expected: todo pasa desde cero. `git status` no muestra `.env`, `secretos/` ni `node_modules/`.

- [ ] **Step 5: README del backend**: sección "Qué protege cada pieza", con una línea por cada una: RLS, disparadores de solo agregar, cadena de hash, cifrado por columna, roles de base y configuración que falla cerrado. También cómo correr `verificar_cadena`.

- [ ] **Step 6: Punto de corte.** Mensaje: `Agrega las revisiones de seguridad del backend`.

---

## Queda para la Etapa 2 (no es hueco de este plan)

Del spec §11, estas pruebas dependen de la API y van con ella:
- las dos aprobaciones simultáneas que no rebasan la cuota (la base ya bloquea la fila de la cuota y rechaza lo que la rebase; la prueba concurrente de punta a punta va con el servicio de importaciones);
- la matriz rol × ruta;
- el límite de intentos;
- las respuestas sin campos fuera de esquema.

También van ahí las sesiones en Redis, Argon2 en el login, TOTP, el comando `usuario:crear` y la tarea de vencimientos. Esta etapa deja lista la base que los sostiene: `usuario_para_login`, las funciones `totp_*`, `ultimo_hash`, `saldo_cuota` y `siguiente_numero`.

El registro público de empresas (sin sesión) necesitará un contexto acotado propio (por ejemplo `registro`) que solo permita dar de alta la empresa, su usuario y su solicitud: hoy esas altas solo las hace `sistema`, que la API no puede usar (la base solo lo reconoce con la conexión `utoh_sistema` o el dueño). Se diseña en la Etapa 2.
