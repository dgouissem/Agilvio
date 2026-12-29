#!/usr/bin/env bash
# /opt/delivery-platform/check.sh: says what is wrong; exits with 1 if anything is.
#   */5 * * * * /opt/delivery-platform/check.sh >/dev/null && curl -fsS -m 10 <HEARTBEAT_URL> >/dev/null
set -uo pipefail
cd "$(dirname "$0")" || exit 1
bad=0
problem() { echo "PROBLEM: $*"; bad=1; }

for service in web api keycloak; do
  id="$(docker compose ps -q "$service")"
  state="$(docker inspect -f '{{.State.Health.Status}}' "${id:-none}" 2>/dev/null)"
  [[ "$state" == healthy ]] || problem "$service is ${state:-not running}"
done
used="$(df --output=pcent / | tail -1 | tr -dc 0-9)"
(( used < 85 )) || problem "disk is ${used}% full"
for var in KC_HOSTNAME:keycloak.env WEB_ORIGIN:api.env API_PUBLIC_URL:api.env; do
  url="$(sed -n "s/^${var%%:*}=//p" "${var##*:}")"
  host="${url#https://}"
  echo | openssl s_client -connect "$host:443" -servername "$host" 2>/dev/null \
    | openssl x509 -noout -checkend 1209600 >/dev/null 2>&1 || problem "certificate of $host ends within 14 days, or HTTPS does not answer"
done
(( bad )) || echo "All good"
exit "$bad"
