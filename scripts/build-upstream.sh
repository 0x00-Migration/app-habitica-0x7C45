#!/bin/sh
# Fetch, patch and build the original project in upstream/. Run by the root package.json "postinstall", so a plain
# `bun install` (CI: `bun install --frozen-lockfile` on a clone without submodules) produces everything the app ships:
#
#   upstream/node_modules                        production dependencies only (installed with --ignore-scripts)
#   upstream/website/transpiled-babel/           server, Babel production build (what NODE_ENV=production loads)
#   upstream/website/common/transpiled-babel/    common, Babel production build
#   upstream/i18n_cache/                         browser i18n scripts (gulp cache:i18n)
#   upstream/website/client/dist/                client (vite build); website/client/node_modules is deleted afterwards
#   upstream/.dopame-build-stamp                 hash of the inputs below; when it matches, the build is skipped
#
# Stamp inputs: patches/*.patch, scripts/upstream-commit, this script, the Bun version.
# content_cache/ is NOT built (164 MB; generated at run time).
# HABITICA_SKIP_UPSTREAM_BUILD=1 skips everything.
set -eu

if [ "${HABITICA_SKIP_UPSTREAM_BUILD:-0}" = 1 ]; then
  echo "build-upstream: skipped (HABITICA_SKIP_UPSTREAM_BUILD=1)"
  exit 0
fi

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
up="$root/upstream"
client="$up/website/client"
stamp="$up/.dopame-build-stamp"
commit=$(tr -d ' \n' < "$root/scripts/upstream-commit")
url=https://github.com/HabitRPG/habitica.git

# Native addons allowed in upstream/node_modules: shell patterns matched against the package name. Each .node file
# must also be N-API (exports napi_register_module_v1), which Bun loads; addons built against Node's V8 ABI are not.
# @msgpackr-extract/msgpackr-extract-*: optional fast path of msgpackr (bullmq); prebuilt per platform (Bun installs
# only the one for the current os/cpu, e.g. -linux-x64, -darwin-arm64). On linux-x64 all four .node files
# (napi/abi115 x glibc/musl) export napi_register_module_v1.
NAPI_ALLOWLIST='@msgpackr-extract/msgpackr-extract-*'

log() { echo "build-upstream: $*"; }
die() { echo "build-upstream: ERROR: $*" >&2; exit 1; }

retry() { # retry <command...>: up to 4 attempts (network to GitHub/npm is sometimes flaky)
  n=1
  until "$@"; do
    [ $n -ge 4 ] && return 1
    log "attempt $n failed: $*; retrying in $((n * 5)) s"
    sleep $((n * 5))
    n=$((n + 1))
  done
}

sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }

inputs_hash() {
  (
    cd "$root"
    for f in patches/*.patch scripts/upstream-commit scripts/build-upstream.sh; do
      [ -e "$f" ] || continue
      echo "== $f"
      cat "$f"
    done
    echo "== bun $(bun --version)"
  ) | sha256
}

outputs_present() {
  [ -d "$up/node_modules" ] &&
    [ -s "$up/website/transpiled-babel/server.js" ] &&
    [ -s "$up/website/common/transpiled-babel/index.js" ] &&
    [ -s "$up/i18n_cache/core/en.js" ] &&
    [ -s "$client/dist/index.html" ]
}

# git:// and ssh:// GitHub URLs -> https, for this process tree only (never the global git config).
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=git://github.com/
export GIT_CONFIG_KEY_1=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_1=ssh://git@github.com/

# 1. Fetch upstream at the pinned commit (only if it is not checked out yet; never --recursive).
if [ ! -f "$up/package.json" ]; then
  if git -C "$root" rev-parse --git-dir >/dev/null 2>&1 && git -C "$root" ls-files --stage upstream | grep -q '^160000'; then
    gitlink=$(git -C "$root" ls-files --stage upstream | cut -d' ' -f2)
    [ "$gitlink" = "$commit" ] || die "submodule upstream points at $gitlink but scripts/upstream-commit says $commit"
    log "fetching upstream (git submodule update --init --depth 1)"
    retry git -C "$root" -c http.version=HTTP/1.1 submodule update --init --depth 1 upstream ||
      die "could not fetch the upstream submodule"
  else
    log "fetching upstream $commit from $url"
    rm -rf "$up"
    git init -q "$up"
    git -C "$up" remote add origin "$url"
    retry git -C "$up" -c http.version=HTTP/1.1 fetch -q --depth 1 origin "$commit" || die "could not fetch $commit"
    git -C "$up" checkout -q --detach FETCH_HEAD
  fi
fi
head=$(git -C "$up" rev-parse HEAD)
[ "$head" = "$commit" ] || die "upstream/ is at $head, expected $commit (scripts/upstream-commit)"

# 2. Up to date?
want=$(inputs_hash)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] && outputs_present; then
  log "up to date"
  exit 0
fi

start=$(date +%s)
rm -f "$stamp"

# 3. Patches on a clean tree. reset also removes untracked files such as stray bun.lock files (ignored build outputs
# are kept and rebuilt below).
"$root/scripts/patches.sh" reset
"$root/scripts/patches.sh" apply
rm -rf "$up/content_cache" # not part of the build (see top); remove one left by a manual gulp build:cache

# 4. Server dependencies (all, gulp and Babel are needed for the build). --frozen-lockfile installs exactly what the
# patched package-lock.json pins, fails if it does not match package.json, and writes no bun.lock.
# node_modules is recreated so packages removed by a patch do not linger (bun install does not delete them).
log "installing upstream dependencies"
rm -rf "$up/node_modules" "$up/bun.lock" "$up/bun.lockb"
(cd "$up" && retry bun install --frozen-lockfile --ignore-scripts) || die "bun install in upstream/ failed"

# 5. Babel production build of server and common. Under Bun gulp may report "The following tasks did not complete"
# (the stream end is not signalled) and exit non-zero although every file was written, so the exit status is
# ignored and the output is checked instead: one transpiled file per source file.
log "gulp build:babel"
rm -rf "$up/website/transpiled-babel" "$up/website/common/transpiled-babel"
(cd "$up" && NODE_ENV=production bun --bun node_modules/.bin/gulp build:babel) ||
  log "gulp build:babel exited with status $?; checking its output"
check_babel() { # check_babel <source dir> <output dir>
  n_src=$(cd "$up/$1" && find . -name '*.js' ! -name '.*' | wc -l)
  n_out=$( (cd "$up/$2" 2>/dev/null && find . -name '*.js' ! -name '.*') | wc -l)
  [ "$n_src" -gt 0 ] && [ "$n_src" -eq "$n_out" ] || die "$2 has $n_out .js files, expected $n_src (from $1)"
  log "$2: $n_out files"
}
check_babel website/server website/transpiled-babel
check_babel website/common/script website/common/transpiled-babel
[ -s "$up/website/transpiled-babel/server.js" ] || die "website/transpiled-babel/server.js missing"
[ -s "$up/website/common/transpiled-babel/index.js" ] || die "website/common/transpiled-babel/index.js missing"

# 6. i18n browser scripts only (cache:content is generated at run time).
log "gulp cache:i18n"
rm -rf "$up/i18n_cache"
(cd "$up" && NODE_ENV=production bun --bun node_modules/.bin/gulp cache:i18n) ||
  log "gulp cache:i18n exited with status $?; checking its output"
n_core=$( (cd "$up/i18n_cache/core" 2>/dev/null && ls) | wc -l)
n_content=$( (cd "$up/i18n_cache/content" 2>/dev/null && ls) | wc -l)
[ -s "$up/i18n_cache/core/en.js" ] && [ "$n_core" -gt 0 ] && [ "$n_core" -eq "$n_content" ] ||
  die "i18n_cache incomplete (core: $n_core files, content: $n_content files)"
log "i18n_cache: $n_core languages"

# 7. Client: its own dependencies (build-only, deleted afterwards) and vite build.
log "building the client"
rm -rf "$client/node_modules" "$client/bun.lock" "$client/bun.lockb"
(cd "$client" && retry bun install --frozen-lockfile --ignore-scripts) || die "bun install in upstream/website/client failed"
# vite replaces unset settings (nothing in config.json here) by the string 'undefined', which breaks the client:
# TRUSTED_DOMAINS is parsed with new URL() at load (a logged-in session never rendered: "Invalid URL"), and
# CONTENT_SWITCHOVER_TIME_OFFSET becomes NaN in the content schedule (the shops threw "Object.entries" errors and
# stayed empty). Trust the page's own origin; use 0, what the backend uses when the setting is unset.
(cd "$client" && BASE_URL=http://acde.local TRUSTED_DOMAINS=http://acde.local CONTENT_SWITCHOVER_TIME_OFFSET=0 \
  NODE_ENV=production bun --bun node_modules/.bin/vite build) || die "vite build failed"
[ -s "$client/dist/index.html" ] || die "website/client/dist/index.html missing"

# Promotional art the app never shows is not shipped: static/merch (HabitRPG merchandise images; the merch page is
# commented out upstream). The build fails if the built client starts referencing it. static/presskit stays: the
# Press Kit page (footer link) shows those images and links presskit.zip.
if grep -rqE 'static/merch|/merch/' "$client/dist" --include='*.js' --include='*.css' --include='*.html'; then
  die "the built client references static/merch: it cannot be left out"
fi
rm -rf "$client/dist/static/merch"
rm -rf "$client/node_modules"

# 8. Drop dev dependencies: reinstall production dependencies only into an empty node_modules.
log "pruning dev dependencies"
rm -rf "$up/node_modules"
(cd "$up" && retry bun install --frozen-lockfile --production --ignore-scripts) ||
  die "bun install --production in upstream/ failed"

# 9. Native addons: every *.node must belong to an allowlisted package and be N-API.
allowed() { # allowed <package>: does it match a pattern in NAPI_ALLOWLIST?
  set -f # the patterns must not be expanded as file names
  for pat in $NAPI_ALLOWLIST; do
    # shellcheck disable=SC2254
    case $1 in $pat) set +f; return 0 ;; esac
  done
  set +f
  return 1
}
is_napi() { # is_napi <file>: exports napi_register_module_v1 (ELF: nm -D; Mach-O: nm -g, with a leading _)
  if command -v nm >/dev/null 2>&1; then
    { nm -D --defined-only "$1" 2>/dev/null || nm -g -U "$1" 2>/dev/null; } | grep -Eq ' _?napi_register_module_v1$'
  else
    grep -q napi_register_module_v1 "$1"
  fi
}
bad=""
for f in $(cd "$up" && find node_modules -name '*.node' -type f | sort); do
  rel=${f#node_modules/}
  case $rel in
    @*) pkg=$(echo "$rel" | cut -d/ -f1-2) ;;
    *) pkg=$(echo "$rel" | cut -d/ -f1) ;;
  esac
  if ! allowed "$pkg"; then
    bad="$bad
  $f (package $pkg is not on the allowlist)"
    continue
  fi
  is_napi "$up/$f" && continue
  bad="$bad
  $f (not N-API: no napi_register_module_v1)"
done
[ -z "$bad" ] || die "native addons that Bun cannot load:$bad"
log "native addon allowlist: $NAPI_ALLOWLIST"

# 10. Done.
echo "$want" > "$stamp"
log "built in $(($(date +%s) - start)) s"
