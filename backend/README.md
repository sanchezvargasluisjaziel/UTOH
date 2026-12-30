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

## Arrancar la API

La API y el script `usuario:crear` **no cargan `.env`**: leen las variables del entorno del proceso y se niegan a arrancar si falta alguna. En desarrollo, pásale el archivo a Node:

```bash
node --env-file=.env --import tsx src/servidor.ts      # equivale a npm run iniciar con las variables ya exportadas
```

o exporta antes las variables (`ENTORNO`, `DATABASE_URL_APP`, `REDIS_URL`, `LLAVE_DATOS_ARCHIVO`, `LLAVE_FIRMA_ARCHIVO`, `HMAC_IP_SECRETO`, `ORIGENES_PERMITIDOS`) y corre `npm run iniciar`. Antes hacen falta las llaves (`npm run llaves:generar`), las migraciones y las semillas del catálogo. El documento OpenAPI sale en `GET /api/v1/openapi.json`. Escucha en `127.0.0.1:3000`; `HOST` y `PUERTO` lo cambian (en un contenedor suele hacer falta `HOST=0.0.0.0`).

## Crear el primer jefe

Solo lo hace quien tiene acceso al servidor y a la base: el script se conecta como `utoh_sistema` (necesita `ENTORNO`, `DATABASE_URL_SISTEMA` y `REDIS_URL`). Imprime una contraseña temporal una sola vez.

```bash
node --env-file=.env --import tsx scripts/usuario-crear.ts --rol jefe --usuario <usuario> [--correo <correo>]
node --env-file=.env --import tsx scripts/usuario-crear.ts --recuperar <usuario>
```

(`npm run usuario:crear -- --rol jefe --usuario <usuario>` sirve si las variables ya están exportadas.) Al entrar por primera vez, el jefe cambia la contraseña e inscribe su segundo factor.

## Relevo del jefe o de un administrador

Las cuentas del personal (jefe, administradores e Ing. en Sistemas) solo se crean por consola, con el mismo script: ni el jefe ni el Ing. en Sistemas dan de alta cuentas desde la pantalla. Cuando el jefe o un administrador deja su puesto, quien administra el servidor:

1. Crea la cuenta de la persona nueva con su rol: `npm run usuario:crear -- --rol jefe --usuario <usuario_nuevo> [--correo <correo>]` (o `--rol admin1`, `admin2`, `admin3`, `ing`).
2. Le entrega en persona la contraseña temporal que imprime el script (se muestra una sola vez). Al entrar, la persona cambia la contraseña e inscribe su segundo factor.
3. Cierra el acceso de la cuenta saliente con `npm run usuario:crear -- --recuperar <usuario_saliente>` y **no entrega** esa contraseña temporal: cambia la contraseña, borra el segundo factor y cierra sus sesiones, así que nadie puede volver a entrar con ella. Limpia la terminal o su historial después de ejecutar `--recuperar` (la contraseña temporal queda impresa).

La cuenta saliente no se borra: sus firmas, resoluciones y movimientos de la bitácora siguen a su nombre. El script deja cada alta y cada recuperación en la bitácora como evento de seguridad. Si quien se va es un administrador o el Ing. en Sistemas, el jefe también puede restablecerle el acceso desde Herramientas, pero el alta de la persona nueva siempre es por consola.

## Rutas

Todas bajo `/api/v1`. "Cap." es lo que revisa la ruta antes de entrar al servicio: `pública`, `sesión` (sesión completa; el permiso fino lo aplica el servicio o la seguridad por fila de la base), una capacidad de `can()` o los estados de sesión admitidos en `/auth`. "TOTP" indica que la ruta pide el segundo factor al firmar: se manda `codigoTotp` en el cuerpo o se sirve la ventana de 5 minutos que abre `POST /auth/confirmar`.

