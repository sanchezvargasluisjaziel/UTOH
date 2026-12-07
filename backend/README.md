# Backend de UTOH

API en Node 22 con TypeScript, PostgreSQL 17 y Redis 7.

## Requisitos

- Node 22 o superior y npm
- Docker Desktop con `docker compose`

## Puesta en marcha

```bash
cp .env.example .env          # edita todas las contraseñas con valores largos y aleatorios
docker compose up -d --wait   # Postgres en 127.0.0.1:5433 y Redis en 127.0.0.1:6380
npm ci
npm run llaves:generar
npm run migrar
npm run semillas:catalogo
DEMO_CONTRASENA='<mínimo 12 caracteres>' npm run semillas:demo
npm test
```

Postgres y Redis solo se publican en `127.0.0.1` y siempre piden contraseña.

## Cambiar contraseñas

Los scripts de `docker/postgres` (`/docker-entrypoint-initdb.d`) solo corren cuando el volumen está vacío. Si cambias contraseñas en `.env` después del primer arranque, ejecuta `docker compose down -v` y vuelve a levantar. Esto borra los datos locales de Postgres.

## Aviso de seguridad

Nunca se sube `.env` ni la carpeta `secretos/` al repositorio, que es público. Ambos están en `.gitignore`.

## Qué protege cada pieza

- **RLS (seguridad por fila):** cada tabla filtra por el rol, la empresa y el apartado que la API fija en la transacción. Si una ruta de la API olvida revisar permisos, la base igual no devuelve filas de otra empresa; pero el aislamiento depende del contexto que fija la API (spec §6.4): una API comprometida podría declararse otra empresa o el jefe.
- **Disparadores de solo agregar:** `bitacora`, `resoluciones` y `bajas` rechazan `UPDATE`, `DELETE` y `TRUNCATE`, también del dueño de las tablas. El dueño (o un superusuario) puede deshabilitar esos disparadores; por eso existe la cadena de hash, que delata la alteración, y el ancla externa diaria (WORM) de la etapa de despliegue, que detecta incluso una cadena reescrita completa.
- **Cadena de hash:** cada fila de esas tablas guarda el hash de la anterior, y una función revisa que la cadena siga completa (ver más abajo). El orden lo fija un candado sobre la fila de la cabeza de cada cadena, que solo alcanzan funciones internas: nadie de fuera puede frenar las inserciones.
- **Cuota en la base:** aunque la API se equivoque, la base rechaza solicitar más de lo disponible (aprobado más pendiente), aprobar por encima del límite y bajar una cuota de lo ya aprobado más lo pendiente.
- **Cifrado por columna:** los datos sensibles de las empresas se guardan cifrados, ligados a su tabla, columna y fila, y la llave vive fuera de la base.
- **Roles de base:** `utoh_dueno` crea el esquema, `utoh_app` (la API) nunca es dueño y no puede borrar, `utoh_lectura` solo consulta y `utoh_sistema` es la conexión de los scripts de línea de comandos (mismos permisos que `utoh_app`, sin borrar, nunca dueño).
- **Configuración que falla cerrado:** si falta una variable o un valor no es válido, el proceso termina; `ENTORNO` es obligatoria y nada relaja la seguridad por defecto.

## Frontera de confianza: el contexto `sistema`

Los ajustes `utoh.*` que fijan el contexto los puede fijar cualquier conexión. Por eso la API (`utoh_app`) **sí** puede declararse `jefe` o `empresa`: es un riesgo aceptado en el spec §6.4, que se mitiga con la autenticación de la API, la confirmación con TOTP al firmar y la bitácora. Lo que la API **nunca** puede es declararse `sistema`: la base solo reconoce ese rol cuando la conexión entró como `utoh_sistema` (scripts de línea de comandos, por ejemplo crear o recuperar al jefe) o `utoh_dueno` (migraciones y semillas). Con cualquier otra conexión, `sistema` cuenta como sin rol y no ve ni escribe nada.

`DATABASE_URL_SISTEMA` y `DATABASE_URL_DUENO` nunca van en el entorno de la API, y la configuración de la API (`cargarConfigApi`) no las lee aunque estén.

El registro público de empresas (sin sesión) necesitará en la Etapa 2 un contexto acotado propio (por ejemplo `registro`); hoy esas altas solo las hace `sistema`.

## Verificar la cadena de hash

`utoh.verificar_cadena(tabla)` recorre la cadena de `bitacora`, `resoluciones` o `bajas` y devuelve una fila por cada problema (`n`, `id` y `problema`: `hash_anterior`, `contenido` o `cabeza`). Sin filas significa que la cadena está íntegra.

Solo la pueden ejecutar los roles de base `utoh_app`, `utoh_sistema` y `utoh_lectura`, y además exige que la transacción tenga contexto `jefe`, `ing` o `sistema` (este último solo con `utoh_sistema`); con otro contexto falla con `insufficient_privilege`. Ejemplo con `psql` dentro del contenedor, como `utoh_lectura` con contexto `ing`:

```bash
docker compose exec -T postgres psql -U utoh_lectura -d utoh <<'SQL'
begin;
select set_config('utoh.rol', 'ing', true);
select * from utoh.verificar_cadena('bitacora');
commit;
SQL
```

## Revisiones de seguridad

`npm run seguridad` corre, sin detenerse en el primer fallo, `npm audit`, gitleaks (el historial del repositorio y, aparte, el árbol de trabajo con lo que aún no se confirma, sin los archivos que git ignora como `.env` y `secretos/`), semgrep, ESLint y `tsc`. Los contenedores montan el código de solo lectura y gitleaks corre sin red. Termina con código distinto de 0 si algún paso falla. Necesita Docker para gitleaks y semgrep; las imágenes están fijadas por etiqueta y huella.

## Semillas de demostración

`npm run semillas:demo` exige `DEMO_CONTRASENA` (mínimo 12 caracteres, sin valor por defecto). Se niega a correr con `ENTORNO=produccion`, pero esa protección depende solo de la variable `ENTORNO`, no de la base a la que apunte `DATABASE_URL_DUENO`: nunca la apuntes a una base real.
