# Etapa 3: integración del frontend con la API — diseño

## Intención

Dejar el frontend listo para el despliegue: que trabaje contra la API real (sesiones, segundo factor, firmas, permisos y datos en PostgreSQL), que los datos que hoy viven en el navegador se puedan traer a la base, y que el QR del comprobante se compruebe de verdad. La meta es que la Etapa 4 (AWS) solo tenga que poner la pieza en un servidor, sin tocar más el código.

## Objetivos

1. El frontend usa la API para todo: entrar, segundo factor, cambiar contraseña, cada módulo, bajas, firmas, historial, bitácora, exportar y herramientas.
2. La demostración de GitHub Pages sigue funcionando sin servidor, con los datos en el navegador como hoy.
3. Un respaldo JSON v2 del navegador se puede importar a la base con un comando de consola.
4. El QR lleva a una página que comprueba la firma de la resolución con la llave pública publicada.
5. El frontend se puede servir con una política de seguridad de contenido (CSP) estricta: sin scripts de terceros ni código en línea.

## No objetivos

- Desplegar en AWS (Etapa 4: KMS, WAF, S3 WORM, Secrets Manager, `trustProxy`).
- Rediseñar las pantallas. El aspecto se conserva; solo se agregan las pantallas que hoy no existen (segundo factor, cambio obligatorio de contraseña, confirmación de firma).
- Passkeys y recuperación por correo.

## Anti-objetivos

- Que un error de red deje la pantalla mostrando datos que no se guardaron.
- Que la versión conectada conserve datos de negocio en `localStorage`.
- Que el permiso real dependa del frontend: el frontend solo esconde botones; la API decide.

## Restricciones

- La cookie de sesión es `__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`, y la API revisa `Origin`. El frontend y la API deben quedar en el **mismo origen**.
- El repositorio es público: sin secretos, llaves ni datos reales.
- `dev` publica GitHub Pages; el trabajo va en ramas aparte y no se fusiona a `dev` sin preguntar.
- Español de México o neutro, sin voseo. Los mensajes de error que ve el usuario son los de la API (ya portados del frontend).

## Enfoques considerados

1. **Capa de datos con dos implementaciones (elegido).** Las vistas siguen leyendo `window.appState`. Los servicios (`js/services/db.js`, `requests.js`, `auth.js` y los pocos lugares que escriben estado) pasan a llamar a una interfaz `window.datos`. En modo demo, `datos` es el código de hoy (localStorage). En modo API, cada escritura llama a la API y, al terminar, vuelve a cargar del servidor las partes del estado que cambiaron. Ventaja: las ~6,000 líneas de vistas casi no cambian y la demo sigue viva. Costo: traducir entre la forma de la API y la forma de `appState`, y volver asíncronas las funciones que hoy son síncronas.
2. **Reescribir el frontend para pedir los datos en cada vista.** Más limpio a largo plazo, pero reescribe todas las vistas y mata la demo. No encaja con "dejarlo listo" sin rediseñar.
3. **Sincronizar todo el estado del navegador con la API en bloque.** Imposible con la seguridad de la API (cada acción tiene su permiso, su firma y su candado).

## Diseño

### Mismo origen
La API sirve los archivos del frontend (`index.html`, `verificar.html`, `js/**`, `vendor/**`, `css/**`) con `@fastify/static` desde la raíz del repositorio, con una lista explícita de rutas permitidas (nunca `backend/`, `.env`, `docs/`). Las rutas de la API conservan sus caminos actuales; ninguna choca con los archivos del frontend. Esto funciona con cualquier dominio, así que no depende de la respuesta de Jaziel sobre el dominio propio.

### Modo de funcionamiento
El modo se decide al cargar: si la página la sirve la API (responde `GET /config/cliente` con `{ modo: 'api' }`), el modo es API; si no (GitHub Pages, archivo local), es demo. En modo API no se lee ni se escribe `localStorage` para datos de negocio, y los botones de demo (cambiar de usuario, restaurar datos, importar o exportar JSON en el navegador) se ocultan.