| Método y ruta | Cap. | TOTP |
|---|---|---|
| `GET /salud`, `GET /openapi.json`, `GET /config/cliente`, `GET /llave-publica` | pública | |
| `GET /verificar/:codigo` | pública (30 por minuto por IP, sin caché) | |
| `POST /auth/entrar` | pública (límite de intentos) | |
| `POST /auth/totp` | sesión `falta_totp` | |
| `POST /auth/totp/inscribir`, `POST /auth/totp/activar` | sesión `inscribir_totp` o completa | |
| `POST /auth/contrasena` | sesión `cambiar_contrasena` o completa | |
| `POST /auth/confirmar` | sesión completa | abre la ventana |
| `POST /auth/salir`, `GET /auth/yo` | cualquier sesión | |
| `POST /registro` | pública (5 por IP por hora) | |
| `POST /registro/apartados`, `POST /registro/solicitudes/:id/cancelar` | sesión (empresa) | |
| `GET /registro/solicitudes` | sesión (`viewRequests` para el personal; empresa: las suyas) | |
| `POST /registro/solicitudes/:id/revisar` | `review` (admin del apartado; de otro, 404) | sí |
| `POST /registro/solicitudes/:id/resolver` | `decide` (jefe) | sí |
| `GET /importaciones` | sesión (`viewModule` o `viewRequests` para el personal; empresa: las suyas) | |
| `POST /importaciones` | `requestImport` | |
| `POST /importaciones/:id/adjuntos` | sesión (empresa dueña, solicitud pendiente) | |
| `GET /importaciones/:id/adjuntos/:adjuntoId` | sesión (jefe, empresa dueña o admin del apartado; para los demás, 404) | |
| `POST /importaciones/:id/cancelar` | sesión (empresa dueña) | |
| `POST /importaciones/:id/revisar` | `review` (admin del apartado; de otro, 404) | sí |
| `POST /importaciones/:id/resolver` | `decide` (jefe) | sí |
| `POST /importaciones/:id/anular` | `annul` (jefe) | sí |
| `GET /cuotas`, `GET /asignaciones`, `GET /sustancias`, `GET /anios`, `GET /empresas` | sesión (la seguridad por fila filtra) | |
| `POST /cuotas`, `PATCH /cuotas/:id`, `POST /asignaciones` | `editQuotas` | |
| `POST /sustancias`, `PATCH /sustancias/:id` | `editCatalog` | |
| `POST /sustancias/:id/confirmar-pcg` (confirma el PCG que ya tiene, sin cambiarlo; un PCG que captura otro que no sea el jefe queda por confirmar) | `decide` (jefe) | sí |
| `POST /anios` | `editYears` | |
| `PATCH /empresas/:id` | `editCompanies` | |
| `POST /bajas`, `POST /reactivaciones` | sesión; el servicio revisa según el tipo | solo para empresas |
| `GET /historial/empresas/:id` | sesión (personal con `viewModule` o la empresa dueña) | |
| `GET /bitacora` | `viewAudit` | |
| `GET /exportar/:tipo` | `export` (Excel) | |
| `POST /herramientas/cadenas/verificar` | `techTools` | |
| `GET /herramientas/usuarios` | sesión; el servicio aplica la matriz (ing y jefe) | |
| `POST /herramientas/usuarios/:id/restablecer-contrasena`, `POST /herramientas/usuarios/:id/restablecer-totp` | sesión; el servicio aplica la matriz del spec §7 (ing y jefe) | sí |

Los dos restablecimientos piden el código del segundo factor de quien los ejecuta: primero se revisa la matriz y se bloquea al usuario objetivo, y solo después se gasta el código, así que un restablecimiento prohibido o a un usuario inexistente nunca lo quema. El del segundo factor responde `sesionesCerradas`: con `false`, Redis no respondió y las sesiones abiertas de esa persona siguen hasta que venzan; la pantalla lo avisa. La contraseña temporal sale una sola vez, con `cache-control: no-store`, y el registro de la API la redacta (`temporal`).

### Un solo apartado al registrarse

`POST /registro` (registro inicial o de una empresa `sin_registro`) acepta exactamente un apartado: con más de uno distinto responde 400 "Solo puedes solicitar un apartado al registrarte. Los demás los solicitas desde tu cuenta cuando se apruebe tu registro." (el mismo apartado repetido cuenta como uno). Los demás apartados los pide la empresa ya registrada con `POST /registro/apartados`. La regla la aplica el servicio; la función de base `registrar_empresa` sigue admitiendo varias solicitudes por propuesta.

### Formulario oficial de importación

`POST /importaciones` exige `fechaLlegada` y `formulario` (contrato en `docs/superpowers/specs/2026-12-20-formulario-importacion-design.md`). Las reglas están en `src/modulos/importaciones/formulario.ts`: responde 400 con el primer dato que falta ("Falta: Número de factura.") o que no es válido. `test/formulario.test.ts` compara sus mensajes con los de la demostración.

