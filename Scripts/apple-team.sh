#!/usr/bin/env bash
# Prints the Apple team ID: DEVELOPMENT_TEAM when set, otherwise the team (the certificate's
# OU) of the unexpired Apple Development certificates in the login keychain, when they all
# belong to one team. Fails with a message otherwise.
set -euo pipefail
if [[ -n ${DEVELOPMENT_TEAM:-} ]]; then
    echo "$DEVELOPMENT_TEAM"
    exit 0
fi
pems=$(security find-certificate -a -c "Apple Development" -p 2>/dev/null || true)
teams=""
cert=""
while IFS= read -r line; do
    cert+="$line"$'\n'
    [[ $line == "-----END CERTIFICATE-----" ]] || continue
    if openssl x509 -noout -checkend 0 <<<"$cert" >/dev/null 2>&1; then
        teams+=$(openssl x509 -noout -subject <<<"$cert" | sed -nE 's/.*OU ?= ?([A-Z0-9]{10}).*/\1/p')$'\n'
    fi
    cert=""
done <<<"$pems"
teams=$(sort -u <<<"$teams" | sed '/^$/d')
case $(grep -c . <<<"$teams" || true) in
    1) echo "$teams" ;;
    0) echo "No unexpired Apple Development certificate. Set DEVELOPMENT_TEAM, or add one in Xcode > Settings > Accounts." >&2
       exit 1 ;;
    *) echo "Apple Development certificates from several teams ($(paste -sd' ' - <<<"$teams")). Set DEVELOPMENT_TEAM." >&2
       exit 1 ;;
esac
