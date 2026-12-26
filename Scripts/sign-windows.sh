#!/usr/bin/env bash
# Tauri passes the executable or installer as the second argument. Only
# replace it once the local test certificate verifies the signed copy.
set -euo pipefail
identity=$1
binary=$2
scratch=$(mktemp -d "$(dirname "$binary")/.authenticode.XXXXXX")
trap 'rm -f "$scratch/signed.exe"; rmdir "$scratch"' EXIT
osslsigncode sign -certs "$identity/cert.pem" -key "$identity/key.pem" \
    -h sha256 -n "MergeRight" -in "$binary" -out "$scratch/signed.exe"
osslsigncode verify -CAfile "$identity/cert.pem" -in "$scratch/signed.exe"
mv -f "$scratch/signed.exe" "$binary"
