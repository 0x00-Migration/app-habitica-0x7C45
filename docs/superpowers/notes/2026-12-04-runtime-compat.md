# Runtime compatibility (Task 8b)

Three problems seen while running the app in `acdev dev` (acdev 1.2.3, runtime `acde/1.1.1`) after Task 8. Logs and
screenshots were kept outside the project (session scratch directory); the commands below reproduce them.

## 1. Art from S3: "A payload reached EOF, but is not complete"

### Symptom

Tasks page and shops: `acdev network` shows the `image` loads of `https://habitica-assets.s3.amazonaws.com/...`
ending as `ERR ... A payload reached EOF, but is not complete. With error: None`, and `acdev console --level errors`
has one `Failed to load resource: <url>: A payload reached EOF ...` per failed load. Avatars and reward cards are
empty. `curl` of the same URLs: `HTTP/1.1 200`, `Content-Length: 415`, no `Content-Encoding`, no `Transfer-Encoding`,
no CORS headers for `Origin: http://acde.local` (the bucket allows only `https://habitica.com`).

### Evidence

1. **Not URL-specific, flaky.** Loading the same URLs one after another with `new Image()` in the page
   (`acdev eval`): `shop_armor_warrior_1.png` error, `shop_potion.png` error, `shop_armor_warrior_1.png` load,
   `shop_potion.png` error. On the first page load about half of the 17 art loads failed, different ones each time.
   Without a proxy each load took 7–30 s, and they ran one after another.
2. **fetch() is fine.** `fetch(url, { mode: 'no-cors' })` six times in a row: six `opaque` responses in 1–3 s. A
   CORS `fetch(url)` got the whole response in 1.5 s and failed only on the missing `Access-Control-Allow-Origin`
   (as it must).
3. **The bytes arrive in full.** With `acdev dev` started under `https_proxy` pointing at a logging CONNECT proxy
   (half-close aware), every art load is one TLS tunnel. For `shop_armor_warrior_1.png` the tunnel carried exactly
   the same bytes (≈745–754 up, 5850 down) when the image loaded and when it failed; in each tunnel the bucket side
   ended first (down EOF), the page side 1 ms later. So the server sent the complete response and closed; the
   runtime's loader sometimes still calls the body incomplete.
4. **Minimal repro without S3 (plain HTTP, own origin on the LAN address).** A 40-line Python server serving the
   same 415-byte PNG with `Content-Type: image/png`, `Content-Length: 415`:
   - `Connection: close` and close at once: 8/8 `new Image()` loads succeed;
   - `Connection: close`, close 200 ms after the body: 8/8 succeed, but each load takes the full 200 ms — the
     loader waits for the close, not for the 415 bytes;
   - **keep-alive** (`Content-Length`, connection left open): the request reaches the server, `acdev network` shows
     `200 (image)` and the load **never finishes** (still pending after 25 s);
   - keep-alive with `Transfer-Encoding: chunked` and the terminating `0` chunk: never finishes either;
   - after a few such hung loads, new image loads to that host are not even sent (the connections are held).
   The same keep-alive server answered `fetch(url, { mode: 'no-cors' })` at once. Request headers sent by the image
   loader: `accept: image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8`, `referer: http://acde.local/`,
   `accept-language`, `user-agent: ... acde/1.1.1`, `host`; no `Connection`, no `Accept-Encoding`, no `Range`.
5. **Same-origin loads work.** Eight parallel `new Image()` loads of `/api/v4/status` (the app's own backend): all
   finished in 31–74 ms with the full 61-byte body (then `error` only because JSON is not an image).
6. The message is ntex's `PayloadError::Incomplete(None)` (`ntex-4.9.3/src/client/h1proto.rs` is in the runtime
   binary next to the string): the runtime's HTTP/1 client for external resources.

### Root cause

A runtime bug in the loader for external resources (`<img>`, CSS images, `<link rel=stylesheet>`, fonts, sounds):
it ends a response body only at connection EOF, ignoring `Content-Length` / chunked framing. With keep-alive
servers the load hangs; when the bucket's side closes the TLS connection right after the response, the loader
often reports the body as incomplete although all bytes arrived. Hung loads keep their connections, so later
external loads stall: this is also what Task 7 saw with the Google Fonts stylesheet. `fetch()` and same-origin loads
are not affected. Nothing in the client's way of requesting art (CSS `background-image` vs `<img>`, `crossorigin`)
changes which loader is used, so a client-only change cannot avoid it.

### Fix

