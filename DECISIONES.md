# Decisiones del proyecto

Respuestas de Jaziel a "Control de Importaciones UTOH: decisiones pendientes" (revisión de diciembre de 2026). Los números son los de ese documento. Lo que no respondió sigue con la recomendación del documento.

## Resueltas

- **2.1 Administradores de apartado.** Sin comentario: se queda como recomendaba el documento (opción A). Cada administrador ve solo su apartado y consulta las solicitudes; solo el Jefe aprueba o rechaza. Desde el 29 de diciembre de 2026 además las revisa antes que el Jefe (ver "Revisión del encargado").
- **2.2 Ing. en Sistemas.** Correcto, se queda así: tiene las herramientas técnicas y consulta todo, pero no le llegan solicitudes ni aprueba nada.
- **2.3 ¿El Jefe también restablece accesos?** Opción B: también el Jefe, para cuando el Ing. no esté. Hecho: el Jefe tiene la pantalla Herramientas solo con la sección "Restablecer acceso" (contraseña temporal o segundo factor de los administradores y del Ing. en Sistemas, nunca de otro Jefe ni de las empresas). Confirma con su propio código del celular. En la demostración el Jefe no ve Herramientas, porque ahí no hay cuentas en el servidor que restablecer.
- **2.4 Empresa que se queda sin apartados.** Correcto, se queda así: queda "sin registro" y puede volver a registrarse con el mismo RTN y correo, conservando su historial.
- **2.5 Empresa dada de baja.** Correcto, se queda así: solo el Jefe la reactiva.
- **2.6 Importación aprobada con un error.** Correcto, se queda así: el Jefe la anula con motivo y la empresa la vuelve a solicitar.
- **2.8 ¿Qué PCG cuenta para el saldo de la cuota?** Opción A: cada importación cuenta con el tCO2 que guardó al aprobarse ("los PCG no van a cambiar en un buen rato"). Hecho en los dos modos (sistema conectado y demostración): al aprobar se guardan el PCG aplicado y el tCO2 de la importación, y el saldo, el comprobante y los reportes usan ese valor guardado; corregir después el PCG de una sustancia ya no mueve el saldo de lo aprobado. Las solicitudes pendientes todavía no tienen tCO2 guardado y se calculan con el PCG vigente.
- **2.9 Confirmar el PCG de una sustancia.** De acuerdo. Hecho: en el catálogo, junto a cada sustancia con PCG "por confirmar", está el botón "Confirmar PCG". El botón Confirmar PCG es solo del Jefe. Si el Jefe captura un valor nuevo del PCG, también queda confirmado; si lo captura un administrador, el valor se guarda pero sigue "por confirmar" hasta que el Jefe lo confirme. Confirmar deja el valor sin cambiarlo, pide el código del celular del Jefe en el sistema conectado y queda en la bitácora.
- **Registro de empresas con un solo apartado.** Al registrarse, la empresa ve los tres apartados pero elige uno solo ("Apartado que solicitas (seleccione uno)"). Los demás los solicita desde su cuenta cuando se aprueba su registro, con "Solicitar apartado adicional". El servidor rechaza un registro que pida más de uno.
- **3. Decisiones que ya tomamos.** De acuerdo con todas.
- **Alta de un jefe nuevo (o de un administrador).** Cuando el Jefe o un administrador deja su puesto, la cuenta nueva la da de alta quien administra el servidor, con `npm run usuario:crear`. Nadie la crea desde la pantalla, tampoco el Jefe ni el Ing. en Sistemas. El procedimiento está en [backend/README.md](backend/README.md#relevo-del-jefe-o-de-un-administrador).
- **Verificación del correo o teléfono al registrarse.** Se hará después del despliegue: necesita el dominio (2.14) y un servicio de envío de correos o mensajes. Mientras tanto, el registro no manda correos.
- **Formulario oficial de importación.** Jaziel indicó que los formularios de la UTOH "son para registrar las importaciones". Hecho: la solicitud pide los datos del Excel de sustancias 2026 (persona autorizada, sustancia, envases, proveedor, transporte e ingreso al país) y recibe los documentos (PDF, JPG o PNG). La cantidad se calcula con los envases. El diseño está en [docs/superpowers/specs/2026-12-20-formulario-importacion-design.md](docs/superpowers/specs/2026-12-20-formulario-importacion-design.md).
- **Revisión del encargado.** Jaziel pidió un paso extra: que la solicitud le llegue primero al encargado de cada apartado, que dé su aprobación y de ahí pase al Jefe, quien conserva la autorización de aprobar y rechazar. Hecho para importaciones y registros, con estos detalles definidos al implementarlo: el encargado aprueba y la envía al Jefe, o la marca "no recomendada" con un motivo; de las dos formas llega al Jefe. El Jefe puede decidir sin esperar esa revisión y queda anotado en la bitácora. El plazo de 5 días del registro cuenta los dos pasos. La empresa no ve la opinión del encargado. Los avisos son dentro del sistema, no por correo. El diseño está en [docs/superpowers/specs/2026-12-29-revision-encargado-design.md](docs/superpowers/specs/2026-12-29-revision-encargado-design.md).
- **Quién ve los documentos.** El Jefe, la empresa dueña y el encargado de ese apartado, que los necesita para revisar: descargan los documentos y ven a la persona autorizada. Los administradores de otro apartado y el Ing. en Sistemas no.
- **Reglas definidas al corregir la auditoría general (29 de diciembre de 2026).** No las pidió Jaziel; se pueden cambiar si la UTOH trabaja de otra forma:
  - Una solicitud solo abre por sí sola el año fiscal en curso o el siguiente. Los demás los abre el personal en "Años Fiscales". Antes, una fecha mal escrita creaba el año 2062.
  - Las cuotas (TM y TCO₂eq) admiten 2 decimales; el PCG y la carga de gas de los equipos, 5. Si se escriben más, se avisa en lugar de redondear.
  - Los motivos (rechazo, anulación, baja) admiten hasta 500 caracteres.
  - Al dar de baja una empresa, la bitácora registra cada solicitud cancelada con su folio. Guardar sin cambiar nada no deja movimiento.

## Abiertas

- **Formulario de equipos.** El apartado 3 se hizo con los requisitos 2026 en PDF, sin el Excel de equipos a la vista; falta compararlo.
- **Datos de contacto de la empresa en la revisión.** El encargado revisa los registros sin ver representante, teléfono ni dirección (el correo sí): hoy esos datos son solo del Jefe. Falta confirmar si los necesita.
- **Factura o ficha faltante.** La pantalla las pide para enviar. Si una no alcanza a subirse, el Jefe ve un aviso y decide. Falta confirmar si debe bloquearse la aprobación.
- **Documentos del primer registro de la empresa** (escritura, RTN, permiso de operación) y registro de talleres y agencias aduaneras: falta definir si entran al sistema.
- **2.7 Vigencia de la autorización.** Queda solo informativa (opción A) mientras Jaziel lo consulta con la UTOH ("Dejemos esta opción, les vamos a preguntar").
- **2.10 PCG que faltan.** Siguen faltando los valores oficiales de las sustancias por confirmar con Honduras (7 sin valor: R-141a, HFC-223R y los polioles).
- **2.11 Caso extraordinario (Art. 31 del Acuerdo 006-2012).** Sin respuesta todavía.
- **2.12 Nombre en la verificación pública.** Jaziel se inclina por la opción B (solo el cargo), pero lo va a verificar.
- **2.13 Cambio de la llave de firma.** Hay que revisarlo con la UTOH: tienen su propia firma electrónica, que es la que usarían.
- **Puesta en línea (2.14 a 2.16).** Jaziel prefiere esperar a mostrarles el sistema como está: pueden pedir más cambios.
- **2.14 Dirección del sitio.** Falta saber si la UTOH ya tiene un dominio propio donde poner la aplicación (por ejemplo, una subruta de un sitio existente). Si no lo tiene, Jaziel lo crea, lo que implica comprar el dominio.
- **2.15 Límites contra abusos.** Pendiente de confirmar los valores. Jaziel puede subir o quitar el límite de la verificación de comprobantes (30 consultas por minuto por conexión) si en la oficina todos salen por la misma conexión.
- **2.16 Datos de la demostración.** Se pueden pasar al sistema real para que se vean como prueba; falta decidir si se empieza desde cero sin datos reales. Para entregar la contraseña temporal a las empresas, Jaziel recomienda verificar en dos pasos al registrarse (correo o teléfono), lo que queda para después del despliegue (ver arriba).
- **2.17 Licencia del código.** Sin respuesta todavía. El repositorio sigue sin declarar licencia (el código QR usa qrcode-generator, MIT).
