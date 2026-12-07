#!/bin/bash
set -euo pipefail

# Crea los roles y la base de la aplicacion. Las contrasenas se pasan como
# variables de psql (-v) y se interpolan con :'var', nunca concatenadas.
#
# utoh_sistema es la conexion privilegiada de los scripts de linea de comandos (crear o
# recuperar al jefe, tareas por lotes). Es la unica, junto con el dueno, con la que el
# contexto 'sistema' vale (ver utoh.ctx_rol en 0004). Hereda exactamente los permisos de
# utoh_app (sin DELETE, nunca duena) por membresia: INHERIT TRUE para heredarlos y las
# politicas "to utoh_app", SET FALSE para que no pueda hacerse pasar por utoh_app con SET ROLE.
# Su contrasena nunca va en el entorno de la API.
psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres \
  -v dueno_pass="$UTOH_DUENO_PASSWORD" \
  -v app_pass="$UTOH_APP_PASSWORD" \
  -v lectura_pass="$UTOH_LECTURA_PASSWORD" \
  -v sistema_pass="$UTOH_SISTEMA_PASSWORD" <<'SQL'
CREATE ROLE utoh_dueno LOGIN PASSWORD :'dueno_pass';
CREATE ROLE utoh_app LOGIN PASSWORD :'app_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE utoh_lectura LOGIN PASSWORD :'lectura_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE utoh_sistema LOGIN PASSWORD :'sistema_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT utoh_app TO utoh_sistema WITH INHERIT TRUE, SET FALSE;
CREATE DATABASE utoh OWNER utoh_dueno;
SQL

psql -v ON_ERROR_STOP=1 --username postgres --dbname utoh <<'SQL'
REVOKE ALL ON DATABASE utoh FROM PUBLIC;
GRANT CONNECT ON DATABASE utoh TO utoh_dueno, utoh_app, utoh_lectura, utoh_sistema;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
