# UTOH · Control de Importaciones

Sistema web de la Unidad Técnica de Ozono de Honduras (Protocolo de Montreal). La parte visual (HTML, CSS y JavaScript) funciona en dos modos: demostración, con los datos en el navegador, y conectado a la API del directorio `backend/`.

## Los dos modos

El mismo `index.html` detecta el modo al abrirse con una sola llamada, `GET /api/v1/config/cliente`:

- Si contesta con la configuración de la API (JSON `{ "modo": "api" }`), está conectado.
- Si la página se abrió desde el disco (`file:`), o el servidor contesta 404 o una página que no es esa configuración (GitHub Pages, `python -m http.server`), es demostración.
- Cualquier otro resultado en `http`/`https` (sin red, más de 3 segundos sin respuesta, 5xx, 429…) no se toma como demostración: la página muestra "No se pudo conectar con el servidor…" con un botón **Reintentar**, sin cargar datos de ejemplo ni escribir en el navegador. Así el sistema real nunca se convierte en la demostración porque la API tardó o falló.

La banda amarilla de "Modo demostración" empieza oculta y solo aparece cuando se eligió la demostración.

| | Demostración | Conectado |
|---|---|---|
| Cómo se abre | Doble clic, `python -m http.server 8765` o GitHub Pages | Lo sirve la API (`npm run iniciar` en `backend/`, `http://localhost:3000`) |
| Dónde viven los datos | `localStorage` del navegador (datos de ejemplo) | PostgreSQL, a través de la API |
| Sesión | Simulada en el navegador | Cookie de la API; el navegador no guarda nada en `localStorage` ni `sessionStorage` |
| Contraseñas y firmas | Se guardan en el navegador: no son seguras | Argon2id, segundo factor (TOTP) y firma digital en el servidor |
| Permisos | `can()` en el navegador | Los decide la API; `can()` solo esconde botones |
| Verificación del comprobante | Contra los registros de ese equipo | Firma verificada en el navegador con la llave pública de la API (ver el README del backend) |

**Modo demostración:** las contraseñas y las firmas se guardan en el navegador, así que no ofrecen seguridad real: cualquiera con conocimientos técnicos puede ver o cambiar los datos y fabricar una firma que parezca válida. No usar con información real; la seguridad verdadera llega con el servidor.

Las preguntas pendientes para el responsable del proyecto están en [DECISIONES.md](DECISIONES.md).

## Cómo abrirlo

- **Doble clic** en `index.html`. Funciona, pero el QR de los comprobantes solo abre la página de verificación cuando el sistema está publicado en internet.
- **Servidor local** (recomendado para probar): desde esta carpeta ejecutar `python -m http.server 8765` y abrir `http://localhost:8765/index.html`.
- **GitHub Pages:** publicar la rama y abrir la dirección que da GitHub. Los archivos `.js` y `.css` llevan `?v=20261231` para evitar que el navegador use copias viejas; al cambiar código, cambiar ese número en `index.html` y `verificar.html` (la prueba `tests/24-version-recursos.test.js` exige el mismo valor en todas las etiquetas locales). `dev` es la rama que publica Pages: lo que se fusiona ahí queda en línea en unos minutos.

## Usuarios de demostración

Todos usan la contraseña `Demo2026!`.

| Usuario | Rol | Qué puede hacer |
|---|---|---|
| `jefe` | Jefe UTOH | Decide las solicitudes (con o sin la revisión del encargado), anula y administra todo |
| `admin.cuota` | Admin · Sujetas a cuota | Ve y administra ese apartado; revisa sus solicitudes antes que el Jefe |
| `admin.sincuota` | Admin · Sin cuota | Ve y administra ese apartado; revisa sus solicitudes antes que el Jefe |
| `admin.equipos` | Admin · Equipos | Ve y administra ese apartado; revisa sus solicitudes antes que el Jefe |
| `ing.sistemas` | Ing. en Sistemas | Consulta todo salvo la bandeja de solicitudes; carga respaldos y restaura la demostración |
| `friomax.sa` | Empresa (FrioMax S.A.) | Portal de empresa: solicita importaciones |
| `ecogas.honduras` | Empresa (EcoGas Honduras) | Portal de empresa |
| `climacorp.equipos.sa` | Empresa (ClimaCorp Equipos S.A.) | Portal de empresa (equipos) |

Una empresa nueva se registra desde "Solicita tu registro" en la pantalla de entrada; el Jefe aprueba cada apartado.

### Cómo avanza una solicitud

1. La empresa solicita un registro o una importación.
2. El encargado del apartado (su administrador) la ve como "por revisar" y la **aprueba y envía al Jefe**, o la marca **no recomendada** con un motivo. En los dos casos llega al Jefe.
3. El Jefe aprueba o rechaza. Solo el Jefe decide, y puede hacerlo sin esperar al encargado; en ese caso queda anotado en la bitácora.

La empresa solo ve la decisión del Jefe, no la opinión del encargado. Los avisos aparecen dentro del sistema, al entrar y en el contador de "Solicitudes"; no se mandan correos.

## CSS y `vendor/`

GitHub Pages no tiene paso de compilación, así que `css/app.css` (Tailwind compilado) y `vendor/**` (SweetAlert2, SheetJS, qrcode-generator y la tipografía) se versionan ya generados. Para recompilar el CSS: `npm ci && npm run css:compilar`. Para actualizar `vendor/` desde las versiones fijadas en `package-lock.json`: `npm run vendor:copiar`. Ambos resultados se suben al repositorio; `node scripts/revisar-clases.mjs` (o `npm run clases:revisar`) comprueba que no falte ninguna clase en `css/app.css`.

## Licencias

El código QR usa qrcode-generator (MIT). Cada carpeta de `vendor/` trae su LICENSE. El repositorio mismo todavía no declara una licencia: es una decisión pendiente de los responsables (ver DECISIONES.md).

## Pruebas automáticas

Requiere Node 22. Desde la raíz del repositorio, **sin argumento**:

```
npm test
```

Usa `npm test` y no `node --test` a secas: este último también recoge los archivos `.ts` del backend. (`node --test tests/` no funciona en esta versión de Node.) Las pruebas conectadas de extremo a extremo viven en `backend/e2e/`: con los contenedores arriba, `cd backend && npm run e2e` (usa la base `utoh_e2e` y Redis 1; en equipos con poca memoria, un archivo a la vez, y para ir más rápido, varias partes con `E2E_PARTE`: ver `backend/README.md`). Nunca `docker compose down -v`: borra los datos. La prueba de humo manual en el navegador está descrita en `tests/e2e-smoke.md`.
