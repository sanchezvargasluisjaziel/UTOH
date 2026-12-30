# Prueba de humo en el navegador (29 de noviembre de 2026)

> **Documento histórico.** Describe la demostración como era ese día y no se actualiza. Desde entonces cambió, entre otras cosas: el registro pide un solo apartado (paso 2), el encargado del apartado revisa cada solicitud antes que el Jefe (paso 17), Tailwind ya no se carga de internet y los archivos llevan otra versión en `?v=`. La prueba vigente es `backend/e2e/`.

Servidor: `python -m http.server 8765` en la raíz del repositorio. Navegador: Playwright (Chromium). Antes de empezar se vació `localStorage` y `sessionStorage` solo en la página de prueba. Las capturas están en `.superpowers/sdd/2026-11-29-solicitudes-y-roles/shots/` (son evidencia, no se suben al repositorio).

Consola: sin errores del sistema en ningún paso. Solo aparece el aviso habitual de `cdn.tailwindcss.com` ("no usar en producción"). Aparecieron errores de carga (`ERR_CONNECTION_REFUSED`) y un `window.login is not a function` que vienen de una sesión anterior del mismo navegador (servidor apagado y página vieja `?v=7001`), no de esta ejecución.

| # | Paso | Resultado | Captura |
|---|---|---|---|
| 1 | Pantalla de entrada: aviso de modo demostración y tabla de usuarios de demo | OK | t14-01-login |
| 2 | Registrar "Prueba Humo S.A." (RTN 08011999123456) con apartados 1 y 3 | OK: "Solicitud enviada", vence en 5 días | t14-02-registro-enviado |
| 3 | Intentar entrar con esa empresa | OK: rechazado con "Registro pendiente" | t14-03-login-pendiente |
| 4 | Jefe entra: bandeja con 2 solicitudes de registro y aviso "Tienes 2 solicitudes pendientes" | OK | t14-04-jefe-inicio |
| 5 | Jefe aprueba el apartado 1: sin motivo se rechaza ("Escribe un motivo para continuar"); con motivo se aprueba y muestra `FD-C7DC-1B30-C2F6-7ED7` | OK | t14-05, t14-06, t14-07 |
| 6 | Jefe asigna cuota R-134a de 50 TM a la empresa en Asignación de Cuota | OK | t14-08-cuota-asignada |
| 7 | La empresa entra: Mi Portal con apartado 1 aprobado, apartado 3 pendiente, cuota disponible 50 TM | OK | t14-09-portal-empresa |
| 8 | La empresa solicita 10 TM de R-134a en el apartado 1 | OK: `SOL-IMP-2026-M1-000003`, estado Pendiente | t14-10, t14-11 |
| 9 | Jefe abre el detalle (impacto en cuota: restante 50 a 40, reglas en verde) y aprueba con motivo | OK: firma `FD-7188-7A55-D53B-D368` | t14-12, t14-13 |
| 10 | Comprobante: muestra Resolución (estado, motivo, Jefe, fecha), firma `FD-…`, QR y vigencia | OK (ver observaciones) | t14-15-comprobante |
| 11 | Abrir la liga del QR en `verificar.html` | OK: "Coincide con los registros de este equipo", "Estado al emitir: Aprobada" y la firma | t14-16-verificar-aprobada |
| 12 | Jefe anula la importación con motivo | OK: la tabla muestra "Anulada" | t14-17-anulada |
| 13 | Volver a abrir la misma liga | OK: aviso "El estado cambió después de emitirse. Estado al emitir: Aprobada. Estado actual en este navegador: Anulada." | t14-18-verificar-anulada |
| 14 | Historial de la empresa (desde Catálogo de Empresas) | OK: 8 movimientos (2 registros, aprobación, cuota, sesión, solicitud, aprobación, anulación) y tabla de 3 firmas | t14-19-historial |
| 15 | Ing. en Sistemas exporta a Excel | OK: `UTOH_respaldo_2026-11-29.xlsx` con 8 hojas (Empresas, Solicitudes de registro, Cuotas, Sujetas a cuota, Sin cuota, Equipos, Usuarios, Historial); la hoja Usuarios no trae hashes | t14-20-export-excel |
| 16 | Empresa ClimaCorp: equipo usado con R-22 | Encontrado un error (ver abajo). Corregido; luego OK: aviso en rojo y ventana "No se pudo enviar la solicitud" citando el Art. 70; no se crea ninguna solicitud | t14-21, t14-22-usado-r22-bloqueado |
| 17 | `admin.cuota` en Solicitudes | OK: solo ve el apartado 1; en la solicitud pendiente aparece "Ver detalle" y el detalle no tiene botones Aprobar ni Rechazar | t14-23, t14-24 |

## Error encontrado y corregido durante la prueba

En el formulario del apartado 3 la cantidad tenía `min="0.01"` con paso `1`, así que el navegador rechazaba cualquier número entero ("los dos valores válidos más aproximados son 2.01 y 3.01") y una empresa no podía enviar ninguna solicitud de equipos. Se corrigió en `js/modals/import-modal.js`: en el apartado 3 el mínimo es 1 y en los apartados 1 y 2 sigue siendo 0.01.

## Observaciones corregidas después de la prueba

- La fecha de la resolución y de la anulación en el comprobante (y en el detalle de resolución) ahora se muestra como `29/11/2026 11:20`. Verificado en el navegador (captura t14-25-comprobante-fechas).
- La columna "Tipo" del historial, su filtro y la hoja Historial del Excel usan nombres legibles (Registro, Resolución, Inicio de sesión, Cuota, Asignación, Exportación, Respaldo, etc.).
- El formulario de importación propone como fecha de orden el día de hoy y como llegada estimada hoy más 15 días. Verificado: `2026-11-29` y `2026-12-14`.

## Observaciones pendientes

- El menú "Cambiar usuario (demo)" lista a todos los usuarios, incluida la empresa recién registrada. Es una ayuda de la demostración; desaparecerá con el servidor.

## Nota (8 de diciembre de 2026)

Esta prueba manual describe la demostración y sigue igual. La prueba del sistema conectado a la API vive en `backend/e2e/` y se corre con `cd backend && npm run e2e`.
