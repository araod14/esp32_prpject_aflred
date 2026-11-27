#!/usr/bin/env bash
set -euo pipefail

commit="${1:?Falta el commit a desplegar}"
repo=/opt/esp32-monitor

[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo 'Commit inválido' >&2; exit 1; }
test -f "$repo/server/.env"
test -f "$repo/server/package-lock.json"
test "$(git -C "$repo" symbolic-ref --quiet --short HEAD)" = main
git -C "$repo" diff --quiet
git -C "$repo" diff --cached --quiet

git -C "$repo" fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
git -C "$repo" merge-base --is-ancestor "$commit" refs/remotes/origin/main
git -C "$repo" merge --ff-only "$commit"

port="$(sed -n 's/^PORT=//p' "$repo/server/.env" | tail -n 1)"
port="${port:-8080}"

npm --prefix "$repo/server" ci --omit=dev
sudo -n /usr/bin/systemctl restart esp32-monitor.service
/usr/bin/systemctl is-active --quiet esp32-monitor.service

for attempt in {1..10}; do
  status="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
    "http://127.0.0.1:$port/api/state" || true)"
  if [ "$status" = 401 ]; then
    echo "Desplegado $commit; API responde en localhost (401 esperado sin credenciales)."
    exit 0
  fi
  sleep 2
done

echo "El servicio no respondió correctamente (HTTP $status)." >&2
exit 1
