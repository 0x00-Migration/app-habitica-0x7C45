#!/usr/bin/env bash
# Local MongoDB 7.0 single-node replica set ("rs") for development and tests.
# Usage: dev-mongo.sh up [--uninitialized] | down | status
#   up                  start (idempotent) and rs.initiate() once; data in volume habitica-dev-mongo
#   up --uninitialized  fresh throwaway volume (habitica-dev-mongo-uninit), --replSet rs but NO rs.initiate()
#   down                stop and remove whichever container is running (named volumes are kept; the
#                       anonymous volumes the mongo image declares are removed with the container)
#   status              exit 0 and print replica set state if running, non-zero otherwise
set -euo pipefail

NAME=habitica-dev-mongo
IMAGE=mongo:7.0
VOL=habitica-dev-mongo
UNINIT_VOL=habitica-dev-mongo-uninit
SOCK=/tmp/mongodb-27017.sock

running() { [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)" = true ]; }

pull() {
  docker image inspect "$IMAGE" >/dev/null 2>&1 && return 0
  local i
  for i in 1 2 3 4 5; do
    docker pull "$IMAGE" && return 0
    echo "pull failed (attempt $i), retrying..." >&2; sleep 5
  done
  return 1
}

msh() { docker exec "$NAME" mongosh --quiet --eval "$1"; }

wait_for() { # $1 = mongosh expression that must succeed
  local i
  for i in $(seq 1 90); do
    msh "$1" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "timeout waiting for: $1" >&2; return 1
}

cmd_up() {
  local uninit=0 mode=normal
  case "${1:-}" in
    "") ;;
    --uninitialized) uninit=1; mode=uninitialized ;;
    *) echo "usage: $0 up [--uninitialized]" >&2; exit 2 ;;
  esac
  [ $# -le 1 ] || { echo "usage: $0 up [--uninitialized]" >&2; exit 2; }
  if running; then
    local cur
    cur=$(docker inspect -f '{{index .Config.Labels "habitica.dev-mongo.mode"}}' "$NAME" 2>/dev/null || true)
    if [ "$cur" = "$mode" ]; then echo "$NAME already running ($mode)"; return 0; fi
    echo "$NAME running in mode '${cur:-unknown}', recreating as '$mode'"
    cmd_down >/dev/null
  fi
  docker rm -fv "$NAME" >/dev/null 2>&1 || true
  pull
  local vol=$VOL
  if [ $uninit = 1 ]; then
    vol=$UNINIT_VOL
    docker volume rm -f "$UNINIT_VOL" >/dev/null
  fi
  rm -f "$SOCK" 2>/dev/null || true  # stale socket is owned by the container uid; mongod unlinks it itself on start
  # --unixSocketPrefix /tmp + -v /tmp:/tmp exposes the socket on the host;
  # --filePermissions 0777 lets the host user (not the container's mongodb uid) connect.
  docker run -d --name "$NAME" --label "habitica.dev-mongo.mode=$mode" \
    -p 127.0.0.1:27017:27017 \
    -v "$vol":/data/db -v /tmp:/tmp \
    "$IMAGE" --replSet rs --bind_ip_all --unixSocketPrefix /tmp --filePermissions 0777 >/dev/null
  wait_for 'db.adminCommand({ping:1}).ok'
  if [ $uninit = 0 ]; then
    msh 'try { rs.status() } catch (e) { rs.initiate({_id:"rs",members:[{_id:0,host:"127.0.0.1:27017"}]}) }' >/dev/null
    wait_for 'if (!db.hello().isWritablePrimary) throw 1'
    echo "$NAME up (replica set rs initialized)"
  else
    echo "$NAME up (replica set NOT initialized)"
  fi
}

cmd_down() {
  docker stop -t 20 "$NAME" >/dev/null 2>&1 || true  # graceful: mongod removes its socket
  docker rm -fv "$NAME" >/dev/null 2>&1 || true
  echo "$NAME down"
}

cmd_status() {
  running || { echo "$NAME not running" >&2; return 1; }
  msh 'try { const s = rs.status(); print("rs state: " + s.members[0].stateStr) } catch (e) { print("running, replica set not initialized: " + e.codeName) }'
}

case "${1:-}" in
  up) shift; cmd_up "$@" ;;
  down) cmd_down ;;
  status) cmd_status ;;
  *) echo "usage: $0 up [--uninitialized] | down | status" >&2; exit 2 ;;
esac
