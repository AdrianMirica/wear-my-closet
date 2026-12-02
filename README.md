# Wear My Closet

Wear My Closet is a personal, mobile-first closet app. Accounts support password signup, login, recovery, profile settings, and deletion; user-facing wardrobe features are not implemented yet.

## Requirements

- Node.js 26.14.0
- pnpm 12.25.1

Node 26 does not include Corepack by default. With NVM installed, select the project version and install the pinned package manager:

```sh
nvm install 26.14.0
nvm use 26.14.0
npm install --global pnpm@12.25.1
```

## Run locally

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open <http://localhost:3000>.

## Deployment

The production deployment is available at <https://wear-my-closet.vercel.app>.
Preview deployment verification is deferred during the proof of concept.
Vercel lists deployment-specific preview URLs in the project's Deployments
dashboard; their availability and access depend on the project's settings.
The Vercel project uses Node 26.x and enables Corepack with
`ENABLE_EXPERIMENTAL_COREPACK=1` to select the pinned pnpm version. Configure
environment variables in Vercel, not in the repository.

### Account deployment

Account UI, session refresh, recovery, password changes, recovery-code rotation,
and deletion are enabled by default. Before building on Vercel, configure:

- `NEXT_PUBLIC_SUPABASE_URL`: the hosted project's URL.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: its public publishable or legacy anon key.
- `SUPABASE_SERVICE_ROLE_KEY`: the matching project's server-only service role key.

The optional switches `NEXT_PUBLIC_ENABLE_ACCOUNTS=true` and
`ENABLE_PASSWORD_RECOVERY=true` make the defaults explicit. Remove or update
any previous `false` overrides. Setting the first switch to `false` hides the
account UI and disables session refresh; setting the second to `false` disables
all four account-management endpoints. Neither switch disables signup through
Supabase's direct API. Missing credentials remain errors, not a bypass.
Public environment values are embedded at build time: redeploy after changing
them. Never prefix the service role key with `NEXT_PUBLIC_`.

Apply the migrations and configure hosted Auth as described below: password
signup enabled, email confirmation disabled, minimum eight-character passwords,
current-password verification enabled, magic links/OTP and non-MVP providers
disabled, and the no-op Send Email hook enabled. Do not configure SMTP.
After deployment, verify signup, recovery, password changes, and deletion on
the actual Vercel URL; local tests do not verify Vercel's environment or headers.

Accounts do not require wardrobe screens or image processing. Deletion does
reuse the existing Storage-cleanup backend and migrations, even when a user
has no images. The known hosted CDN revocation limitation is accepted for the
MVP as documented below; it has not been fixed.

## Languages and offline support

Romanian is the default language; use the language links in the header to switch
between Romanian and English. The app shell, hashed Next.js assets, public fonts,
icons, and localized offline fallback pages are precached after a successful
online visit. Production builds generate the Serwist service worker as part of
`pnpm build`; service worker registration is disabled in development.

Only the public app shell is currently available offline. The user-scoped
IndexedDB cache foundation and account flow are present, but
wardrobe data, synchronization, and image caching are not implemented yet; no dynamic or
authenticated HTML is cached. Install prompts are shown only in browsers that
provide the native install event; otherwise, use the browser's install or
"Add to Home Screen" menu.

Regenerate the original app icons after changing their source drawing:

```sh
python3 scripts/generate-pwa-icons.py
```

The bundled DM Sans font is licensed under the SIL Open Font License 1.1; see
`public/fonts/OFL.txt`.

## Checks

Run the checks currently configured in the project:

```sh
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm build
pnpm exec playwright install chromium
pnpm test:integration
pnpm test:e2e
pnpm format:check
```

Install the Playwright browser once. On macOS versions not supported by
Playwright's bundled Chromium, use an installed Google Chrome for both browser
test suites:

```sh
PLAYWRIGHT_USE_SYSTEM_CHROME=1 pnpm test:integration
PLAYWRIGHT_USE_SYSTEM_CHROME=1 pnpm test:e2e
```

GitHub Actions runs formatting, lint, typecheck, unit, integration and
end-to-end tests, the production build, and Supabase account tests on pushes
and pull requests to `main`.

## Configuration and cost

The current public shell does not require service credentials. The Supabase
client factories require `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` when used. Both are public values: the
server client uses the same publishable key and the user's session, not a
privileged key. Do not commit credentials or put secrets in client-side
environment variables. Local `.env.local` files are ignored by Git. The
recovery endpoints require a server-only service key; isolated tests use only
the local stack's service key.

The local Supabase CLI is pinned as a development dependency. Start Docker and
run `pnpm exec supabase start` to start the local stack; run
`pnpm exec supabase stop` to stop this project without deleting its volumes.
Apply pending local migrations with `pnpm exec supabase migration up`. The
configuration disables signup and automatic grants for new public tables.
Profile access requires an active session and confirmed recovery setup. The
account UI is enabled by default, while the isolated local Auth configuration
continues to disable public signup. This local setting does not disable hosted
signup. Household tables have no client access until sharing is implemented.
These local commands do not create hosted resources or use real user data. The
CLI's local credentials are for isolated development only.