- **Cantidad:** en los apartados 1 y 2 debe ser la suma de los envases, calculada en centésimas de kg enteras (340.5 kg son 0.3405 TM). Las toneladas admiten 5 decimales; el TCO2eq se guarda y se compara exacto, y se redondea a 2 solo al mostrarlo.
- **Datos personales:** el nombre y el DNI de la persona autorizada se guardan cifrados en columnas aparte (migración `0017`). Los ven el jefe, la empresa dueña y el admin del apartado; los demás admins y el ing reciben `null`. No salen en la bitácora, las exportaciones ni la verificación pública.
- **Sin cambios después del alta:** la base rechaza modificar el formulario. Las importaciones anteriores al formulario, las semillas y los respaldos sin `form` devuelven `formulario: null`.

**Documentos** (migración `0018`): el archivo va como cuerpo binario, con el tipo de documento y el nombre en la consulta (`?tipo=factura&nombre=...`). PDF, JPG o PNG de hasta 5 MB, comprobados por sus primeros bytes; máximo 4 subidas a la vez por empresa y 12 en total (429); máximo 10 por solicitud y solo mientras está pendiente. La base aplica el tope y el estado con la importación bloqueada, así que dos subidas simultáneas no lo pasan. El contenido se guarda cifrado con su SHA-256 y no se puede cambiar ni borrar; ningún rol de la API lo lee con un `select`, solo con `utoh.leer_adjunto`. La lista trae los datos del documento, nunca el contenido, y a los admins de otro apartado y al ing les cambia el nombre original por uno genérico (`poder.pdf`), porque podría llevar datos personales.

### Revisión del encargado

Antes de que el jefe decida, el admin del apartado (su encargado) revisa la solicitud con `POST .../revisar` y `{ dictamen, motivo }`. `dictamen` es `recomendada` o `no_recomendada`; el motivo (hasta 500 caracteres) es obligatorio en la segunda. Diseño: `docs/superpowers/specs/2026-12-29-revision-encargado-design.md`; código en `src/modulos/revision.ts` y migración `0024`.

- **No resuelve nada.** La solicitud sigue `pendiente` y la decisión es del jefe, con o sin revisión. Si decide sin ella, la bitácora guarda además "Decidió sin la revisión del encargado…". El plazo de 5 días del registro sigue corriendo.
- **Una sola y sin cambios.** `utoh.revisiones` admite una por solicitud y rechaza `UPDATE`, `DELETE` y `TRUNCATE`. Un disparador vuelve a comprobar que quien revisa es el admin activo de ese apartado y que la solicitud sigue pendiente, y fija el nombre, la empresa, el apartado y la hora. No es una firma: no entra a la cadena de resoluciones.
- **La empresa no la ve.** Recibe `revision: null`, y sus movimientos llevan el tipo `revision`, que la seguridad por fila le oculta en su historial. Sí la ven el jefe, el admin del apartado y el ing.
- **Revisión recién llegada.** Al resolver, el cliente manda `revisionVista`. Si es `false` y ya hay una revisión, responde 409 "El encargado acaba de enviar su revisión. Léela antes de decidir.", antes de gastar el código. Sin el campo no se comprueba.
- **Documentos posteriores.** La empresa puede agregar documentos mientras la solicitud siga pendiente; la pantalla le marca al personal los que llegaron después de la revisión.
- **Respaldos.** `respaldo:importar` no importa las revisiones de la demostración: las reporta como omitidas y deja sus movimientos en la fila de la bitácora anterior sin empresa.

### Registrar de nuevo una empresa `sin_registro`

