#!/bin/sh
# End-to-end test of the build pipeline, the way CI runs it: clone the committed HEAD WITHOUT submodules, run
# `bun install --frozen-lockfile` twice (the root postinstall fetches and builds upstream/), and check the result.
#
#   scripts/test-build.sh
#
# TEST_BUILD_TMP   work directory (default: a new mktemp -d). The clone (x/, ~1.5 GB) is deleted at the end;
#                  the logs (install-1.log, install-2.log) are kept there.
# TEST_BUILD_KEEP  set to 1 to keep the clone (for debugging).
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
work=${TEST_BUILD_TMP:-$(mktemp -d)}
mkdir -p "$work"
x="$work/x"

fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

cleanup() {
  if [ "${TEST_BUILD_KEEP:-0}" != 1 ]; then rm -rf "$x"; fi
}
trap cleanup EXIT

git config --global --list > "$work/gitconfig-before" 2>/dev/null || true

rm -rf "$x"
git clone -q --no-recurse-submodules "$root" "$x"
echo "clone of $(git -C "$x" rev-parse --short HEAD) in $x; logs in $work"

# Run 1 (cold: upstream/ is empty in the clone).
t0=$(date +%s)
if (cd "$x" && bun install --frozen-lockfile) > "$work/install-1.log" 2>&1; then
  pass "run 1: bun install --frozen-lockfile succeeded ($(($(date +%s) - t0)) s)"
else
  fail "run 1: bun install --frozen-lockfile failed ($(($(date +%s) - t0)) s); tail of $work/install-1.log:"
  tail -n 30 "$work/install-1.log"
fi

# Run 2 (warm: nothing changed, so the postinstall must skip everything).
t0=$(date +%s)
if (cd "$x" && bun install --frozen-lockfile) > "$work/install-2.log" 2>&1; then
  secs=$(($(date +%s) - t0))
  pass "run 2: bun install --frozen-lockfile succeeded ($secs s)"
else
  secs=$(($(date +%s) - t0))
  fail "run 2: bun install --frozen-lockfile failed; tail of $work/install-2.log:"
  tail -n 30 "$work/install-2.log"
fi

u="$x/upstream"
nm_dir="$u/node_modules"

# (a) the outputs exist
for f in website/transpiled-babel/server.js website/common/transpiled-babel/index.js i18n_cache/core/en.js \
  website/client/dist/index.html .dopame-build-stamp; do
  if [ -s "$u/$f" ]; then pass "(a) upstream/$f exists"; else fail "(a) upstream/$f missing or empty"; fi
done
if [ -d "$nm_dir/express" ]; then pass "(a) upstream/node_modules installed"; else fail "(a) upstream/node_modules/express missing"; fi
if [ -e "$u/content_cache" ]; then fail "(a) upstream/content_cache exists (must not be built)"; else pass "(a) no content_cache"; fi

# (b) bcrypt and heapdump replaced
for p in bcrypt heapdump; do
  if [ -e "$nm_dir/$p" ]; then fail "(b) node_modules/$p present"; else pass "(b) node_modules/$p absent"; fi
done
if [ -f "$nm_dir/bcryptjs/package.json" ]; then pass "(b) node_modules/bcryptjs present"; else fail "(b) node_modules/bcryptjs missing"; fi

# (c) dev dependencies pruned. gulp is a production dependency of upstream (package.json "dependencies"), so the
# check uses upstream's devDependencies instead.
for p in mocha chai nyc; do
  if [ -e "$nm_dir/$p" ]; then fail "(c) dev dependency node_modules/$p present"; else pass "(c) dev dependency $p pruned"; fi
done

# (d) native addons: only packages matching the allowlist patterns the build printed, and every one N-API
allow=$(sed -n 's/^build-upstream: native addon allowlist: //p' "$work/install-1.log" | tail -n 1)
echo "      allowlist printed by the build: ${allow:-<none>}"
bad=0
for f in $(cd "$u" && find node_modules -name '*.node' -type f | sort); do
  rel=${f#node_modules/}
  case $rel in @*) pkg=$(echo "$rel" | cut -d/ -f1-2) ;; *) pkg=$(echo "$rel" | cut -d/ -f1) ;; esac
  ok=0
  set -f # allowlist entries are shell patterns (e.g. @scope/name-*), not file names
  for a in $allow; do
    # shellcheck disable=SC2254
    case $pkg in $a) ok=1 ;; esac
  done
  set +f
  if [ $ok = 0 ]; then echo "      not allowlisted: $f"; bad=1; continue; fi
  if ! { nm -D --defined-only "$u/$f" 2>/dev/null || nm -g -U "$u/$f" 2>/dev/null; } | grep -Eq ' _?napi_register_module_v1$'; then
    echo "      not N-API: $f"; bad=1
  fi
