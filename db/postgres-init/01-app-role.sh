#!/bin/sh
# Mínimo privilegio (CWE-250).
# POSTGRES_USER es el dueño del esquema: solo lo usa el contenedor de migración/seed.
# La API se conecta con APP_DB_USER, que únicamente puede leer y escribir datos (sin DDL).
# Corre una sola vez, al crear el volumen, como parte de docker-entrypoint-initdb.d.
set -eu

: "${APP_DB_USER:?Define APP_DB_USER}"
: "${APP_DB_PASSWORD:?Define APP_DB_PASSWORD}"

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v app_user="$APP_DB_USER" \
  -v app_pass="$APP_DB_PASSWORD" \
  -v owner="$POSTGRES_USER" \
  -v db="$POSTGRES_DB" <<'SQL'
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE;

-- Nadie fuera del dueño crea objetos en public
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;

GRANT CONNECT ON DATABASE :"db" TO :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";

-- Tablas y secuencias que el dueño cree después (migración) quedan con permisos DML
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO :"app_user";
SQL