Si el RTN o el correo de `POST /registro` corresponden a una empresa `sin_registro` que ya existe, la solicitud **no modifica** la empresa ni la contraseña o el correo de su usuario. Lo propuesto (nombre, RTN, correo, representante, teléfono y dirección cifrados con los mismos contextos de la empresa, y el hash Argon2id de la contraseña elegida) se guarda en `utoh.propuestas_registro`, ligado a las solicitudes; `utoh_app` no tiene permiso de lectura sobre su columna `hash_contrasena`. La respuesta no trae el usuario existente: devuelve `usuario: null` y el mensaje "Tu solicitud quedó registrada. Al aprobarse podrás entrar con tu usuario anterior y la contraseña que acabas de elegir.". Al aprobar, en la misma transacción que la resolución firmada, se aplican los datos, el correo y la contraseña (sin obligar a cambiarla) y se cierran las sesiones del usuario; al rechazar, cancelar o vencer la última solicitud pendiente de esa propuesta, se descartan el hash y los datos cifrados. En `GET /registro/solicitudes` cada solicitud lleva `reutiliza` y, solo para el jefe y mientras la propuesta esté abierta, los bloques `anterior` y `propuesta`.

Reglas que lo protegen (migración `0009`):

- Una empresa `sin_registro` tiene a lo sumo un registro en curso. Mientras haya una propuesta abierta o una solicitud pendiente, otro `POST /registro` con su RTN o correo responde 409 "Ya hay una solicitud de registro en curso para esta empresa.". La base bloquea la empresa antes de comprobarlo, así que dos registros simultáneos no pasan los dos.
- Una propuesta solo se aplica mientras la empresa siga `sin_registro`. Al aplicarla se descartan las demás propuestas abiertas de la empresa. Aprobar una solicitud cuya propuesta ya se descartó, o cuya empresa ya tiene un registro aprobado, responde 409 "La empresa ya tiene un registro aprobado; esta solicitud trae datos distintos." y no cambia nada; esa solicitud solo puede rechazarse.
- Al aplicarla se borra el segundo factor del usuario (era del dueño anterior) y `requiere_mfa` queda en `false`, como en toda empresa. Si la empresa no tenía usuario y el nombre propuesto ya existe, se usa el sufijo `.2`, `.3`…, como al registrar.
- Dar de baja la empresa cancela sus solicitudes pendientes, deja en la bitácora un movimiento por cada una y descarta la propuesta que llevaran. Una solicitud que llega mientras se da la baja espera a que termine y se rechaza con 409 (migración `0025`). Si quedara una pendiente de antes, el jefe solo puede rechazarla.
- `solicitudes_registro.propuesta_id` no cambia nunca, y solo `registrar_empresa` lo fija al crear la solicitud.

La prueba `test/seguridad-matriz.test.ts` recorre cada ruta registrada con cada rol y falla si aparece una ruta que no esté en su tabla.

## Abrir el sistema conectado

La API sirve los archivos del frontend desde la raíz del repositorio (solo `index.html`, `verificar.html` y lo que está bajo `js/`, `css/` y `vendor/`; nunca `backend/`, `docs/`, `tests/`, `scripts/` ni `.env`). Con las variables exportadas (ver "Arrancar la API"):

```bash
npm run migrar      # la base debe estar en la migración 0029 (la última)
npm run iniciar
```

y abrir `http://localhost:3000`. El origen debe estar en `ORIGENES_PERMITIDOS`. Nunca uses `docker compose down -v`: borra los volúmenes con los datos. Los archivos del frontend salen con esta CSP: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. Las respuestas de `/api/v1/**` conservan `default-src 'none'; frame-ancestors 'none'`.

