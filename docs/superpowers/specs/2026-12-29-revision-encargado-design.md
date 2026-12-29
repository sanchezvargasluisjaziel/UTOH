# Revisión del encargado antes de la decisión del Jefe — Diseño

**Fecha:** 2026-12-29 · **Rama:** `feat/fullstack/revision-encargado`

## Por qué
Jaziel pidió un paso extra: que la solicitud le llegue primero al encargado de cada apartado, que dé su aprobación, y
que de ahí pase al Jefe. El Jefe conserva la autorización de aprobar y rechazar.

## Lo que se decidió
| Tema | Decisión |
|---|---|
| Si el encargado no está de acuerdo | La marca "no recomendada" con un motivo; de todos modos llega al Jefe |
| Orden | El Jefe puede decidir sin esperar la revisión; queda anotado en la bitácora |
| Alcance | Importaciones y registros. El plazo de 5 días del registro cuenta los dos pasos |
| Acceso | El encargado ve los documentos y a la persona autorizada, solo de su apartado |

Propuestas de la implementación, sin confirmar con Jaziel: la revisión pide el código del celular, es una sola y no se
corrige, la empresa no la ve, y los avisos son dentro del sistema (al entrar y en el contador), sin correo.

## Enfoques
1. **Tabla propia `utoh.revisiones`, sin tocar el estado de la solicitud (elegido).** Los administradores siguen sin
   permiso de actualizar solicitudes, y lo que ya dependía de `pendiente` (cuota, cancelar, vencer) no cambia.
2. Un estado nuevo entre `pendiente` y `aprobada`: obligaba a revisar cada regla que usa `pendiente` y convertía en
   obligatorio un paso que el Jefe puede saltarse.
3. Columnas en cada solicitud: exigía dar a los administradores permiso de actualizar esas tablas.

## Flujo
```
empresa solicita ──> pendiente ──> encargado: recomendada / no recomendada (motivo) ──> Jefe: aprueba / rechaza
                         └───────────────── el Jefe también puede decidir directo ───────────────┘
```

## Contrato
```
POST /api/v1/importaciones/:id/revisar            { dictamen, motivo?, codigoTotp? }
POST /api/v1/registro/solicitudes/:id/revisar     { dictamen, motivo?, codigoTotp? }
POST .../resolver                                 suma revisionVista? (boolean)

dictamen: 'recomendada' | 'no_recomendada'   motivo: hasta 500 caracteres, obligatorio en la segunda
Cada solicitud devuelve revision: { dictamen, motivo, por, creadaEn } | null
```
403 si no es administrador · 404 si la solicitud es de otro apartado · 409 si ya no está pendiente, ya venció o ya tiene
revisión.

## Seguridad
- La base repite las reglas (migración `0024`): solo el administrador activo de ese apartado, a su nombre, una vez y
  mientras siga pendiente. `revision_bloquear` toma el mismo candado que el Jefe y la cancelación, así que revisar y
  resolver no se cruzan.
- La opinión es interna. La seguridad por fila no le muestra a la empresa ni la revisión ni los movimientos de tipo
  `revision`.
- `leer_adjunto` y los datos de la persona autorizada se abren solo al administrador del apartado de la importación.

### Auditoría del cambio (2026-12-29)
Escáneres (npm audit, gitleaks, semgrep, eslint, tsc) sin hallazgos pendientes y una revisión de código aparte.

| Hallazgo | Severidad | Resultado |
|---|---|---|
| El filtro de "Mi historial" le ofrecía a la empresa el tipo "Revisión del encargado" | Media | Corregido |
| Un documento agregado después de la revisión parecía revisado | Media | Corregido: se marca al personal |
| El Jefe podía decidir sin enterarse de una revisión que llegó con la solicitud abierta | Media-baja | Corregido con `revisionVista` (409) |
| Un respaldo de la demostración dejaba el motivo en una fila que la base permite leer a la empresa | Baja | Corregido: va en la fila sin empresa |
| `/openapi.json` es público y describe el campo `revision` | Baja | Aceptado: el código ya es público y no dice nada de una solicitud |
| Los números de la bitácora tienen huecos para la empresa | Baja | Aceptado: la numeración es global y un hueco puede ser de cualquiera |
