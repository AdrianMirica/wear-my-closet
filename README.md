# Wear My Closet

Wear My Closet is a personal, mobile-first closet app. The current milestone establishes the application foundation; wardrobe features are not implemented yet.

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

## Languages and offline support

Romanian is the default language; use the language links in the header to switch
between Romanian and English. The app shell, hashed Next.js assets, public fonts,
icons, and localized offline fallback pages are precached after a successful
online visit. Production builds generate the Serwist service worker as part of
`pnpm build`; service worker registration is disabled in development.

Only the public app shell is currently available offline. The user-scoped
IndexedDB cache foundation and an experimental account flow are present, but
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
account UI is experimental and remaining security gates are not implemented or
verified, so this foundation is not ready for real accounts. Household tables have no client
access until sharing is implemented.
No hosted resources or real user data are created here. The CLI's local
credentials are for isolated development only.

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

The recovery endpoint is disabled unless `ENABLE_PASSWORD_RECOVERY=true` and
requires the server-only `SUPABASE_SERVICE_ROLE_KEY`. Do not enable it for real
accounts until the remaining account features and security gates are implemented and
verified. In production, it accepts client IP addresses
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
The experimental account UI is separately disabled by default; enabling it for
an isolated build requires `NEXT_PUBLIC_ENABLE_ACCOUNTS=true` as well as local
Supabase public credentials. Run its browser recovery flow with:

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

The experimental security settings use the same guarded password-change flow.
Regenerating a recovery code first verifies the current password and removes
the temporary reauthentication session. The old code is invalidated and
private data stays blocked until the new code is confirmed. If its response is
lost, the signed-in user can generate another code during setup.

Account deletion is experimental and requires password reauthentication and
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
Storage's final metadata write locks the same account row as deletion: it
either commits before deletion lists the files or is rejected. Local
integration tests verify that Storage discards the bytes of a rejected upload
that was already streaming, and that another user's files stay accessible.
Before hosted rollout, verify support for the upload guard on the managed
Storage table and repeat the cleanup test against the hosted backend.
Deletion still needs to cover wardrobe and outfit rows as they are added;
do not enable deletion for real accounts yet.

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

For a future hosted deployment, apply the migrations and configure the Send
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
hosted settings and direct Auth endpoints before using real accounts. Neither
the hook nor this command implements recovery or makes signup ready to enable.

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

The project is intended for personal, non-commercial use with a €0 operating-cost goal. Use only free tiers for any services added later, and verify their current limits before enabling them. The current deployment does not require a hosted Supabase connection.