`CONFIANZA_PROXY` (por defecto `no`): dice a través de qué proxies inversos se lee la IP de `X-Forwarded-For`. Con `no`, los límites por IP usan la IP del socket. Con `si`, se confía en un proxy en el mismo equipo o en la red privada (`127.0.0.0/8`, `::1`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`). También acepta una lista de IP o CIDR separadas por coma (por ejemplo `10.0.3.0/24`), que es lo más estricto. La API toma la última dirección que agregó un proxy de confianza, nunca la que escribió el cliente al principio del encabezado. No acepta un número de saltos: Fastify no puede validar con él al proxy inmediato.

## Contrato de firma y verificación del comprobante

Lo que se firma es el UTF-8 del JSON canónico del contenido de la resolución, y el código corto del comprobante sale del SHA-256 de esos bytes. La fila guarda con qué contrato se firmó. Contrato 1 (filas anteriores a la migración 0011): `folio`, `objeto`, `decision`, `motivo`, `usuario`, `fecha` y `hash_anterior`. Contrato 2: lo anterior más `v`, `tipo_objeto`, `empresa_id`, `apartado` e `id_llave`, de modo que la firma cubre también a qué objeto, empresa y apartado se refiere y con qué llave se firmó. Los dos contratos no se modifican; un cambio de forma es un contrato nuevo. Detalle en `src/firma/contrato.ts`.

`verificar.html` (el destino del QR) pide `GET /verificar/:codigo` y `GET /llave-publica` y verifica la firma en el navegador con la llave pública; el servidor no dice "válido", el navegador lo comprueba. Distingue la parte firmada (la que la firma cubre) de los datos actuales (lo que hoy muestra el sistema, que puede haber cambiado). Limitaciones conocidas:

- Solo conoce la llave vigente. Después de una rotación de llave, los comprobantes anteriores muestran "No se puede verificar con la llave actual" (la rotación es trabajo futuro).
- Los comprobantes importados desde un respaldo muestran "Comprobante histórico": no tienen firma de este sistema.
- La verificación pública muestra el nombre de usuario de quien firmó.

## Importar el respaldo de la demostración

`npm run respaldo:importar -- <archivo.json>` carga a la base el estado JSON v2 que guarda la demostración en el navegador. Lo corre solo quien tiene acceso al servidor y a la base (se conecta como `utoh_sistema`; lee `ENTORNO`, `DATABASE_URL_SISTEMA`, `REDIS_URL` y `LLAVE_DATOS_ARCHIVO` del entorno, no carga `.env`).

**Cómo obtener el archivo.** No hay botón de descarga, a propósito. En la página de la demostración, abre la consola del navegador y ejecuta `copy(localStorage.getItem('utoh_state_v2'))`; pega el resultado en un archivo `.json`. **Ese archivo es sensible:** trae el `passwordHash` y la sal de la demostración y los datos de las empresas. Mantenlo fuera del repositorio y bórralo después de importar.

**Uso.** Primero sin `--confirmar` (simulación): analiza e imprime conteos y errores sin escribir nada. Los errores del análisis pueden nombrar empresas. Solo después de una simulación limpia, repite con `--confirmar`: importa todo en una sola transacción.

**Qué importa:**

- Años fiscales del respaldo (los que ya existen se dejan igual).
- Empresas y sus usuarios, cuotas y asignaciones, y sustancias nuevas del catálogo.
- Solicitudes de registro con su estado, motivo y fechas originales (sin quien las resolvió: no es un usuario de esta base).
- Importaciones con su folio, código de autorización y fechas originales. Todas quedan con `importada = true`. Si traen el formulario (`form`), se valida con las mismas reglas de la API y se cifran los datos de la persona autorizada; un formulario incorrecto detiene la importación con su error.
- Resoluciones firmadas en el navegador, como históricas: `importada = true`, contrato 2, sin firma, con `fecha_original` y el nombre de quien firmó (`usuario_nombre`). La verificación del comprobante las muestra como históricas.
- Una fila de bitácora `seguridad` ("Importó un respaldo JSON v2") con el resumen de lo importado, y la bitácora del navegador resumida: una fila `general` por empresa (y una sin empresa) con sus 500 entradas más recientes y cuántas quedaron fuera.

Solo este comando (contexto `sistema`) puede escribir filas históricas: desde la migración 0014, la API no puede insertar resoluciones con `importada`, `fecha_original`, un contrato distinto del 2 ni otro nombre de firmante. Las horas del navegador sin zona se leen como hora de Honduras (UTC-6, sin horario de verano).

**Qué no importa:**

- Los usuarios del personal (jefe, admins, ing) se omiten; se crean con `usuario:crear`.
- Los hashes de contraseña de la demostración nunca se usan.
- Los documentos de las importaciones: el respaldo solo trae su nombre, tipo y tamaño. El informe dice cuántos se omitieron.
- Una importación aprobada o anulada del apartado 1 conserva el PCG y el TCO2eq con los que se aprobó (`pcgAplicado` y `tco2`); si el respaldo no los trae, se calculan con el PCG de la base. Ese TCO2eq histórico no se compara con el límite vigente (migración `0026`); las toneladas sí.
- Una sustancia que ya existe en la base se reutiliza sin cambiarla; si su PCG o su baja difieren del respaldo, el comando lo avisa al terminar.
- Las bajas importadas no escriben en la cadena `utoh.bajas`: una reactivación posterior queda sin baja previa.

**Contraseñas temporales.** Cada usuario de empresa importado recibe una contraseña temporal y debe cambiarla en su primer inicio de sesión. Quedan en `secretos/importacion-<AAAA-MM-DD-HHMMSS>.csv`, escrito con modo 0600 y sin sobrescribir; la consola solo imprime la ruta. Entrega cada contraseña por un canal seguro y borra el archivo después. Si la importación falla, el CSV se borra solo.

## Pendiente para el despliegue (Etapa 4)

- [ ] Detrás del balanceador o proxy inverso, poner `CONFIANZA_PROXY` con la IP o el CIDR del balanceador (o `si` si está en el mismo equipo o en la red privada). Si se queda en `no`, todas las peticiones llegan con la IP del balanceador y los límites por IP (por ejemplo, el de `/verificar`) se comparten entre todos los usuarios: unos pocos agotan el límite de los demás.
- [ ] Si la API no responde, el frontend muestra "No se pudo conectar con el servidor…" con un botón **Reintentar** en lugar de la demostración; revisar que el balanceador no conteste `404` en `/api/v1/config/cliente` cuando la API está caída (un 404 se toma como sitio estático y abre la demostración). Mejor un 502 o 503. Por la misma razón, el balanceador o la CDN deben mandar todo `/api/*` a la API y nunca reescribirlo a `index.html` (un respaldo de aplicación de una sola página contestaría `200` con HTML y el sitio también caería en la demostración).

## Pruebas de extremo a extremo

`npm run e2e` (Playwright con Chromium) levanta la API en el puerto 3100 y usa la base `utoh_e2e` y Redis 1, sin tocar `utoh` ni `utoh_pruebas`. Con los contenedores arriba (`docker compose up -d --wait`). En equipos con poca memoria, corre un archivo a la vez (`npx playwright test e2e/<archivo>.spec.ts`).

Para correr varios archivos a la vez, lanza cada uno con un `E2E_PARTE` distinto (del 1 al 9): cada parte usa su base (`utoh_e2e_1`), su puerto (3101), su índice de Redis (2) y su carpeta. Por ejemplo, `E2E_PARTE=1 npx playwright test flujo` y, en otra terminal, `E2E_PARTE=2 npx playwright test csp`.

## Cambiar contraseñas

Los scripts de `docker/postgres` (`/docker-entrypoint-initdb.d`) solo corren cuando el volumen está vacío. Después, cambiar `.env` no cambia la contraseña de Postgres: hay que cambiarla también en la base, sin borrar nada.

1. Abre `psql` como superusuario: `docker compose exec postgres psql -U postgres -d utoh`.
2. Cambia la del rol con `\password utoh_app` (o `utoh_dueno`, `utoh_lectura`, `utoh_sistema`, `postgres`). Usa `\password` y no `alter role ... password '...'`, que deja la contraseña escrita en el historial.
3. Pon la misma en `.env`, también dentro de su `DATABASE_URL_*`, y reinicia la API.

La de Redis sí sale de `.env`: cámbiala ahí (también en `REDIS_URL`) y corre `docker compose up -d redis`; se cierran las sesiones abiertas. No uses `docker compose down -v` para esto: borra todos los datos.

## Aviso de seguridad

Nunca se sube `.env` ni la carpeta `secretos/` al repositorio, que es público. Ambos están en `.gitignore`.

## Qué protege cada pieza

- **RLS (seguridad por fila):** cada tabla filtra por el rol, la empresa y el apartado que la API fija en la transacción. Si una ruta de la API olvida revisar permisos, la base igual no devuelve filas de otra empresa; pero el aislamiento depende del contexto que fija la API (spec §6.4): una API comprometida podría declararse otra empresa o el jefe.
- **Disparadores de solo agregar:** `bitacora`, `resoluciones`, `bajas`, `adjuntos` y `revisiones` rechazan `UPDATE`, `DELETE` y `TRUNCATE`, también del dueño de las tablas. El dueño (o un superusuario) puede deshabilitar esos disparadores; por eso existe la cadena de hash de las tres primeras (lo que dice cada revisión queda también en la bitácora, que sí está encadenada), que delata la alteración, y el ancla externa diaria (WORM) de la etapa de despliegue, que detecta incluso una cadena reescrita completa.
- **Cadena de hash:** cada fila de esas tres tablas guarda el hash de la anterior, y una función revisa que la cadena siga completa (ver más abajo). El orden lo fija un candado sobre la fila de la cabeza de cada cadena, que solo alcanzan funciones internas: nadie de fuera puede frenar las inserciones.
- **Cuota en la base:** aunque la API se equivoque, la base rechaza solicitar más de lo disponible (aprobado más pendiente), aprobar por encima del límite y bajar una cuota de lo ya aprobado más lo pendiente. En TCO2eq, cada importación aprobada cuenta con el tCO2 que guardó al aprobarse (migración `0015`): corregir después el PCG de la sustancia no mueve lo aprobado; lo pendiente se calcula con el PCG vigente. Una cuota sin límite propio de TCO2eq usa toneladas × PCG vigente; si el PCG bajó y ese límite ya no cubre lo comprometido, `PATCH /cuotas/:id` responde 409 y explica cómo resolverlo. La bitácora guarda el valor anterior y el nuevo del límite de TCO2eq y del PCG. Las toneladas se comparan con 5 decimales (migración `0016`), sin redondear a 2.
- **Cifrado por columna:** los datos sensibles de las empresas, los de la persona autorizada de cada importación y el contenido de los documentos se guardan cifrados, ligados a su tabla, columna y fila, y la llave vive fuera de la base.
- **Sesiones:** token aleatorio de 256 bits en la cookie `__Host-utoh_sesion` (`HttpOnly`, `Secure`, `SameSite=Strict`); en Redis solo vive su SHA-256, con inactividad de 30 minutos y máximo de 8 horas. La sesión guarda una huella de la credencial: un cambio o restablecimiento de contraseña, o la baja del usuario, la invalida aunque Redis no se purgue.
- **CSRF:** `SameSite=Strict` más la revisión del encabezado `Origin` contra `ORIGENES_PERMITIDOS` en toda petición que no sea `GET` o `HEAD`.
- **Contraseñas y segundo factor:** Argon2id (19456 KiB, t = 2, p = 1), límite de intentos (5 fallos en 15 min por cuenta y conexión, 20 por conexión y 100 por hora por cuenta; una IPv6 cuenta por su /64; la plaza se reserva antes de verificar, así que peticiones simultáneas no prueban más) y TOTP (RFC 6238) obligatorio para el personal. Una inscripción a medias no reemplaza un segundo factor que se activó después de empezarla (409), y activar uno cierra las demás sesiones del usuario; firmar pide además el código, con ventana de 5 minutos.
- **Entradas y salidas:** todo cuerpo, consulta y parámetro pasa por un esquema Zod estricto (400 si sobra algo, 413 sobre 100 KB, 415 si no es JSON; solo la subida de documentos acepta PDF, JPG o PNG de hasta 5 MB) y toda respuesta pasa por su esquema, que quita lo no declarado. Nunca salen hashes ni columnas cifradas (`test/seguridad-respuestas.test.ts`). Los errores internos dicen "Ocurrió un error. Intenta de nuevo." con el id de petición, nunca la traza.
- **Bitácora y firmas:** cada resolución se firma y encadena; los registros de la API redactan contraseñas, códigos, cookies y tokens. Desde la migración 0014, una conexión `utoh_app` (o `utoh_sistema` sin contexto `sistema`) solo agrega resoluciones con contrato 2, sin `importada` ni `fecha_original`, y con `usuario_nombre` igual al usuario del contexto: la API no puede fabricar una resolución histórica sin firma ni firmar a nombre de otro.
- **Confirmación de la firma:** el 403 que pide el código TOTP lleva `codigo: "confirmar_firma"` además del texto, para que el cliente lo reconozca sin depender del mensaje.
- **Roles de base:** `utoh_dueno` crea el esquema, `utoh_app` (la API) nunca es dueño y no puede borrar, `utoh_lectura` solo consulta y `utoh_sistema` es la conexión de los scripts de línea de comandos (mismos permisos que `utoh_app`, sin borrar, nunca dueño).
- **Folios y bitácora:** `utoh_app` no escribe `consecutivos`; los folios solo avanzan con `utoh.siguiente_numero` (`security definer`), así que nadie puede devolver un contador atrás y hacer chocar los folios siguientes. En la bitácora, un admin solo agrega filas de su apartado o filas sin apartado y sin empresa, y la empresa solo los tipos que la API le registra (`sesion`, `registro`, `solicitud`, `cancelacion`) de su propia empresa.
- **Límites conocidos:** `utoh_app` sigue pudiendo dar de alta años fiscales con cualquier contexto, porque las solicitudes de importación crean el año al vuelo (deuda documentada). La API solo abre así el año fiscal vigente y el siguiente; cualquier otro lo agrega la UTOH y, mientras tanto, la solicitud recibe 400 "El Año Fiscal … no está abierto. Revisa la fecha de orden.". El `creada_en` de las tablas encadenadas lo pone el reloj de la base y no se comprueba que crezca de una fila a la siguiente: el orden confiable es el de la cadena. `utoh_lectura` también puede declarar un contexto (por ejemplo `jefe`) y leer lo que ese rol ve; no escribe nada, pero su contraseña merece el mismo cuidado que la de `utoh_app`.
- **Tiempos límite:** conectarse a la base (10 s), una consulta (10 s), esperar un candado (5 s) y un comando de Redis (5 s) se rinden. Si la base o Redis se cuelgan sin cerrar la conexión, la petición falla en lugar de quedarse esperando.
- **Configuración que falla cerrado:** si falta una variable o un valor no es válido, el proceso termina; `ENTORNO` es obligatoria y nada relaja la seguridad por defecto.

## Frontera de confianza: el contexto `sistema`

Los ajustes `utoh.*` que fijan el contexto los puede fijar cualquier conexión. Por eso la API (`utoh_app`) **sí** puede declararse `jefe` o `empresa`: es un riesgo aceptado en el spec §6.4, que se mitiga con la autenticación de la API, la confirmación con TOTP al firmar y la bitácora. Lo que la API **nunca** puede es declararse `sistema`: la base solo reconoce ese rol cuando la conexión entró como `utoh_sistema` (scripts de línea de comandos, por ejemplo crear o recuperar al jefe) o `utoh_dueno` (migraciones y semillas). Con cualquier otra conexión, `sistema` cuenta como sin rol y no ve ni escribe nada.

`DATABASE_URL_SISTEMA` y `DATABASE_URL_DUENO` nunca van en el entorno de la API, y la configuración de la API (`cargarConfigApi`) no las lee aunque estén.

El registro público de empresas (sin sesión) pasa por funciones `security definer` acotadas, no por el contexto `sistema`.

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

El paso de `npm audit` lo corre `scripts/auditoria-dependencias.ts`: falla con cualquier alerta de producción de severidad moderada o mayor que no esté en su lista de excepciones. Las alertas de `exceljs` 4.4.0 se tratan así: `uuid` se fija a 11.1.1 con `overrides` en `package.json` (compatible, solo se usa `v4`). Las otras dos (`unzipper`, Zip Slip, GHSA-2756-j7rr-9464, y `glob`, GHSA-c6wh-w8c3-cv3g, que arrastra a `archiver`) no se corrigen con `overrides` porque subir esas versiones rompe exceljs: `archiver` 7 y 8 no aceptan sus flujos y `unzipper` 0.11 en adelante rompe `WorkbookReader`. No son alcanzables: la API solo escribe libros con `Workbook.xlsx.writeBuffer` (no lee archivos `.xlsx`, ni usa `archiver.glob` ni la extracción de `unzipper`). Cada excepción lleva su motivo y vence el 2027-06-30; pasada esa fecha el paso vuelve a fallar hasta que se revise (`test/auditoria-dependencias.test.ts`). Una alerta que no esté en la lista sigue fallando. Cada excepción fija además la severidad aprobada (alta para `unzipper`, moderada para `glob`): si `npm audit` la sube, el paso falla. También falla una alerta sin url (sin id) o con una severidad desconocida, y cada alerta se compara por id y paquete, así que la excepción de un paquete no oculta la misma alerta en otro.

## Semillas de demostración

`npm run semillas:demo` exige `DEMO_CONTRASENA` (mínimo 12 caracteres, sin valor por defecto). Se niega a correr con `ENTORNO=produccion`, pero esa protección depende solo de la variable `ENTORNO`, no de la base a la que apunte `DATABASE_URL_DUENO`: nunca la apuntes a una base real.
