# Habitica for Dopame OS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Habitica v5.53.1 runs as a Dopame OS app that passes all 5 core features and the four 「优秀」 criteria, built by plain `bun install` + `acdev build` on a fresh clone.

**Architecture:** The original server is not bundled. `bun install` runs a `postinstall` script that fetches `upstream/`, applies `patches/`, installs its dependencies with Bun and builds the client and caches. A thin backend `src/server.ts` (bundled by acdev) prepares the data directory, finds MongoDB, serves a setup page if MongoDB is not ready, and otherwise loads `upstream/website/server/server.js` by a runtime path. `backend.files` ships the upstream tree.

**Tech Stack:** Bun 1.4.5, acdev 1.2.3, Express 4 + Mongoose 8 (upstream), Vue 2 + bootstrap-vue + Vite (upstream client), MongoDB 7 single-node replica set, `acdev test` for end-to-end tests, `bun test` for unit tests.

**Spec:** `docs/superpowers/specs/2026-12-04-habitica-dopame-design.md`

## Global Constraints

- Upstream pinned at `v5.53.1`, commit `02edf1ae7c298f07d681d2e5817e0fb14852f170`. Never commit changes inside `upstream/`; every change is a `patches/NNNN-*.patch`, one change per patch.
- Rebuild path the organizers use: fresh clone of main, **no submodules**, `bun install --frozen-lockfile`, then `acdev build`. The build may assume only Bun, git and network.
- Never run upstream's own `postinstall` (it runs `git config --global`). Never change global git config.
- No secrets in the repo. Session keys are generated on first start into `$ACDE_APP_DATA/secrets.json`.
- Runtime writes go only to `$ACDE_APP_DATA` (the backend's working directory). The install directory is read-only.
- Art (`habitica-images`, S3 images) is CC-BY-NC-SA: never fetched into or shipped in the package.
- MongoDB: connect with `directConnection=true`, never hard-code a replica set name. Candidate order: `settings.json` URI → `mongodb://%2Ftmp%2Fmongodb-27017.sock/habitica?directConnection=true` → `mongodb://127.0.0.1:27017/habitica?directConnection=true`.
- Page origin is `http://acde.local`; `BASE_URL=http://acde.local`.
- `confirm()` always returns `false` and `prompt()` returns `null` in Dopame pages.
- Every commit: `acdev check` and `acdev build` pass. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **MongoDB stops while the app is running** → requests fail with a readable error, backend does not crash-loop into the "4 crashes a minute" stop. Test in Task 6.
2. **Second launch with an existing data directory** (secrets, settings, content cache already there) → same session keys reused, user still logged in. Test in Task 6 and Task 10.
3. **Registration with a username or email already taken** → the upstream error message shows in the form, no unhandled rejection in the backend log. Test in Task 9.
4. **Redeeming a reward with exactly 10 gold vs 9.99 gold** → 10 succeeds and leaves 0; below 10 fails with a message, gold unchanged. Test in Task 9 (core feature 3).
5. **`bun install` run twice in a row** (developer and CI cache case) → second run skips finished steps and succeeds. Test in Task 3.

---

### Task 1: Spike — prove the build path

Throwaway; findings recorded, code not kept unless stated.

**Files:**
- Create: `docs/superpowers/notes/2026-12-04-spike.md` (findings, kept)

- [ ] **Step 1:** In a scratch copy of the repo, add `"postinstall": "echo POSTINSTALL_RAN > .postinstall-proof"` to the root `package.json`, run `bun install --frozen-lockfile`. Expected: `.postinstall-proof` exists. If not, try `"prepare"`; if neither runs, record it — the fallback is `"framework": "script"` (spec 7.2).
- [ ] **Step 2:** In the scratch copy, create `vendor/node_modules/foo/index.js` with a symlink `vendor/node_modules/.bin/foo -> ../foo/index.js` (executable), set `"backend": { "entry": "src/server.ts", "files": ["vendor"] }`, entry `"/"`, and a `src/server.ts` that does `const p = join(import.meta.dir, '..', '..', 'vendor/node_modules/foo/index.js'); await import(p)` and serves `/` with `Bun.serve`. Run `acdev build`. Expected: `.acde/backend/vendor/node_modules/foo/index.js` exists, `.bin/foo` is still a symlink, and the bundle does not contain foo's code. Record the exact relative path from `backend/src/server.js` to `backend/vendor`.
- [ ] **Step 3:** `acdev dev --headless` on the scratch copy, `acdev eval <id> 'document.body.innerText'`. Expected: the page served by the backend at `/`. Record whether entry `"/"` + backend works with no `index.html`.
- [ ] **Step 4:** In real `upstream/` (after `scripts/patches.sh reset`), run `bun install --ignore-scripts` with `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://.insteadOf GIT_CONFIG_VALUE_0=git://`. Expected: completes and resolves `moment-recur` from GitHub; `git config --global --list` unchanged. Record time and `du -sh node_modules`.
- [ ] **Step 5:** With Bun, run `bun --bun node_modules/.bin/gulp build:cache` in `upstream/`. Expected: `content_cache/*.json` and `i18n_cache/core/en.js` produced. If gulp fails under Bun, try `bunx --bun gulp`; record which works.
- [ ] **Step 6:** In `upstream/website/client`: `bun install --ignore-scripts`, then `BASE_URL=http://acde.local NODE_ENV=production bun --bun node_modules/.bin/vite build`. Expected: `dist/index.html`. Record any failure.
- [ ] **Step 7:** Write the findings (yes/no per step, commands that worked, sizes, the relative path from Step 2) into `docs/superpowers/notes/2026-12-04-spike.md`. **If Step 1 or Step 2 failed, stop and report to the user before Task 3.**
- [ ] **Step 8:** Commit the notes file.

### Task 2: Local MongoDB replica set for development

**Files:**
- Create: `scripts/dev-mongo.sh`

**Interfaces:**
- Produces: `scripts/dev-mongo.sh up|down|status`; MongoDB 7.0 single-node replica set on `127.0.0.1:27017` and socket `/tmp/mongodb-27017.sock`, data in a named docker volume `habitica-dev-mongo`. Used by Tasks 6, 9, 10.

- [ ] **Step 1:** Implement with docker: image `mongo:7.0`, `--replSet rs --bind_ip_all --unixSocketPrefix /tmp`, `-p 127.0.0.1:27017:27017`, `-v /tmp:/tmp` so the socket is visible on the host, `up` waits until `rs.status()` succeeds and runs `rs.initiate()` once. `--uninitialized` flag on `up` skips `rs.initiate()` (used by Task 6's auto-initiate test).
- [ ] **Step 2:** Run `scripts/dev-mongo.sh up && docker exec habitica-dev-mongo mongosh --quiet --eval 'db.hello().setName'`. Expected: `rs`.
- [ ] **Step 3:** Commit.

### Task 3: Build pipeline driven by `bun install`

**Files:**
- Create: `scripts/build-upstream.sh`
- Create: `scripts/upstream-commit` (one line: `02edf1ae7c298f07d681d2e5817e0fb14852f170`)
- Modify: `package.json` (scripts), `.gitignore`
- Create: `patches/0001-bcryptjs-and-no-heapdump.patch`
- Test: `scripts/test-build.sh`

**Interfaces:**
- Consumes: `scripts/patches.sh apply` (exists).
- Produces: after `bun install`, these exist: `upstream/node_modules` (production deps only), `upstream/content_cache/`, `upstream/i18n_cache/`, `upstream/website/client/dist/index.html`, marker `upstream/.dopame-build-stamp` containing the hash of `patches/*` + `scripts/upstream-commit`. Root scripts: `postinstall` → `sh scripts/build-upstream.sh`, `package` → `acdev build`, `dev` → `acdev dev`, `check` → `acdev check`.

- [ ] **Step 1: Write `scripts/test-build.sh`**: clones the repo's current HEAD (`git clone --no-recurse-submodules . $TMP/x`) into the scratchpad, runs `bun install --frozen-lockfile` twice, and asserts: (a) files listed under Produces exist; (b) `upstream/node_modules/bcrypt` and `upstream/node_modules/heapdump` absent, `bcryptjs` present; (c) `upstream/node_modules/gulp` absent (dev deps pruned); (d) `find upstream/node_modules -name '*.node'` lists only files whose package is in the N-API allowlist printed by the script (fail otherwise, printing offenders); (e) second run prints `build-upstream: up to date` and takes < 30 s; (f) `git config --global --list` identical before and after.
- [ ] **Step 2:** Run it. Expected: FAIL (no postinstall yet).
- [ ] **Step 3: Make patch 0001** in `upstream/` via the workflow in `patches/README.md`: `package.json` dependency `bcrypt` → `bcryptjs` (same major API: `hash`, `compare`), remove `heapdump` from `package.json`, update the import in `website/server/libs/password.js` (and any other `require('bcrypt')`), remove the `heapdump` require and `SIGUSR2` handler from `website/server/index.js`, regenerate the lockfile with `bun install --ignore-scripts` (commit whichever lockfile Bun reads; keep `package-lock.json` consistent or let Bun's `bun.lock` replace it — record choice in the patch message).
- [ ] **Step 4: Implement `scripts/build-upstream.sh`** (POSIX sh, `set -eu`), idempotent steps each skipped when already done: fetch upstream if `upstream/package.json` missing (`git submodule update --init --depth 1 upstream`, else `git clone` + `git checkout $(cat scripts/upstream-commit)` with depth 1 fetch of that commit; never `--recursive`); compare stamp, if different `scripts/patches.sh reset && scripts/patches.sh apply`; `bun install --ignore-scripts` in `upstream/` with the git URL rewrite passed via `GIT_CONFIG_COUNT` env (not global); gulp `build:cache` per Task 1 findings; client install + vite build with `BASE_URL=http://acde.local`; prune dev deps (`bun install --production --ignore-scripts`); native-addon scan as in Step 1(d); write stamp; print `build-upstream: up to date` when everything was skipped. Skip the whole script when `HABITICA_SKIP_UPSTREAM_BUILD=1`.
- [ ] **Step 5:** Add root `package.json` scripts per Produces; `.gitignore` gains nothing for `upstream/` (submodule) but keep `node_modules/`, `.acde/`.
- [ ] **Step 6:** Run `scripts/test-build.sh`. Expected: PASS.
- [ ] **Step 7:** `acdev check && acdev build`. Expected: both succeed.
- [ ] **Step 8:** Commit (`patches/0001-*`, scripts, `package.json`, `bun.lock`).

### Task 4: Patch — content cache path and no emails

**Files:**
- Create: `patches/0002-content-cache-path-from-env.patch`
- Create: `patches/0003-skip-email-without-worker.patch`
- Test: `test/upstream-patches.test.ts`

**Interfaces:**
- Produces: upstream reads `HABITICA_CONTENT_CACHE_PATH` (absolute, trailing `/` optional) in `website/server/libs/content.js`; default unchanged. `sendTxn` in `website/server/libs/email.js` returns `null` without calling `worker.sendJob` when `nconf.get('WORKER_REDIS_URL')` is empty.

- [ ] **Step 1: Write tests** in `test/upstream-patches.test.ts` (`bun test`): `content cache path follows env` — set env to a temp dir, import `upstream/website/server/libs/content.js` in a subprocess, assert `CONTENT_CACHE_PATH` equals the temp dir with trailing `/`. `sendTxn without worker resolves null` — with `IS_PROD`/`NODE_ENV=production` and no `WORKER_REDIS_URL`, `await sendTxn({ email: 'a@b.c', name: 'a' }, 'welcome')` returns `null` and no unhandled rejection is emitted (`process.on('unhandledRejection')` spy stays uncalled after a tick).
- [ ] **Step 2:** `bun test test/upstream-patches.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Make patches 0002 and 0003 (one change each).
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 5: Patch — `confirm()` → bootstrap-vue confirm box

**Files:**
- Create: `patches/0004-confirm-dialogs.patch`
- Test: `scripts/test-build.sh` gains an assertion

**Interfaces:**
- Produces: every `confirm(...)` / `window.confirm(...)` in `upstream/website/client/src` (27 call sites in 20 files, listed by `grep -rnE "window\.confirm\(|[^.a-zA-Z_\$]confirm\(" website/client/src`) replaced by `await this.$bvModal.msgBoxConfirm(message, { okTitle, cancelTitle, centered: true })`, the enclosing method made `async`. Button labels use existing i18n keys (`this.$t('yes')`/`this.$t('no')` or the closest existing pair). No `prompt(` exists (verified).

- [ ] **Step 1:** Add to `scripts/test-build.sh`: assert the grep above returns no lines after patches are applied.
- [ ] **Step 2:** Run it. Expected: FAIL listing 27 sites.
- [ ] **Step 3:** Make patch 0004. In mixins (`questActions.mixin.js`, `avatarEditUtilities.js`, `inlineSettingMixin.js`) `this` is the component, so the same call works; check each caller that awaited a sync boolean.
- [ ] **Step 4:** Run `scripts/test-build.sh`. Expected: PASS.
- [ ] **Step 5:** Commit. (Behavioral check is in Task 9's "clear completed todos" test.)

### Task 6: Thin backend

**Files:**
- Create: `src/server.ts` (entry: orchestration only)
- Create: `src/backend/paths.ts`, `src/backend/state.ts`, `src/backend/mongo.ts`, `src/backend/setup-page.ts`, `src/backend/env.ts`
- Create: `src/setup/index.html` (setup page template, Chinese + English text)
- Test: `test/state.test.ts`, `test/mongo.test.ts`, `test/env.test.ts`

**Interfaces:**
- Consumes: Task 1's recorded relative path from the built `server.js` to the shipped `upstream/`; Task 4's `HABITICA_CONTENT_CACHE_PATH`.
- Produces:
  - `paths.ts`: `upstreamRoot(): string` (works both in project and built package), `dataDir(): string` (`process.env.ACDE_APP_DATA ?? process.cwd()`).
  - `state.ts`: `loadSecrets(dir: string): Secrets` — creates `secrets.json` (mode 0600) with `SESSION_SECRET`, `SESSION_SECRET_KEY` (64 hex chars), `SESSION_SECRET_IV` (32 hex chars) using `crypto.randomBytes` on first call, returns the same values afterwards; plus any further key upstream requires (implementer checks `nconf.get` of secrets in `libs/encryption.js`, `libs/setupExpress.js`). `loadSettings(dir): { mongoUri?: string }`, `saveSettings(dir, s): void`.
  - `mongo.ts`: `candidateUris(settings): string[]` (order from Global Constraints); `probe(uri: string, timeoutMs = 2000): Promise<ProbeResult>` where `ProbeResult = { ok: true, uri } | { ok: false, reason: 'unreachable' | 'not-replica-set' | 'not-primary' | 'auth', detail: string }`; when `hello` shows a replSet-mode server that is uninitialized (`hello` has no `setName` and `isreplicaset: true`), `probe` reads `getCmdLineOpts` → `parsed.replication.replSetName` and `parsed.net.port` (default 27017), runs `replSetInitiate` with `{ _id: <replSetName>, members: [{ _id: 0, host: '127.0.0.1:<port>' }] }`, waits up to 15 s for `isWritablePrimary`, and re-probes; a server started without `--replSet` returns `not-replica-set` (no auto-fix); `findMongo(settings): Promise<ProbeResult>` tries candidates in order and returns the first ok or the most informative failure.
  - `env.ts`: `habiticaEnv(secrets, mongoUri, dataDir): Record<string,string>` — `NODE_ENV=production`, `BASE_URL=http://acde.local`, `NODE_DB_URI`, `ENABLE_CLUSTER=false`, `RATE_LIMITER_ENABLED=false`, `HABITICA_CONTENT_CACHE_PATH=<dataDir>/content_cache/`, secrets, and empty values for `WORKER_REDIS_URL`, analytics, Slack, payments, social-login keys.
  - `setup-page.ts`: `serveSetup(result: ProbeResult, onRetry: (uri?: string) => Promise<ProbeResult>): void` — listens on `PORT`, `GET *` returns the setup page with the failure reason and fix steps, `POST /__setup/retry` with optional `{ uri }` saves settings, re-probes, responds `{ ok }`; page reloads on ok.
  - `server.ts`: `ensureDirs` → `loadSecrets` → `findMongo`; if not ok `serveSetup`, and on successful retry `process.exit(0)` only after responding (runtime restarts the backend; one deliberate exit never reaches 4/min); if ok, assign `habiticaEnv(...)` into `process.env`, `import(upstreamRoot()/website/server/libs/setupNconf.js)` and call its default, then `import(upstreamRoot()/website/server/server.js)`. Import specifiers are built at runtime so the bundler does not follow them. Install `unhandledRejection`/`uncaughtException` loggers that log, not exit.
- [ ] **Step 1: Tests:** `loadSecrets twice returns identical values` and `secrets.json is mode 0600`; `candidateUris puts settings uri first then socket then tcp`; `probe unreachable on closed port returns reason unreachable within 3s`; `probe on dev replica set returns ok` (skipped when `scripts/dev-mongo.sh status` is down); `probe auto-initiates an uninitialized replSet` (uses `dev-mongo.sh up --uninitialized` on a fresh volume); `habiticaEnv sets BASE_URL to http://acde.local and never includes WORKER_REDIS_URL value`.
- [ ] **Step 2:** `bun test`. Expected: FAIL.
- [ ] **Step 3:** Implement the modules above.
- [ ] **Step 4:** `bun test`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 7: App config and first run in `acdev dev`

**Files:**
- Modify: `acde.config.jsonc`, `index.html` (delete), `src/main.js`, `src/i18n.js`, `src/locales/*` (delete — placeholder page no longer used)

**Interfaces:**
- Consumes: Task 1 findings (paths, whether `backend.files` keeps symlinks), Task 6 entry.
- Produces: `acde.config.jsonc` with `"entry": "/"`, `"multiple": true`, `"backend": { "entry": "src/server.ts", "files": [<upstream paths per Task 1>: "upstream/website/server", "upstream/website/common", "upstream/website/client/dist", "upstream/node_modules", "upstream/package.json", "upstream/content_cache", "upstream/i18n_cache", "src/setup"] }`, `"size": [1200, 800]`, icon from upstream's favicon converted to `icon.png` if licensed GPL (check `website/client/public`), else keep `applications-games`.

- [ ] **Step 1:** Update config; remove placeholder page files.
- [ ] **Step 2:** `acdev check && acdev build`. Expected: pass; `du -sh .acde` recorded in the spike notes.
- [ ] **Step 3:** With dev Mongo **down**: `acdev dev --headless`, `acdev inspect`. Expected: setup page text naming MongoDB and "not reachable".
- [ ] **Step 4:** `scripts/dev-mongo.sh up`, click the page's retry button via `acdev act`. Expected: Habitica landing/login page within 15 s; `acdev console --level errors` empty; backend log has no unhandled errors.
- [ ] **Step 5:** Commit.

### Task 8: Patch — hide removed features in the client

**Files:**
- Create: `patches/0005-hide-unavailable-features.patch`

**Interfaces:**
- Produces: no visible entry points for: social login/registration buttons (`components/auth/authForm.vue`, `registerLoginReset.vue`, `pages/settings/settingRows/loginMethods.vue`), buying gems with money / subscriptions (buy-gems modal, subscription page links), email notification settings. Gem-cost in-game purchases (with existing gems) stay.

- [ ] **Step 1:** In `acdev dev`, list each entry point with `acdev query` (buttons with text Google/Apple/Facebook, "Buy Gems", "Subscribe"). Record the list in the patch message.
- [ ] **Step 2:** Make patch 0005 (hide with `v-if="false"`-style minimal edits or a single feature flag read from `import.meta.env`, implementer's choice — one patch).
- [ ] **Step 3:** Rebuild; re-run the queries. Expected: none found.
- [ ] **Step 4:** Check external links (Help, Wiki, community): click one via `acdev act`; expected: opens in the system browser, app window stays. If it navigates the app window instead, add `patches/0006-external-links.patch` routing them through `window.open(url, '_blank')` and re-check.
- [ ] **Step 5:** Commit.

### Task 9: End-to-end tests for the 5 core features

**Files:**
- Create: `e2e/core.e2e.ts`
- Create: `e2e/helpers.ts` (`registerUser(page, suffix): Promise<{ username, password }>`)

**Interfaces:**
- Consumes: dev Mongo (Task 2) running; Tasks 3–8 built.
- Produces: `acdev test` passes; selectors by role and name only (lays groundwork for 「总管能操作」).

- [ ] **Step 1: Write tests** (unique username per run):
  - `registers a local account without email and logs back in` — register → task page visible; log out; log in → same username in header.
  - `registering a taken username shows an error` — form error visible; backend log has no unhandled rejection.
  - `completing a todo raises exp and gold and survives restart` — create habit, daily, todo; read header exp/gold; check todo; both increased; restart app session; values equal.
  - `custom reward costs 10 gold and fails when short` — create reward cost 10; raise gold to ≥ 10 in test setup through the API (create todos and `POST /api/v3/tasks/:id/score/up` with the user's `x-api-user`/`x-api-key` until `stats.gp >= 10`), then do the redeem through the UI; redeem → gold −10; when gold < 10 redeem → error notice, gold unchanged; boundary: exactly 10 → 0.
  - `checklist and tag filter` — todo with 2 checklist items and new tag; filter by tag → only that task visible.
  - `party chat visible from a second window` — create party, send message; open second window to party page → message visible.
  - `clear completed todos asks and clears` — exercises patch 0004: confirm box appears, OK clears completed todos.
- [ ] **Step 2:** `acdev test`. Expected: failures only where behaviour is genuinely missing; fix with new patches (one per cause) until PASS.
- [ ] **Step 3:** Commit.

### Task 10: 「优秀」 checks and stability

**Files:**
- Create: `scripts/quality-check.sh`
- Create: `docs/superpowers/notes/quality-evidence.md`

- [ ] **Step 1:** `scripts/quality-check.sh` runs: fresh data dir (`acdev` session with clean `ACDE_APP_DATA`) → setup page absent with Mongo up; `acdev test` twice in a row against the same database (second pass reuses data); after each pass grep backend log for `Unhandled|uncaught|Error:` and fail on hits; stop and restart MongoDB mid-session and assert the page shows an error and the backend recovers without exiting.
- [ ] **Step 2:** Run it. Expected: PASS. Paste outputs and screenshots (`acdev shot`) into `quality-evidence.md`.
- [ ] **Step 3:** Fresh-clone check: `scripts/test-build.sh` then `acdev build` in the clone, install it with `acdev install`, open it, register, log out, quit, reopen → still works.
- [ ] **Step 4:** Commit.

### Task 11: README, CI, push

**Files:**
- Modify: `README.md`, `.github/workflows/check.yml`

- [ ] **Step 1:** README per spec 7.6: remove "搭框架" banner; 「改了什么」 lists patches 0001–0005(/0006) with what/why; 「服务」 MongoDB 7.0 single-node replica set, connection order, how to change it (setup page), README MongoDB install steps marked 「验收环境已预装，可跳过」; 「安装与使用」 (build: `bun install` + `acdev build`; install; first start); 「已知问题」 (no character art offline; removed payments, social login, emails, push); 「核心功能怎么验」 matches Task 9; remove the obsolete `rs` name and static-import text.
- [ ] **Step 2:** CI: keep `bun install --frozen-lockfile` → `acdev check` → `acdev build`; add nothing unless Task 1/3 needed Node (then `actions/setup-node` pinned by SHA). Confirm `upload-artifact` handles the package size.
- [ ] **Step 3:** Push; wait for Actions. Expected: green; artifact downloadable.
- [ ] **Step 4:** Commit README if changed after CI.
