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

## Languages and offline support

Romanian is the default language; use the language links in the header to switch
between Romanian and English. The app shell, hashed Next.js assets, public fonts,
icons, and localized offline fallback pages are precached after a successful
online visit. Production builds generate the Serwist service worker as part of
`pnpm build`; service worker registration is disabled in development.

Only the public app shell is currently available offline. The user-scoped
IndexedDB cache foundation is present, but wardrobe data, synchronization,
authentication, and image caching are not implemented yet; no dynamic or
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
end-to-end tests, and the production build on pushes and pull requests to
`main`.

## Configuration and cost

The current public shell does not require service credentials. The Supabase
client factories require `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` when used. Both are public values: the
server client uses the same publishable key and the user's session, not a
privileged key. Do not commit credentials or put secrets in client-side
environment variables. Local `.env.local` files are ignored by Git. No
privileged client or server secret is needed yet.

The local Supabase CLI is pinned as a development dependency. Start Docker and
run `pnpm exec supabase start` to start the local stack; run
`pnpm exec supabase stop` to stop this project without deleting its volumes.
The local configuration disables signup and automatic grants for new public
tables until the authentication and database work is implemented. No domain
tables, permissive policies, hosted resources, or real user data are created
here. The CLI's local credentials are for isolated development only.

The server client requires a request and its response so cookie updates and
Supabase's cache-prevention headers are returned together. Before adding
authentication, integrate session refresh into the existing locale proxy and
verify server-side identity with `getClaims()`; do not authorize from
`getSession()`. Authenticated responses must never be publicly cached.

### Cache and synchronization contract

`openUserCache` creates a separate TanStack Query client for each user and
stores its cache and queued mutations under that user ID in IndexedDB. Call it
only with a verified authenticated user ID. Supply an error handler for
persistence failures, await `flush()` before leaving, and close the cache when
switching users. `clear({ discardPending: false })` refuses to remove pending
changes; `discardPending: true` requires explicit user confirmation before
logout or deletion. Acknowledgement removes a queued operation only after the
server confirms that exact mutation ID. These APIs do not themselves implement
authentication, a logout flow, or synchronization. Before integrating logout,
coordinate other tabs and stop all cache writers for the same user; otherwise an
open tab could write that user's cache again after it has been cleared.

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

The project is intended for personal, non-commercial use with a €0 operating-cost goal. Use only free tiers for any services added later, and verify their current limits before enabling them. No hosted services or deployment are configured yet.
