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

## Checks

Run the checks currently configured in the project:

```sh
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm format:check
pnpm build
```

For the browser smoke test, install the Playwright browser once and run:

```sh
pnpm exec playwright install chromium
pnpm test:e2e
```

On macOS versions not supported by Playwright's bundled Chromium, use an installed Google Chrome:

```sh
PLAYWRIGHT_USE_SYSTEM_CHROME=1 pnpm test:e2e
```

GitHub Actions runs formatting, lint, typecheck, unit and integration tests, and the production build on pushes and pull requests to `main`.

## Configuration and cost

This scaffold does not require service credentials. Do not commit credentials or put secrets in client-side environment variables. Local `.env.local` files are ignored by Git.

The project is intended for personal, non-commercial use with a €0 operating-cost goal. Use only free tiers for any services added later, and verify their current limits before enabling them. No hosted services or deployment are configured yet.