### Capa `datos`
- `js/datos/demo.js`: el comportamiento actual, movido sin cambios de lógica.
- `js/datos/api.js`: cliente `fetch` con `credentials: 'same-origin'`, JSON, manejo de errores (muestra el `mensaje` de la API; 401 lleva a entrar; 403 "Confirma la firma con tu código del segundo factor." abre el diálogo de código y reintenta una vez).
- `js/datos/traduccion.js`: funciones puras que convierten las respuestas de la API a la forma de `appState` (empresas, sustancias, años, cuotas con saldo, asignaciones, importaciones, solicitudes, bitácora). Con pruebas.
- Tras entrar, el modo API carga el estado que el rol puede ver. Tras cada escritura, recarga solo las colecciones afectadas.

### Entrar y segundo factor
Pantallas nuevas en modo API, siguiendo los estados de sesión de la API: entrar, `cambiar_contrasena`, `inscribir_totp` (QR del secreto, generado en el navegador con la librería de QR local), `falta_totp` y salir. Diálogo de confirmación de firma con código (vale 5 minutos, como en la API).

### Dependencias locales y CSP
- Tailwind se compila a `css/app.css` con su CLI (versión fijada, salida confirmada en el repositorio, para que GitHub Pages siga sin paso de compilación). Las fuentes Inter se sirven locales.
- `qrious`, `sweetalert2` y `xlsx` (solo modo demo) se copian a `vendor/` con versión fijada y su licencia.
- Los ~110 manejadores en línea (`onclick=`…) se cambian por `addEventListener` o delegación con `data-accion`.
- La API manda `Content-Security-Policy` con `default-src 'self'`, sin `unsafe-inline` en scripts. En modo API la exportación usa `GET /exportar/:tipo`.

### Importar el respaldo JSON v2
Comando `npm run respaldo:importar -- <archivo.json> [--confirmar]`, que corre como `utoh_sistema` (como `usuario:crear`):
- Sin `--confirmar` solo valida y muestra qué importaría y qué no.
- Con `--confirmar` importa en una transacción: sustancias, años, empresas (cifra los datos personales), usuarios de empresa, cuotas, asignaciones, solicitudes de registro e importaciones con su estado.
- Las contraseñas del navegador no sirven (otro algoritmo): cada usuario importado queda con `debe_cambiar_contrasena` y una contraseña temporal escrita en un archivo `secretos/importacion-<fecha>.csv` con permisos 0600 (git lo ignora).
- Las resoluciones históricas se guardan marcadas como importadas, con su código original, sin volver a firmarse; la verificación las muestra como "comprobante histórico importado, sin firma verificable".
- Cada importación deja una entrada `seguridad` en la bitácora; la bitácora vieja se adjunta resumida, con sus fechas originales.
- No se importan usuarios del personal (se crean con `usuario:crear`).

### QR verificable
- La firma pasa a un contrato v2 que también cubre `tipo_objeto`, `empresa_id`, `apartado` e `id_llave`, y la resolución guarda el usuario que firmó. Las firmas v1 se siguen verificando con su contrato.
- `GET /verificar/:codigo` (público, con límite de intentos por IP) devuelve solo lo que ya muestra el comprobante, más la firma, el contrato y el `id_llave`.
- `GET /llave-publica` devuelve la llave pública en PEM y su `id_llave`.
- `verificar.html` comprueba la firma en el navegador con WebCrypto (ECDSA P-256) y la misma forma canónica que la API, y muestra "Firma válida", "Firma no válida" o "Comprobante histórico".

## Lo que queda al constructor
Nombres internos, la forma exacta de cada traducción, el orden de recarga de colecciones, cómo se organizan las pruebas del frontend (el arnés que ya existe, `node --test` con `vm`, más `jsdom` para lo que toca el DOM, y pruebas de extremo a extremo con Playwright contra la API local), y la versión exacta de cada dependencia local, siempre fijada.

## Decisiones tomadas por el constructor (Julián pidió avanzar sin más preguntas)
Mismo origen sirviendo el frontend desde la API; conservar la demo con dos modos; CSP estricta (implica compilar Tailwind y quitar manejadores en línea); importar el respaldo por consola y no por la web; resoluciones históricas sin re-firmar; contrato de firma v2.
