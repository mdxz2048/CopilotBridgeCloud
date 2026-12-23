#!/bin/sh
set -eu
umask 077
test ! -e pki
mkdir -m 700 pki
cd pki
issue() {
  name=$1; dns=$2; usage=$3
  openssl req -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -keyout "$name-ca.key" -out "$name-ca.crt" -days 100 -subj "/CN=Bridge-$name-CA" -addext 'basicConstraints=critical,CA:true' -addext 'keyUsage=critical,keyCertSign,cRLSign'
  openssl req -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -keyout "$name.key" -out "$name.csr" -subj "/CN=$dns"
  printf 'subjectAltName=DNS:%s\nextendedKeyUsage=%s\nbasicConstraints=critical,CA:false\n' "$dns" "$usage" > ext
  openssl x509 -req -in "$name.csr" -CA "$name-ca.crt" -CAkey "$name-ca.key" -CAcreateserial -days 90 -out "$name.crt" -extfile ext
  openssl verify -CAfile "$name-ca.crt" "$name.crt"
}
issue broker broker.bridge.internal serverAuth
issue mac mac.bridge.internal clientAuth
issue server ai.mddxz.top serverAuth
issue gateway pi.bridge.internal clientAuth
issue entry enrollment.bridge.internal serverAuth
issue edge gcp.bridge.internal clientAuth
mkdir mac gateway edge
cp mac.key mac.crt broker-ca.crt entry.crt entry.key edge-ca.crt server.key server.crt gateway-ca.crt mac/
cp gateway.key gateway.crt server-ca.crt gateway/
cp edge.crt edge.key entry-ca.crt broker.crt broker.key mac-ca.crt edge/
