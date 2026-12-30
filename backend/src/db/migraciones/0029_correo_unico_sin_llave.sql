-- El correo de un usuario sigue siendo único, pero con un índice parcial en lugar de una restricción.
-- PostgreSQL trata una columna con restricción única como posible llave: cambiarla pide un candado que choca
-- con el que toma cualquier fila que apunte al usuario (la bitácora, por ejemplo). Cambiar el correo de una
-- empresa mientras ella guardaba algo podía terminar en interbloqueo (40P01). Mismo nombre: los mensajes de
-- la API dependen de él.
alter table utoh.usuarios drop constraint usuarios_correo_unico;
create unique index usuarios_correo_unico on utoh.usuarios (correo) where correo is not null;
