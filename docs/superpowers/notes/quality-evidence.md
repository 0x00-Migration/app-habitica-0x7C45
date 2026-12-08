# Quality evidence: the 「优秀」 checks (task 10)

Run on 2026-12-08, Kali Linux x86_64, acdev 1.2.3 (runtime contract level 1), Bun 1.4.5, MongoDB 7.0 in docker
(`scripts/dev-mongo.sh`, single-node replica set). Code at commit `0744f45`.

The four criteria (design spec §2 G2) and where each is checked:

| Criterion | Checked by | Result |
|---|---|---|
| 一次装好 (installs in one go) | cold `scripts/test-build.sh` (fresh clone, empty bun cache), then `acdev build` + `acdev install` of that clone, driven headless (below) | pass |
| 数据不丢 (data not lost) | `quality/stability.e2e.ts` test 2; e2e "survives restart"; the installed package (below) | pass |
| 跑得稳 (stable over two passes) | `scripts/quality-check.sh`: e2e twice on one database, backend logs and page errors of every session | pass |
| README 说实话 | README updated for what this task added (stability check, outage behaviour in 已知问题); the full README pass is task 11 | partly (task 11) |

## scripts/quality-check.sh

`scripts/quality-check.sh` (about 12 minutes), final run, verbatim:

```
quality-check: logs and screenshots in /tmp/claude-1000/s/382223869728/scratchpad/qcF
habitica-dev-mongo already running (normal)
PASS  pass 1: acdev test: 9 tests in 1 file: 9 passed, 0 failed (303 s)
PASS  pass 1: no unhandled/uncaught/Error: line in the backend logs of 10 app sessions
PASS  pass 1: no page error in the logs of 10 app sessions
      users in the database: 183 before, 193 after
PASS  pass 2: acdev test: 9 tests in 1 file: 9 passed, 0 failed (303 s)
PASS  pass 2: no unhandled/uncaught/Error: line in the backend logs of 10 app sessions
PASS  pass 2: no page error in the logs of 10 app sessions
      users in the database: 193 before, 203 after
PASS  stability: acdev test: 3 tests in 1 file: 3 passed, 0 failed (106 s)
      fresh data directory /tmp/acde-test-3lH0US/home/xdg-data/acde/apps/habitica: secrets.json created, Habitica's home page shown, no setup page
      screenshot fresh-data-dir.png
      created To Do "Kept across quit" and set the display name to "Quality mxeked22" for @eekdur8gwq
      after a full quit and reopen: still logged in, the To Do and the display name are there
      screenshot data-after-reopen.png
      closed the last window: closed w1 (the windows changed)
      backend after the last window closed:
          4271.540 I acde-child-out acde::host::child: [habitica#backend] [habitica] SIGTERM: shutting down
          4307.225 I acde-child-out acde::host::child: [habitica#backend] [habitica] shut down cleanly
          4321.830 I acde acde_host: [habitica#backend] stopped
      reopened after closing the last window: logged in, To Do shown (backend starts: 2)
      backend pid 522485
      dev-mongo.sh down: habitica-dev-mongo down
      error notice visible 5587 ms after the action
      screenshot mongo-down-error.png
      a window opened while MongoDB is down shows the "MongoDB connection lost" notice
      dev-mongo.sh up: habitica-dev-mongo up (replica set rs initialized)
      API answers again 48 ms after MongoDB was up
      the notice window returned to Habitica by itself
      screenshot mongo-recovered.png
      backend recovered without exiting: still pid 522485, one "started" line
      page errors: 1, all failed API requests (status 5xx) made while MongoDB was down
PASS  stability: no unhandled/uncaught line in the backend logs (MongoDB errors while it was stopped are expected: 2 lines)
PASS  stability: no page error other than 1 failed API request(s) while MongoDB was down
PASS  dev MongoDB is up: rs state: PRIMARY
PASS  no new dangling docker volumes (5 before, 5 after)
quality-check: PASS
```

What each part means:

- **Two passes, one database.** `acdev test e2e/` ran twice in a row; the user count only grows (183 → 193 → 203), so
  pass 2 ran on the database pass 1 left. Each app session's whole log is saved (`HABITICA_E2E_LOGS`, set in
  `e2e/helpers.ts`), and every `[habitica#backend]` line is searched for `unhandled`, `uncaught` and `Error:`, every line
  for `page error` and `unhandled rejection`: no hit in 20 sessions.
- **Fresh data directory.** The session gets its own `XDG_DATA_HOME`, so `ACDE_APP_DATA` is a directory that did not
  exist: the backend creates it with `secrets.json` and Habitica's home page shows, not the MongoDB setup page.
- **Data not lost.** Registered through the UI, added a To Do with the quick-add box, changed the display name in
  Settings › Display Name (stored server-side in `profile.name`), quit the whole session (`Acde.close()`, the same as
  `acdev stop`: runtime, windows and backend gone), started it again on the same data: still logged in, the To Do and
  the display name are there (UI and `GET /api/v3/user`).
- **Closing the last window.** The backend gets SIGTERM, logs `[habitica] SIGTERM: shutting down` and `[habitica] shut
  down cleanly` within about 40 ms, and the runtime reports it `stopped` (not crashed); 0 unhandled/uncaught lines;
  opening the app again starts a new backend and the page comes back logged in with the To Do.
