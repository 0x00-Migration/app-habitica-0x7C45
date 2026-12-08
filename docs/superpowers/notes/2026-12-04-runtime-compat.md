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