To test profile isolation, use a local Supabase stack with this migration
applied. The test creates and removes synthetic accounts; never point it at a
hosted project. The project ID must match `supabase/config.jsonc`:

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_PROJECT_ID=wear-my-closet node tests/supabase/profile-access.mjs
```

The local Auth configuration requires passwords of at least eight characters
and the current password for password changes. A Postgres Send Email hook
discards Auth emails instead of using SMTP. Test these settings and the hook's
permissions using the local mail collector:

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_PROJECT_ID=wear-my-closet node tests/supabase/auth-configuration.mjs
```

The authenticated recovery-setup functions generate a 128-bit code and store
only its SHA-256 hash. Access remains blocked until the code is confirmed.
Before confirmation, requesting another code invalidates the previous one;
after confirmation, these functions cannot replace the code. Generation
responses use `Cache-Control: no-store`. The account UI keeps the code only in
memory and explains how to save it.
Test their behavior against the isolated local stack:

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_PROJECT_ID=wear-my-closet node tests/supabase/recovery-setup.mjs
```

Server-only recovery reservation limits attempts to five per email and 20 per
IP per 15-minute window using shared database state. A reservation restricts
private data access and allows only one operation per account. After a
confirmed Auth result, finishing the operation revokes sessions and releases
the reservation while preserving the mandatory password-change restriction. An
unknown Auth result must not be finished automatically; it requires manual
intervention.

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_PROJECT_ID=wear-my-closet node tests/supabase/recovery-reservation.mjs
```

The recovery endpoint is enabled unless `ENABLE_PASSWORD_RECOVERY=false` and
requires the server-only `SUPABASE_SERVICE_ROLE_KEY`. In production, it accepts client IP addresses
only from Vercel's `x-forwarded-for` header; other deployment environments
require a separately verified trusted-proxy integration. The endpoint returns
the same error for an invalid email or code and never caches responses.
Test the endpoint using an isolated app copy and local Supabase:

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_PROJECT_ID=wear-my-closet \
  SUPABASE_TEST_APP_DIR="$PWD" node tests/supabase/recovery-http.mjs
```

The HTTP test starts a temporary local app and proxy. Run it in an isolated
copy rather than alongside a developer server using the same build directory.
The account UI is enabled by default and requires Supabase public credentials.
The browser test leaves both activation switches unset to verify the default
behavior. Run its browser recovery flow with:

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_APP_DIR="$PWD" node tests/supabase/account-ui.mjs
```

Use an isolated copy without hosted credentials and set
`PLAYWRIGHT_USE_SYSTEM_CHROME=1` if needed. Local signup remains disabled.

After recovery, the required-password-change endpoint verifies the current
password with Auth and replaces the recovery-code hash only after Auth confirms
the change. It revokes sessions, returns the new code without caching, and
keeps private data blocked until the user signs in again and confirms the code.
If the code response is lost, the user can sign in with the new password and
request another code. If the Auth result is unknown, the operation stays
restricted and requires manual intervention.

The security settings use the same guarded password-change flow.
Regenerating a recovery code first verifies the current password and removes
the temporary reauthentication session. The old code is invalidated and
private data stays blocked until the new code is confirmed. If its response is
lost, the signed-in user can generate another code during setup.

Account deletion requires password reauthentication and
explicit confirmation. It restricts access, clears the local user cache, then
removes matching Storage objects before deleting the Auth identity. A
short-lived retry token is kept in the current tab for up to 24 hours; if it
expires, the user can sign in again to resume, or contact the administrator if
the identity was already deleted and the outcome cannot be confirmed.
Reauthenticating during deletion reuses the same operation. Concurrent
retries report success only after Storage is clear and the Auth identity is
gone. Contradictory Storage ownership blocks deletion.

The private `wardrobe-images` bucket accepts WebP at
`<owner-id>/<item-id>/<version-id>/{cutout,thumb,original}.webp`. Clients
download directly with an authenticated request, not signed URLs, and
replace a photo by writing a new version rather than overwriting a file.
Authenticated object-info requests use the same owner and session checks;
hosted Storage can use this operation when serving a private download.
Hosted CDN caching can nevertheless serve a previously downloaded object to a
revoked session, including immediately after account deletion, even with
`Cache-Control: no-store`. Direct downloads therefore do not meet the
immediate-revocation requirement. On 2026-12-02, the project owner explicitly
accepted this known limitation for the MVP and authorized account activation.
This is a risk acceptance, not a fix: an image already cached by the hosted
CDN may remain accessible after recovery, logout, or account deletion. The
exact duration has not been measured, so do not promise an immediate cutoff or
a guaranteed expiry interval. Database and application-endpoint session
checks remain enforced; signed URLs remain disabled.
Storage's final metadata write locks the same account row as deletion: it
either commits before deletion lists the files or is rejected. Local
integration tests verify that Storage discards the bytes of a rejected upload
that was already streaming, and that another user's files stay accessible.
Deleting the Auth identity also cascades to wardrobe items and custom
categories; other users' rows are not affected. Cleanup of rejected in-flight
upload bytes remains unverified against the hosted backend; the
hosted project accepted the upload guard on the managed Storage table, but its
physical temporary files cannot be inspected by these tests. Add outfit rows
to the same deletion contract when they are introduced.

