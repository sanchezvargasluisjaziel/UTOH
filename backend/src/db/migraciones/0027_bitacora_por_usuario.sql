-- Los movimientos de una persona, del más nuevo al más viejo. La llave foránea a usuarios no tenía índice:
-- buscar por usuario recorría toda la bitácora, que solo crece.
create index bitacora_usuario_idx on utoh.bitacora (usuario_id, creada_en desc);