Art is loaded same-origin: patch `0011-art-through-backend` adds a Vite plugin that rewrites
`https://habitica-assets.s3.amazonaws.com/` to `/habitica-assets/` in the built JS and CSS, and
`src/backend/art-proxy.ts` (installed in front of upstream's Express handler) streams
`/habitica-assets/<key>` from the bucket: GET/HEAD only, keys limited to `[A-Za-z0-9_.%/-]` without `..` or empty
segments, `If-None-Match` / `If-Modified-Since` passed on, `Content-Type`, `Content-Length`, `ETag`,
`Last-Modified` passed back, bucket 403 (missing key) → 404, failure → 502, 30 s limit → 504; error answers are empty with `Content-Length: 0`, redirects are not followed. Nothing is cached or
written; the art is neither shipped nor stored.

### After the fix

Fresh start, tasks page: 17 of 17 `image` loads `200 http://acde.local/habitica-assets/mobileApp/images/...`
(1–4.6 s each, the bucket's latency); `acdev network --failed`: no requests; `acdev console --level errors`: no
entries. Avatar and reward art visible on the tasks page and in Shops > Market. The only external load left on the
page is Stripe's `https://js.stripe.com/v3/` script (payments are hidden, patch 0008), which stays open and does not
log an error.

## 2. Settings > General rows invisible: `display: contents`

The settings rows are components whose root is `<div class="d-content">` holding `<tr>`s, placed inside a `<table>`;
`.d-content { display: contents }` (`assets/scss/misc.scss`) makes the rows the table's rows in browsers. The page
runtime does not support `display: contents`, so the wrappers were blocks inside the table and every row had no height
(the rows were in the accessibility tree only). `grep -rn "display: *contents\|d-content"` over
`website/client/src` finds the one rule (used by 18 setting rows on Settings > General and Site Data) and one inline
`style="display: contents"` in the admin blocker form (`<td>`s wrapped in a `<div>` inside the caller's `<tr>`).

Fix (patch `0012-no-display-contents`): `.d-content` is `display: table-row-group` (a `<tbody>`-like group: the same
layout in browsers and in the runtime); the blocker form's root is the `<tr>` itself, and the blocker list renders the
form or a plain row per blocker.

After: Settings > General shows every row (Username … Delete Account, Language, Date Format, Day Start Adjustment,
…). Date Format changed MM/dd/yyyy → yyyy/MM/dd with Edit / Save (`PUT /api/v4/user` 200), `acdev stop`, a new
`acdev dev`: the row still shows yyyy/MM/dd. No console errors.

## 3. 404 for `/api/v4/groups/party/members` without a party

Upstream behaviour, not a runtime problem. The header (`components/header/index.vue`) loads the party members on
creation only when `user.party._id` is set, but its `habitica:party-updated` handler force-loads them
unconditionally, and that event is emitted after every sync (`mixins/sync.js`: the header's Sync button, task and
column actions that sync) and after a party spell (`mixins/spells.js`). For a user in no party the server answers 404
(party not found); nothing catches the axios rejection, so the console gets `Unhandled promise rejection: AxiosError:
Request failed with status code 404`.

Reproduced on a client built without the fix: a fresh user (registered through the UI and through the API) loads the
tasks page without the request; clicking Sync (or emitting `habitica:party-updated`) gives
`GET 404 /api/v4/groups/party/members?includeAllPublicFields=true` and the unhandled rejection.

Fix (patch `0013-party-members-without-party`): the handler returns when the user has no party; server semantics are
unchanged.

After: fresh user → tasks page → Sync and `habitica:party-updated`: no members request, `acdev network --failed` and
`acdev console --level errors` empty. After creating a party (`POST /api/v4/groups`, 201) and reloading, the members
load (`GET 200 .../party/members`, 3086 B) on creation and again on `habitica:party-updated`; the store holds the member.

# Runtime compatibility (Task 9, end-to-end tests)

Found while writing `e2e/core.e2e.ts` (acdev 1.2.3, runtime `acde/1.1.1`). Each was reproduced with a few injected
elements or listeners through `acdev eval` in a running session, before and after the fix.

## 4. Modals invisible: fixed elements inside a 0×0 absolute box

bootstrap-vue renders every `b-modal` as `<div id="…___BV_modal_outer_" style="position: absolute; z-index: 1040">`
(0×0) holding the `.modal` (fixed, full viewport, `overflow-y: auto`) and the `.modal-backdrop` (fixed). In the runtime
the modal was open (`display: block`, `.show`, opacity 1), took the clicks (`act` on things under it said "covered by
another element") and was in the semantic tree, but nothing was drawn: the avatar setup after registering, the task
editor, the party creation dialog and the confirm boxes of patch `0005` were all invisible. With the wrapper's style
changed in place: `position: absolute` (as shipped) and `position: relative` are not drawn; `position: fixed` (0×0),
`position: static`, and absolute at full size are drawn. Fix (patch `0015-modal-fixed-wrapper`): the wrapper is
`position: fixed` at the top left; it keeps its z-index, so the stacking of modals is unchanged.

## 5. `visibility: visible` inside `visibility: hidden` is not drawn

Repro: `<div style="visibility:hidden"><div style="visibility:visible">B</div></div>` draws nothing (browsers draw B).
intro.js (the guide tours) relies on it: the tooltip is visible inside a hidden reference layer. On the first visit of
the tasks page and of a new party page the overlay (z-index 999999, `exitOnOverlayClick: false`) covered everything
and the tooltip with its "Let's Go!" button was invisible: the page could only be freed with Escape. Fix (patch
`0016-intro-tooltip-visible`): the reference layer is visible with `pointer-events: none`, the tooltip takes clicks.

## 6. No `keypress` for Enter

A listener on the quick-add textarea saw, for `act … key Enter` and for raw `acdev input` key events: `keydown:Enter`,
`input`, `keyup:Enter` (a letter key gets `keydown`, `keypress`, `input`, `keyup`). The client has 38
`@keypress.enter` handlers (quick add, task editor, checklist, filters, chat autocomplete …), so Enter did nothing in
any of them. Fix (patch `0017-enter-keypress`): in the runtime only (user agent `acde/`), a `keypress` is dispatched
for Enter after the `keydown` handlers (not when the keydown was cancelled or during IME composition; a cancelled
keypress cancels the keydown).

## 7. Implicit form submission where browsers have none

Repro: a form with two text inputs and a `type=button` button only; Enter in the first input fired `submit` in the
runtime (the HTML standard: no submit button and more than one field blocking implicit submission → no submission).
`preventDefault()` on the keydown stops it. The task editor is such a form: Enter in "New checklist item" saved and
closed the editor (`PUT /api/v4/tasks/<id>`) instead of adding the item. Fix (patch `0018-implicit-submission`): in the
runtime only, Enter is cancelled in that case and when the default submit button is disabled.

## 8. A redirected navigation keeps the requested URL

`location.href = '/logout-server?redirectToLogin=true'`: the server answers 302 to `/login` (`fetch(…, { redirect:
'manual' })` shows it), the runtime loads the target document, but `location.href` stays
`/logout-server?redirectToLogin=true`, so the client router showed "page not found" after every log out. Fix (patch
`0019-logout-without-redirect`): the client requests `/logout-server` with `fetch()` (same cookie, same server effect)
and then loads `/` or `/login` itself. The other server redirect of `top-level/auth.js` (the password-reset link from
an e-mail) is not reachable here: no e-mail is sent.

## 9. Avatar setup reopens after Finish (upstream race)

Not a runtime bug, but it showed up in most test runs: after Finish the server has `flags.welcomed: true` and the store
`false`. `done()` in `creatorIntro.vue` creates the starter tasks (`POST /api/v4/tasks/user`); that response bumps the
user version by more than one, so the interceptor in `app.vue` starts `GET /api/v4/user`; then `done()` sets the flag
in the store and saves it. The GET was served before the save and answers after it, putting `false` back; the next
user change runs `checkUserAchievements`, which opens the dialog again on its last page with `loading` still set, so
without a Finish button. Fix (patch `0020-welcomed-after-sync`): load the user once more after the flag is saved.
Checked by reading the flag in the store for 10 s after registering (false before, true after) and by the
registration test, which adds a task afterwards and expects no dialog.

## 10. The "Complete" To Do list empties after a sync (upstream)

Also not a runtime bug. `tasks:fetchUserTasks` with `forceLoad` (the Sync button, and the sync the `app.vue`
interceptor starts when the user version jumps, e.g. after scoring) replaces the store's tasks with `/tasks/user`,
which has no completed To Do's; the ones `tasks:fetchCompletedTodos` had added are dropped, and the Complete list shows
"These are your To Do's" until the filter is chosen again. The clear-completed test hit it in two of five full runs
(checking a To Do, then Complete at once: the sync started by the score answered after the completed list). Fix
(patch `0021-completed-todos-after-sync`): after a forced reload, load the completed To Do's again when they had been
loaded. Regression check in the test: with the Complete list shown, Sync, and the completed To Do is still there.

## 11. Test tooling (not app bugs; worked around in `e2e/helpers.ts`)

- **Storage in `acdev test` sessions is per page load**: `localStorage`, `sessionStorage` and cookies are empty again
  after a reload or navigation (`ACDE_STORAGE` from the environment is not passed on). The tests start their own
  session with `Acde.launch({ env: { ACDE_STORAGE: <dir under the test's HOME> } })`, which keeps storage across
  reloads and across a stop and start ("restart").
- **No second window in a single-app session**: `acde.open('habitica')` brings the running window to the front. The
  tests run the app in a minimal desktop written to the test's HOME and open the second window from the desktop page
  with `open('habitica', null, { newWindow: true })`, which shares backend and storage as on Dopame OS.
- **Role / text locators see about the first 600 elements of a page**: on the tasks page (≈ 900 elements) nothing in a
  dialog (bootstrap-vue appends them to `<body>`) is found by `getByRole` / `getByText`, although `acde.snapshot()`
  shows it; buttons injected at the start of `<body>` are found, at the end not. A locator scoped to an element
  (`page.locator('[role="dialog"]').getByRole('button', { name: 'Next' })`) searches that subtree and finds them.
- **Bootstrap custom checkboxes are not in the semantic tree** (`opacity: 0`), so the registration's terms checkbox and
  the tag filter checkboxes are clicked through their label text.