done
if [ -n "$allow" ] && [ $bad = 0 ]; then pass "(d) native addons all allowlisted and N-API"; else fail "(d) native addon check"; fi

# (e) second run is a no-op
if grep -q '^build-upstream: up to date' "$work/install-2.log"; then pass "(e) run 2 printed 'build-upstream: up to date'"
else fail "(e) run 2 did not print 'build-upstream: up to date'"; fi
if [ "$secs" -lt 30 ]; then pass "(e) run 2 took $secs s (< 30 s)"; else fail "(e) run 2 took $secs s (>= 30 s)"; fi

# (f) global git config untouched
git config --global --list > "$work/gitconfig-after" 2>/dev/null || true
if cmp -s "$work/gitconfig-before" "$work/gitconfig-after"; then pass "(f) global git config unchanged ($(wc -l < "$work/gitconfig-after") lines)"
else fail "(f) global git config changed:"; diff "$work/gitconfig-before" "$work/gitconfig-after" || true; fi

# (g) the install left the clone's tracked files alone
st=$(git -C "$x" status --porcelain --ignore-submodules=dirty)
if [ -z "$st" ]; then pass "(g) clone has no changes outside upstream/"; else fail "(g) clone changed:"; echo "$st"; fi

# (h) no window.confirm()/confirm() left in the client (the page runtime's confirm() always returns false). The two
# `@click="confirm()"` template handlers call a component method of that name, not window.confirm.
left=$(cd "$u" && grep -rnE 'window\.confirm\(|[^.a-zA-Z_$]confirm\(' website/client/src | grep -v '@click="confirm()"' || true)
if [ -z "$left" ]; then pass "(h) no window.confirm() in website/client/src"; else fail "(h) confirm() still used in website/client/src:"; echo "$left"; fi

# (i) the client build: no external tracker script, promotional art that no page uses is left out (static/merch),
# the press kit (used by the Press Kit page) is kept
dist="$u/website/client/dist"
if grep -qi 'loggly' "$dist/index.html"; then fail "(i) dist/index.html still loads loggly"; else pass "(i) no loggly script in dist/index.html"; fi
if [ -e "$dist/static/merch" ]; then fail "(i) dist/static/merch present (must be removed by the build)"; else pass "(i) dist/static/merch absent"; fi
if grep -rqE 'static/merch|/merch/' "$dist" --include='*.js' --include='*.css' --include='*.html'; then fail "(i) the built client references static/merch"; else pass "(i) nothing in the built client references static/merch"; fi
if [ -s "$dist/static/presskit/presskit.zip" ]; then pass "(i) dist/static/presskit kept (the Press Kit page uses it)"; else fail "(i) dist/static/presskit/presskit.zip missing"; fi
# a setting vite did not get is baked in as the string 'undefined' and breaks the client (see build-upstream.sh)
if grep -rlE '"undefined"\.split\(","\)' "$dist/assets" >/dev/null 2>&1; then fail "(i) TRUSTED_DOMAINS was built as 'undefined'"; else pass "(i) TRUSTED_DOMAINS defined in the client build"; fi

echo "shipped sizes: node_modules $(du -sh "$nm_dir" 2>/dev/null | cut -f1), transpiled-babel $(du -sh "$u/website/transpiled-babel" 2>/dev/null | cut -f1), common/transpiled-babel $(du -sh "$u/website/common/transpiled-babel" 2>/dev/null | cut -f1), i18n_cache $(du -sh "$u/i18n_cache" 2>/dev/null | cut -f1), client/dist $(du -sh "$u/website/client/dist" 2>/dev/null | cut -f1)"

if [ $fails = 0 ]; then echo "test-build: PASS"; else echo "test-build: FAIL ($fails)"; exit 1; fi
