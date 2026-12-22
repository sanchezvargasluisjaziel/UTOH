-- Auditoría de seguridad de la base (1/5): la cadena no admite filas descartadas por ON CONFLICT.

-- ─── Cadenas: una sentencia no puede mover la cabeza más que las filas que guardó ───────────
-- encadenar (0011) es BEFORE ROW y mueve la cabeza antes de que exista la fila. Con
-- INSERT … ON CONFLICT DO NOTHING la fila se descarta sin error después de mover la cabeza, y la
-- cadena queda con un hash que no es de ninguna fila. Cada sentencia anota en la cabeza dónde
-- empezó (BEFORE STATEMENT, ya con el candado de la cabeza) y al terminar (AFTER STATEMENT) exige
-- que la cabeza haya avanzado exactamente las filas que de verdad se guardaron (tabla de
-- transición) y que coincida con la última fila. El inicio vive en la cabeza, que utoh_app no
-- puede escribir: no se puede falsear desde la propia sentencia (un set_config en VALUES sí podría
-- falsear un ajuste de sesión).
alter table utoh.cadena_cabeza add column inicio_sentencia bigint;

create function utoh.cadena_marcar_inicio() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
begin
  update utoh.cadena_cabeza c set inicio_sentencia = c.n where c.tabla = tg_table_name;
  if not found then
    raise exception 'La cadena de % no tiene cabeza', tg_table_name
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  return null;
end $$;

create function utoh.cadena_cabeza_consistente() returns trigger
language plpgsql
security definer
set search_path = utoh, pg_temp
as $$
declare
  v_cabeza record;
  v_guardadas bigint;
  v_ultima record;
begin
  select c.n, c.hash, c.inicio_sentencia into v_cabeza from utoh.cadena_cabeza c where c.tabla = tg_table_name;
  select count(*) into v_guardadas from nuevas;
  execute format('select t.n, t.hash from utoh.%I t order by t.n desc limit 1', tg_table_name) into v_ultima;
  if v_cabeza.inicio_sentencia is null
     or v_cabeza.n - v_cabeza.inicio_sentencia <> v_guardadas
     or v_cabeza.n is distinct from coalesce(v_ultima.n, 0)
     or (v_ultima.n is not null and v_cabeza.hash is distinct from v_ultima.hash) then
    raise exception 'La cabeza de la cadena de % no coincide con las filas guardadas', tg_table_name
      using errcode = 'unique_violation';
  end if;
  return null;
end $$;
revoke all on function utoh.cadena_marcar_inicio(), utoh.cadena_cabeza_consistente() from public;

create trigger bitacora_cadena_inicio before insert on utoh.bitacora
  for each statement execute function utoh.cadena_marcar_inicio();
create trigger zz_bitacora_cabeza after insert on utoh.bitacora
  referencing new table as nuevas
  for each statement execute function utoh.cadena_cabeza_consistente();
create trigger resoluciones_cadena_inicio before insert on utoh.resoluciones
  for each statement execute function utoh.cadena_marcar_inicio();
create trigger zz_resoluciones_cabeza after insert on utoh.resoluciones
  referencing new table as nuevas
  for each statement execute function utoh.cadena_cabeza_consistente();
create trigger bajas_cadena_inicio before insert on utoh.bajas
  for each statement execute function utoh.cadena_marcar_inicio();
create trigger zz_bajas_cabeza after insert on utoh.bajas
  referencing new table as nuevas
  for each statement execute function utoh.cadena_cabeza_consistente();
