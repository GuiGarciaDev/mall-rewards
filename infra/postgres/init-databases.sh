#!/bin/bash
set -euo pipefail

for service in identity purchases wallet; do
  password_variable="${service^^}_DB_PASSWORD"
  password="${!password_variable:?${password_variable} is required}"

  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    -v name="$service" \
    -v password="$password" <<-'EOSQL'
	CREATE ROLE :"name" LOGIN PASSWORD :'password';
	CREATE DATABASE :"name" OWNER :"name";
	REVOKE ALL ON DATABASE :"name" FROM PUBLIC;
EOSQL
done