- **MongoDB stopped under a running app** (`scripts/dev-mongo.sh down`, then `up`): adding a To Do shows Habitica's own
  red notice "An unexpected error occurred." after about 5.6 s; the page stays Habitica's (no white screen). A window
  opened meanwhile shows the backend's bilingual "MongoDB connection lost" notice, which reloads itself every 5 s. After
  `up`: the API answers within 50 ms, a new To Do is saved and survives Sync, the notice window turns into Habitica on
  its own, and the backend is the same process (same PID, alive, one `started` line, never exited).
  Expected while MongoDB is down, and only then: 2 backend `Error:` lines (Habitica's request logger reporting the
  failed request) and 1 page error `AxiosError: Request failed with status code 500` (Habitica's store action does not
  catch the failed request after its interceptor showed the notice; upstream behaviour). The script fails on any other.
- **Docker volumes.** No new dangling volume after recreating the MongoDB container (see "Fixed" below).

Screenshots (from this run, scaled to 800 px):

| | |
|---|---|
| ![fresh data directory](quality-evidence/fresh-data-dir.png) fresh data directory: home page, no setup page | ![after quit and reopen](quality-evidence/data-after-reopen.png) after a full quit and reopen: display name "Quality …" and the To Do "Kept across quit" |
| ![MongoDB down](quality-evidence/mongo-down-error.png) MongoDB stopped: Habitica's error notice after adding a To Do | ![new window while down](quality-evidence/mongo-down-new-window.png) a window opened while MongoDB is down |
| ![recovered](quality-evidence/mongo-recovered.png) MongoDB back: same backend, the new To Do saved | ![installed package](quality-evidence/installed-reopened.png) the installed package after quit and reopen, logged back in |

## Fresh clone, build, install (step 3)

1. `TEST_BUILD_KEEP=1 BUN_INSTALL_CACHE_DIR=<empty dir> scripts/test-build.sh` on commit `1abaca9` (the code of this
   task; later commits change only a screenshot delay and docs): `test-build: PASS`, all 26 checks; run 1 (cold, empty
   bun cache) 409 s, run 2 "up to date" in 0 s, global git config unchanged.
2. In the clone: `acdev build` → `built app habitica into .acde (4.3 s)` (warning: backend 260 MB, known).
3. `XDG_DATA_HOME=<scratch>/xdg acdev install` → `installed habitica in <scratch>/xdg/acde/packages/habitica (6.2 s)`.
   A scratch `XDG_DATA_HOME` keeps the package and its data out of the real `~/.local/share` (acdev looks packages up
   in `$XDG_DATA_HOME/acde/packages`, docs: guide/install.md).
4. There is no Dopame desktop package on this machine (`acdev dev --desktop dopame` needs it), and no display. The
   installed package was opened the way the Dopame desktop opens an app: a headless `acdev` session (acdev's driver,
   `Acde.launch`) with only an empty desktop project and that `XDG_DATA_HOME`, then `open('habitica')`. The backend's
   command line proves it ran the installed copy:
   `bun --preload <scratch>/xdg/acde/packages/habitica/backend/src/acde-listen.js <scratch>/xdg/acde/packages/habitica/backend/src/server.js`,
   working directory `<scratch>/xdg/acde/apps/habitica`.
5. In it: home page with the sign-up form → registered through the UI (avatar setup, tour) → tasks page with
   `@<user>` → logged out (Log In link) → quit the whole session → started again → home page, logged out as left → logged
   in with the same user name and password → tasks page with `@<user>`. 0 unhandled/uncaught backend lines in both runs.
6. `XDG_DATA_HOME=<scratch>/xdg acdev uninstall habitica --yes` removed the package; the scratch directory, the clone
   and its `.acde` were deleted. Nothing was written under `~/.local/share/acde/packages`.

Not verified here: the app in a real Dopame OS session (no Dopame desktop package or VM image on this machine), and with
a window on a display (all runs are headless; pages render the same, on the CPU).

## Fixed in this task

- **30 s waits while MongoDB is down.** Every request waited the driver's default `serverSelectionTimeoutMS` (30 s)
  before failing: an action looked dead for 30 s. Habitica now connects with `serverSelectionTimeoutMS=5000` (thin
  layer, `withSelectionTimeout` in `src/backend/mongo.ts`; a URI that sets it keeps its own value). The notice now shows
  after about 5.6 s.
- **Endless loading screen for a window opened while MongoDB is down.** The client's first requests failed after the
  timeout and its error notices stayed hidden behind the loading screen, which never went away, not even after MongoDB
  came back. While mongoose reports the connection as disconnected, the backend now answers page requests with a short
  notice that reloads itself every 5 s (`src/backend/offline-page.ts`); API requests still go to Habitica.
- **Leaked docker volumes.** `scripts/dev-mongo.sh` and `test/mongo.test.ts` removed the mongo containers with
  `docker rm -f`, leaving the image's anonymous volumes behind on every recreate; now `docker rm -fv`. Named volumes are
  kept.

Recovery itself needed no fix: mongoose reconnects on its own and patch 0006 reopens the blocker change stream.

## Known limits

- During a MongoDB outage, changes made in an already open page are not saved (the page may show them until the next
  Sync); each one gets the error notice. In README 已知问题.
- On a full quit (`acdev stop`, `Acde.close()`) the runtime stops collecting the backend's output once it quits, so the
  log ends at `[habitica] SIGTERM: shutting down`; the clean-shutdown line is only visible when the last window closes
  while the session goes on (checked above). No backend process was left running after any quit (`pgrep`), and the
  data was intact after every reopen.
- Do not run `bun test` while the quality check runs: `test/mongo.test.ts` recreates the dev MongoDB container
  (uninitialized, then initialized again), which fails the end-to-end tests that are running.
