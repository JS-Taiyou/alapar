# A la Par

**English** | [Español](README.es.md)

> Split shared expenses with your partner, friends, or roommates — and always
> settle _a la par_ (dead even).

[![CI](https://github.com/JS-Taiyou/alapar/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/JS-Taiyou/alapar/actions/workflows/ci.yml)
![License](https://img.shields.io/badge/license-AGPLv3-blue)
![Demo](https://img.shields.io/badge/demo-live-brightgreen)

**[▶ Try the live guided demo — no signup needed](https://alapar.jorjoso.dev/demo)**
**Live app:** https://alapar.jorjoso.dev

## Project history

A la Par was born as a **Deno** project, built on Deno's own web framework
**Fresh** (Preact + server-rendered islands) and deployed on **Deno Deploy**.
When Deno's acquisition by Cloudflare was announced, the project was ported to
**Astro 7 + React 19**, deployed on Cloudflare Workers. The Fresh codebase
lives in the git history (pre-`6b9a4d3` on `main`); see
[`MIGRATION.md`](MIGRATION.md) for the port map and remaining work.

## What it is

A la Par is a full-stack expense-splitting PWA for Spanish-speaking users.
Create a group ("registro"), log expenses and payments, and the app keeps a
running balance of who owes whom — across installments, recurring charges, and
direct payments between members.

- **Groups for any context** — couples, roommates, trips; users can belong to
  multiple groups
- **Third parties (per book)** — add people who won't create an account (e.g.
  family) or accounts and places where your money goes (banks, debit/credit
  cards, savings accounts), typed as _Person_ or _Account / Place_
- **Installments & recurring charges** — tracks remaining cycles per purchase
  and ongoing subscriptions
- **Automatic balance calculation** — nets out arbitrary payments between any
  two members
- **"Corte de ejercicio" (period closing)** — archive a period's transactions
  and start with a clean slate; unsettled balances carry forward as opening
  transactions so nothing is lost
- **Instant searchable history** — search closed periods by name and revisit
  them anytime with zero-reload client transitions backed by IndexedDB
- **Bilingual UI** — Spanish/English with a per-user toggle
- **Installable PWA** — optimistic updates, IndexedDB caching (active book
  snapshots, stamp-validated history lists, and immutable closed periods),
  self-hosted fonts and build bundles cached by the service worker, and
  add-to-home-screen on Android and desktop
- **Version-polled sync** — changes from other members arrive through an
  hourly version check against an edge KV mirror (cheap: no database hit
  when nothing changed), plus an immediate refresh on app focus

## Tech stack

| Layer     | Tech                                                                       |
| --------- | -------------------------------------------------------------------------- |
| Frontend  | Astro 7 + React 19, server-rendered + hydrated components                  |
| Runtime   | Node.js 22.12+ (npm, Astro CLI; Vite 8 under the hood via Vite+)           |
| Tooling   | Vite+ (`vp`) — lint (Oxlint), format (Oxfmt), tests (Vitest)               |
| Backend   | Supabase — Postgres, Auth (email/password + Google OAuth), RLS             |
| Styling   | Tailwind CSS + DaisyUI (dark theme) + self-hosted Sora variable font       |
| Hosting   | Cloudflare Workers + Hyperdrive + KV (alapar.jorjoso.dev) — CI auto-deploy |
| Packaging | PWA (web manifest + service worker + IndexedDB cache + Web Push)           |

## Engineering highlights

- **Money math in integer cents** — the split engine and persisted balance
  deltas use exact integer-cents arithmetic, and the API validates that split
  shares sum to the transaction total before anything is stored.
- **A line for leftover cents** — a cent that cannot be divided is dealt by the
  server against a line each book keeps: whole cents only, largest remainders
  first, ties to whoever is first in line, and whoever took a cent goes to the
  back. Among n members everyone waits n − 1 turns, in an order that never
  changes; instalments take their turn from the same line.
- **Exact balance persistence** — per-user deltas are stored as `NUMERIC(12,2)`
  in a `transaction_balances` table and summed via exact SQL arithmetic,
  eliminating the 1-2 cent discrepancies that accumulate with float-based
  running totals. Multi-statement writes (transaction + payments + deltas,
  invitation joins, batch cloning) run inside DB transactions, so a partial
  failure can't leave balances drifted.
- **Low-latency edge & local-first PWA shell** — Supabase ES256/RS256 access
  tokens are verified locally on the Worker with Web Crypto + cached JWKS (no
  per-request auth round trip), Postgres reads share per-request Hyperdrive
  clients with parallel query fan-out and emit `Server-Timing` headers, and
  active book ↔ history ↔ closed-cut navigation runs inside one React shell
  backed by IndexedDB (zero Cloudflare calls for unchanged history and
  immutable closed cuts; authenticated HTML and `/api/*` stay strictly
  network-only in the service worker for privacy).
- **Sync without sticky connections** — the polling client compares a
  Postgres-sourced version stamp mirrored to Workers KV; a mismatch pays for
  one full refetch, a match costs a millisecond KV read. Own mutations
  return their stamp in the response, so they never trigger a self-refetch.
- **Security enforced in the database** — Postgres Row-Level Security isolates
  every group's data; the API layer only ever queries registries the
  authenticated user belongs to.

## Running locally

### Prerequisites

- [Node.js](https://nodejs.org) 22.12+ and npm 9.6.5+ with a local
  [PostgreSQL](https://www.postgresql.org) install — a
  [Supabase](https://supabase.com) project (free tier) is only needed for the
  full auth/billing backend

### Zero-config dev loop (no Supabase needed)

The dev server runs entirely against a local Postgres — no Supabase, no
OAuth, no Polar, no credentials:

```bash
git clone https://github.com/JS-Taiyou/alapar.git
cd alapar
npm install
npm run db:schema           # apply db/schema.sql to the local Postgres
npm run db:seed             # optional: demo users + registries
npm run dev                 # http://localhost:4321
```

On `/login`, **any password is accepted** — the email you type finds (or
creates on first sight) the account in the local database, and the session
lives in a dev-only cookie. The Google button, the password-recovery links
and all Supabase touchpoints are hidden in dev. Seeded users:
`john@example.com`, `jane@example.com`, `bob@example.com`. To iterate on
the real Supabase auth flow locally instead, set `DEV_AUTH=off` in `.env`.

The scripts (and the app) default to a local Postgres at
`postgresql://alapar:alapar@localhost:5432/alapar` — create it once with
`create role alapar login password 'alapar'; create database alapar owner alapar;`
or point `DATABASE_URL` at any local instance. Re-running `db:schema` /
`db:seed` over a populated database is a safe no-op.

**Full backend (Supabase).** Set `DATABASE_URL` to your Supabase pooler URL
plus the `SUPABASE_*` vars from `.env.example`. For the Supabase
project itself, run the migrations in `db/` in the order listed in
[`docs/DATABASE.md`](docs/DATABASE.md#migrations). Billing endpoints stay
dormant (503) without `POLAR_*` vars — the pricing page renders regardless.

### Commands

```bash
npm run dev        # dev server
npm run build      # production build (Cloudflare Workers)
npm run preview    # preview the build
npm run check      # type-check (.astro + .ts via astro check)
npm run lint       # Oxlint via Vite+ (type-aware)
npm run fmt        # Oxfmt via Vite+ (use fmt:check to verify only)
npm test           # Vitest via Vite+
npm run db:schema  # apply db/schema.sql to the local Postgres
npm run db:seed    # apply db/seed.sql (demo users + registries)
```

## Testing

```bash
npm test           # Vitest suite (614 tests, DB stubbed — no DATABASE_URL needed)
```

The suite covers the balance/splitting engine (shares always sum to the
total, deviation ≤ one cent, deterministic splits), route handlers (against a
stubbed query layer), and the migration's new runtime behavior (env accessor,
local-Postgres fallback, reimplemented CSRF). See
[`MIGRATION.md`](MIGRATION.md#tests) for the Deno→Vitest porting notes.

## Documentation

- [`MIGRATION.md`](MIGRATION.md) — Fresh → Astro port map and remaining work
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system architecture,
  directory structure, auth flow, caching, sync
- [`docs/BUSINESS_LOGIC.md`](docs/BUSINESS_LOGIC.md) — balance calculation,
  split modes, cortar/settle, carry-forward, invitations
- [`docs/DATABASE.md`](docs/DATABASE.md) — schema, tables, migrations
- [`docs/ROUTES.md`](docs/ROUTES.md) — route inventory
- [`docs/ISLANDS.md`](docs/ISLANDS.md) — interactive components
- [`docs/COMPONENTS.md`](docs/COMPONENTS.md) — presentational components
- [`docs/MONETIZATION.md`](docs/MONETIZATION.md) — Pro tier design and Polar
  runbook
- [`CHANGELOG.md`](CHANGELOG.md) — record of significant changes

_Note: `docs/*.md` still describe the Fresh architecture and are being updated
as part of the migration._

## Roadmap

- [x] Port to Astro 7 + React 19 and deploy on Cloudflare Workers
- [ ] Android release via TWA (Google Play)
- [x] Custom domain (alapar.jorjoso.dev)

## License

AGPLv3 — see [LICENSE](LICENSE).
