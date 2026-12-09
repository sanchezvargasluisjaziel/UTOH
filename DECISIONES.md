# Preguntas para Jaziel

Necesitamos tu respuesta en estos puntos. Ya funcionan como se describe; si alguno no es así, lo cambiamos.

1. **Administradores de apartado.** Cada uno ve solo su apartado y **consulta** las solicitudes, pero solo el Jefe las aprueba o rechaza. ¿Está bien así o también deben poder decidir?
2. **Ing. en Sistemas.** Tiene las herramientas técnicas (cargar respaldo y restaurar los datos de demostración) y consulta todo el sistema, pero no le llegan solicitudes. ¿Es correcto?
3. **Empresa sin apartados.** Si a una empresa se le vencen o se le rechazan todos sus apartados, queda "sin registro" y puede volver a registrarse con el mismo RTN y correo, conservando su historial. ¿Está bien?
4. **Empresa dada de baja.** No puede volver a registrarse por su cuenta: la tiene que reactivar el Jefe. ¿Está bien?
5. **Importación aprobada con un error.** Ya no se puede editar: el Jefe la anula con motivo y la empresa vuelve a solicitarla. ¿Así debe ser?
6. **Vigencia de la autorización.** Se muestra en el comprobante como fecha de llegada más 30 días (sin pasar del 31 de diciembre en sustancias con cuota), solo como dato informativo. ¿Debe bloquear algo al vencer?
7. **Caso extraordinario** (Art. 31 del Acuerdo 006-2012). ¿Quieres que sea lo siguiente que hagamos?
8. **PCG pendientes.** Faltan por confirmar con Honduras los PCG de 10 sustancias; 7 siguen sin valor (R-141a, HFC-223R y los polioles). ¿Nos los puedes pasar cuando los tengas?

## Pendientes de la integración con la API

9. **Cuál PCG manda en el saldo de cuota.** El servidor calcula las toneladas de CO2 usadas como TM por el PCG vigente, pero cada importación guarda su propio tCO2 al aprobarse. Si el PCG cambia, las dos cifras pueden no coincidir. ¿Cuál debe gobernar el saldo?
10. **Sustancia con PCG sin confirmar.** Desde la pantalla, en modo conectado, no se puede confirmar una sustancia que ya tiene PCG pero está sin confirmar: el servidor solo confirma cuando cambia el valor. ¿Se agrega una acción para confirmar?
11. **Jefe sin pantalla de herramientas.** El servidor permite al jefe restablecer el acceso (contraseña y segundo factor) de otros usuarios, pero la pantalla de herramientas es solo del Ing. en Sistemas. ¿Se la damos también al jefe?
12. **Usuario del firmante en la verificación pública.** La página pública de verificación muestra el nombre de usuario de quien firmó. ¿Es aceptable o prefieren mostrar solo el cargo?
13. **Dominio y límites.** ¿Qué dominio propio se usará, y qué valores quieren para los límites de intentos (entrada, registro y verificación)?
14. **Licencia del repositorio.** El repositorio aún no declara licencia (el código QR usa qrcode-generator, MIT). ¿Cuál quieren usar?