The wardrobe schema supplies versioned category data and items. Built-in
category codes use the RO/EN message catalogs; a custom category inherits
placement from a built-in template. Client item removal creates a tombstone
and increments its version. The season rules flag weak suggestions for
confirmation and do not write to saved items. AI tagging is disabled.

The experimental image-preparation module is not yet connected to a camera,
gallery, processing endpoint, or Storage. In a Web Worker it checks JPEG, PNG,
and WebP input, rejects files over 25 MiB or 64 megapixels, applies orientation,
and creates a metadata-free WebP with a longest side of at most 1600 pixels.
The output is limited to 4 MiB; unsupported formats or browser APIs are errors,
not a reason to upload the original. Its SHA-256 identifies identical normalized
bytes, not every visually similar photo. Server-side validation is still
required before uploads are implemented.

An experimental color extractor groups unpremultiplied RGBA pixels with
opacity-weighted k-means in OKLab, using a bounded RGB histogram. It returns
up to three normalized suggestions from a fixed RO/EN palette and reports an
error when no visible pixels exist. The suggestions have only been tested on
synthetic images; they are not yet connected to cutout, fallback, or a color
confirmation screen. Extracting from an uncut image would include its background.

```sh
pnpm exec supabase status -o json | node tests/supabase/wardrobe-storage.mjs
```

Supabase Auth still permits a restricted user to modify Auth metadata or
change a known current password through its direct API. These operations do not
clear the restriction or grant access to private data.

```sh
pnpm exec supabase status -o json | \
  SUPABASE_TEST_PROJECT_ID=wear-my-closet node tests/supabase/required-password-change.mjs
```

For a hosted deployment, apply the migrations and configure the Send
Email hook to use `pg-functions://postgres/public/hook_send_email` in
Authentication > Hooks. Configure the password settings separately on the
hosted project; local configuration does not update hosted Auth. The local CLI
configuration does not expose the email magic-link disable flag. Before
enabling hosted signup, turn off "Enable magic links and email OTP" in the
hosted email provider settings, or set it using the Supabase Management API:

```sh
curl --fail-with-body --request PATCH \
  "https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/config/auth" \
  --header "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{"external_email_magic_link_disabled":true}'
```

Supply these variables securely; never commit the access token. Verify the
hosted settings and direct Auth endpoints before using real accounts. This
command changes only the magic-link/OTP setting, not the other Auth settings.

The locale proxy refreshes sessions with `getClaims()` and forwards updated
cookies and cache-prevention headers. The server client requires a request and
its response so these updates are returned together. Verify server-side
identity with `getClaims()`; do not authorize from `getSession()`.
Authenticated responses must never be publicly cached.

### Cache and synchronization contract

`openUserCache` creates a separate TanStack Query client for each user and
stores its cache and queued mutations under that user ID in IndexedDB. Call it
only with a verified authenticated user ID. Supply an error handler for
persistence failures, await `flush()` before leaving, and close the cache when
switching users. `clear({ discardPending: false })` refuses to remove pending
changes; `discardPending: true` requires explicit user confirmation before
logout or deletion. Acknowledgement removes a queued operation only after the
server confirms that exact mutation ID. These APIs do not themselves implement
synchronization. Logout uses `clear({ discardPending, blockNewAccess: true })`
to advance a shared IndexedDB generation, invalidate open caches in other
tabs, and block new caches for that user. Every cache write checks that
generation in the same transaction. Call `resumeUserCache(userId)` only after a
fresh, verified password sign-in; do not reopen a blocked cache with an old
session. This protects active cache instances across tabs, but does not erase
offline copies outside this cache or browser storage on other devices.

Future sync implementations must reuse the queued mutation's stable ID on
every retry and have the server apply it idempotently. Temporary failures remain
queued; permanent rejections and conflicts must be surfaced, with conflicts
resolved by the user. Advance a cursor only after a complete response is
durably applied, including tombstones. Incremental requests use the five-minute
overlap from `incrementalSince`, and deduplicate by record ID and version rather
than timestamp. On first sync, after 24 hours, after an absence at least as
long as tombstone retention, or when clocks are inconsistent, reconcile the
complete server list of IDs, versions, and deletion state against local data.
Reconciliation must also preserve unsent local changes and expose conflicts.
Retention and authoritative cursor semantics must be defined with the future
server schema; the helpers here are not a working sync engine.

The project is intended for personal, non-commercial use with a €0 operating-cost goal. Use only free tiers for any services added later, and verify their current limits before enabling them. The public shell can render without Supabase credentials; account functionality requires the configuration above.
