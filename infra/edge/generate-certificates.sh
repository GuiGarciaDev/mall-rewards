#!/bin/sh
# Generates a local certificate authority and a server certificate it signs, for the edge proxy
# (NFR-G28). Runs in a throwaway Alpine container from npm run setup, so the host needs no openssl.
set -eu

apk add --no-cache --quiet openssl >/dev/null
cd /out

openssl req -x509 -new -nodes -sha256 -days 825 \
  -newkey ec -pkeyopt ec_paramgen_curve:P-256 \
  -subj '/CN=Mall Rewards Local CA' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout ca.key -out ca.crt

openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 \
  -subj '/CN=localhost' -keyout server.key -out server.csr

cat > server.ext <<'EXTENSIONS'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1
EXTENSIONS

openssl x509 -req -sha256 -days 397 -in server.csr -CA ca.crt -CAkey ca.key \
  -CAcreateserial -extfile server.ext -out server.crt

# Without its key the CA can never sign anything else; a new certificate means a new CA.
rm ca.key ca.srl server.csr server.ext
# Nginx reads the key as its own non-root user, whatever uid owns the file on the host.
chmod 644 ca.crt server.crt server.key
if [ -n "${OWNER:-}" ]; then
  chown "$OWNER" ca.crt server.crt server.key
fi
