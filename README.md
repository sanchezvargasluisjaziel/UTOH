# UTOH · Control de Importaciones

Sistema web de la Unidad Técnica de Ozono de Honduras (Protocolo de Montreal). Es solo la parte visual (HTML, CSS y JavaScript); los datos viven en el navegador.

**Modo demostración:** las contraseñas y las firmas se guardan en el navegador, así que no ofrecen seguridad real: cualquiera con conocimientos técnicos puede ver o cambiar los datos y fabricar una firma que parezca válida. No usar con información real; la seguridad verdadera llega con el servidor.

Las preguntas pendientes para el responsable del proyecto están en [DECISIONES.md](DECISIONES.md).

## Cómo abrirlo

- **Doble clic** en `index.html`. Funciona, pero el QR de los comprobantes solo abre la página de verificación cuando el sistema está publicado en internet.
- **Servidor local** (recomendado para probar): desde esta carpeta ejecutar `python -m http.server 8765` y abrir `http://localhost:8765/index.html`.
- **GitHub Pages:** publicar la rama y abrir la dirección que da GitHub. Los archivos `.js` y `.css` llevan `?v=20261129` para evitar que el navegador use copias viejas; al cambiar código, cambiar ese número en `index.html` y `verificar.html`.

## Usuarios de demostración

Todos usan la contraseña `Demo2026!`.

| Usuario | Rol | Qué puede hacer |
|---|---|---|
| `jefe` | Jefe UTOH | Aprueba y rechaza solicitudes, anula y administra todo |
| `admin.cuota` | Admin · Sujetas a cuota | Ve y administra ese apartado; consulta solicitudes |
| `admin.sincuota` | Admin · Sin cuota | Ve y administra ese apartado; consulta solicitudes |
| `admin.equipos` | Admin · Equipos | Ve y administra ese apartado; consulta solicitudes |
| `ing.sistemas` | Ing. en Sistemas | Consulta todo salvo la bandeja de solicitudes; carga respaldos y restaura la demostración |
| `friomax.sa` | Empresa (FrioMax S.A.) | Portal de empresa: solicita importaciones |
| `ecogas.honduras` | Empresa (EcoGas Honduras) | Portal de empresa |
| `climacorp.equipos.sa` | Empresa (ClimaCorp Equipos S.A.) | Portal de empresa (equipos) |

Una empresa nueva se registra desde "Solicita tu registro" en la pantalla de entrada; el Jefe aprueba cada apartado.

## Pruebas automáticas

Requiere Node 22. Desde la raíz del repositorio, **sin argumento**:

```
node --test
```

(`node --test tests/` no funciona en esta versión de Node.) La prueba de humo manual en el navegador está descrita en `tests/e2e-smoke.md`.
