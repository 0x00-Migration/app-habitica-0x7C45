#!/bin/sh
# The 「优秀」 stability checks against the dev MongoDB (scripts/dev-mongo.sh), in about 12 minutes:
#
#   1. the end-to-end tests (e2e/, `acdev test`) twice in a row against the same database: the second pass runs on
#      the data the first one left; after each pass every backend line of every app session is searched for
#      "unhandled", "uncaught" and "Error:", and any hit fails the check;
#   2. quality/stability.e2e.ts (HABITICA_QUALITY=1): a fresh data directory starts Habitica and not the setup page;
#      a To Do and a server-side setting survive a full quit; closing the last window shuts the backend down cleanly
#      and reopening works; MongoDB stopped and started under a running app: the page shows an error, a window opened
#      meanwhile shows the "connection lost" notice, and afterwards the API and a page action work again in the same
#      backend process.
#
#   scripts/quality-check.sh
#
# QUALITY_OUT   where the logs and screenshots go (default: a new mktemp -d); printed at the start.
# Leaves the dev MongoDB up. Exit 0 and "quality-check: PASS" when everything passed. Run nothing else against the dev
# MongoDB meanwhile: `bun test` (test/mongo.test.ts) recreates its container, which fails the end-to-end tests.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
out=${QUALITY_OUT:-$(mktemp -d)}
mkdir -p "$out"
cd "$root"

fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

mongo_eval() { docker exec habitica-dev-mongo mongosh --quiet habitica --eval "$1"; }
users() { mongo_eval 'db.users.countDocuments()' 2>/dev/null || echo '?'; }
dangling() { docker volume ls -q -f dangling=true | wc -l; }

echo "quality-check: logs and screenshots in $out"
scripts/dev-mongo.sh up
vols0=$(dangling)

# The run's summary line, e.g. "acdev test: 9 tests in 1 file: 9 passed, 0 failed".
summary() { grep '^acdev test: [0-9]* tests* in' "$1" | tail -n 1; }
# Every test of the run ran and passed (none failed, skipped or filtered out).
all_passed() {
  _s=$(summary "$1")
  _n=$(echo "$_s" | sed -n 's/^acdev test: \([0-9]*\) tests\{0,1\} in [0-9]* files\{0,1\}: \([0-9]*\) passed, 0 failed$/\1 \2/p')
  [ -n "$_n" ] && [ "${_n% *}" = "${_n#* }" ]
}

# Backend lines of the saved session logs that name an error (the runtime prefixes them with "[habitica#backend]").
bad_lines() { # $1 = logs dir, $2 = pattern
  if [ -d "$1" ]; then grep -h 'habitica#backend' "$1"/*.log 2>/dev/null | grep -E "$2" || true; fi
}

# Uncaught errors ("page error") and unhandled rejections of the pages, from any line of the saved session logs.
page_errors() { # $1 = logs dir
  if [ -d "$1" ]; then grep -h -E 'page error|[Uu]nhandled rejection' "$1"/*.log 2>/dev/null || true; fi
}

for n in 1 2; do
  before=$(users)
  t0=$(date +%s)
  dir="$out/pass$n"
  mkdir -p "$dir"
  if HABITICA_E2E_LOGS="$dir/logs" HABITICA_E2E_EVIDENCE="$dir/evidence" acdev test e2e/ > "$dir/test.log" 2>&1 \
    && all_passed "$dir/test.log"; then
    pass "pass $n: $(summary "$dir/test.log") ($(($(date +%s) - t0)) s)"
  else
    fail "pass $n: acdev test e2e/ failed: $(summary "$dir/test.log"); see $dir/test.log"
  fi
  sessions=$(find "$dir/logs" -name '*.log' 2>/dev/null | wc -l)
  hits=$(bad_lines "$dir/logs" '[Uu]nhandled|[Uu]ncaught|Error:')
  if [ -z "$hits" ]; then
    pass "pass $n: no unhandled/uncaught/Error: line in the backend logs of $sessions app sessions"
  else
    fail "pass $n: backend logs name errors:"; echo "$hits" | cut -c1-300 | head -n 20
  fi
  hits=$(page_errors "$dir/logs")
  if [ -z "$hits" ]; then pass "pass $n: no page error in the logs of $sessions app sessions"
  else fail "pass $n: page errors:"; echo "$hits" | cut -c1-300 | head -n 20; fi
  echo "      users in the database: $before before, $(users) after"
done

# Pass 2 ran on the same database as pass 1: every user pass 1 created is still there (counted above).

dir="$out/stability"
mkdir -p "$dir"
t0=$(date +%s)
if HABITICA_QUALITY=1 HABITICA_QUALITY_OUT="$dir/shots" HABITICA_E2E_LOGS="$dir/logs" HABITICA_E2E_EVIDENCE="$dir/evidence" \
  acdev test quality/stability.e2e.ts --timeout 400000 > "$dir/test.log" 2>&1; then
  pass "stability: $(summary "$dir/test.log") ($(($(date +%s) - t0)) s)"
else
  fail "stability: $(summary "$dir/test.log"); see $dir/test.log"
fi
all_passed "$dir/test.log" || fail "stability: not every check ran and passed"
sed -n 's/^quality: /      /p' "$dir/test.log"
hits=$(bad_lines "$dir/logs" '[Uu]nhandled|[Uu]ncaught')
if [ -z "$hits" ]; then
  pass "stability: no unhandled/uncaught line in the backend logs (MongoDB errors while it was stopped are expected: $(bad_lines "$dir/logs" 'Error:' | wc -l) lines)"
else
  fail "stability: backend logs name unhandled errors:"; echo "$hits" | cut -c1-300 | head -n 20
fi
# While MongoDB is down the page's requests fail with 500: Habitica shows its error notice, and the store action that
# made the request leaves an unhandled rejection (upstream catches none of them). Those are expected; nothing else.
expected=$(page_errors "$dir/logs" | grep -c 'AxiosError: Request failed with status code 5[0-9][0-9]' || true)
hits=$(page_errors "$dir/logs" | grep -v 'AxiosError: Request failed with status code 5[0-9][0-9]' || true)
if [ -z "$hits" ]; then pass "stability: no page error other than $expected failed API request(s) while MongoDB was down"
else fail "stability: page errors:"; echo "$hits" | cut -c1-300 | head -n 20; fi

# MongoDB was stopped and started again by the stability test: it must be up, and recreating the container must not
# have left anonymous volumes behind (dev-mongo.sh removes them with the container).
if scripts/dev-mongo.sh status >/dev/null 2>&1; then pass "dev MongoDB is up: $(scripts/dev-mongo.sh status)"
else fail "dev MongoDB is not up"; scripts/dev-mongo.sh up; fi
vols1=$(dangling)
if [ "$vols1" -le "$vols0" ]; then pass "no new dangling docker volumes ($vols0 before, $vols1 after)"
else fail "dangling docker volumes grew from $vols0 to $vols1"; fi

if [ $fails = 0 ]; then echo "quality-check: PASS"; else echo "quality-check: FAIL ($fails)"; exit 1; fi
