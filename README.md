# Magic session planner API

NestJS API for managing Magic: The Gathering venues, scheduled sessions, nearby discovery, and seat allocation.

Start with the [shared development plan](../magic-session-planner-docs/README.md) and the [development roadmap](../magic-session-planner-docs/development-roadmap.md). The documentation lives in the separate `magic-session-planner-docs` repository; clone it alongside this one so relative links resolve. Use feature branches from the protected default `dev` branch and pull requests, following the [Git workflow](../magic-session-planner-docs/git-workflow.md).

## Current state (roadmap step 1, first increment)

| Area          | Implemented                                                                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework     | NestJS 12 (ESM), TypeScript strict, oxlint (type-aware), Prettier                                                                                                                                        |
| Configuration | Validated at startup (`src/config/app-config.ts`); invalid values stop the process and errors never echo values                                                                                          |
| Logging       | `nestjs-pino` JSON logs; credentials, tokens, coordinates, addresses and emails redacted; request bodies and query strings never logged; `X-Request-Id` on every response                                |
| HTTP contract | Global `ValidationPipe` (whitelist, unknown fields rejected), error envelope `{ code, message, fieldErrors?, requestId }`, 16 KiB JSON body limit (`413 PAYLOAD_TOO_LARGE`), business routes under `/v1` |
| Health        | `GET /health/live` (process only) and `GET /health/ready` (database reachable, PostGIS installed, no pending migration); `503` with minimal status when not ready                                        |
| Database      | PostgreSQL 18 + PostGIS 3.6 via Docker Compose (same major as Neon), TypeORM 1.x, explicit migration list, initial `EnablePostgis` migration; lazy connection so liveness never depends on the database  |
| OpenAPI       | `@nestjs/swagger`: Swagger UI at `/docs`, JSON at `/docs-json`, bearer scheme declared; no YAML route; both routes absent when `APP_ENV=production`; CI exports `openapi.json` as an artifact            |
| Tests         | Jest (native ESM) unit, integration and Supertest HTTP E2E suites against real PostGIS, coverage gates 80/75                                                                                             |
| CI            | GitHub Actions on standard `ubuntu-latest` runners                                                                                                                                                       |

`GET /v1/auth/providers` (public, cacheable 5 minutes) lists the enabled sign-in providers and their per-platform flow (Google native on both platforms; Apple native on iOS, browser on Android). `AuthProvidersService.requireEnabled()` refuses disabled providers with `403 AUTH_PROVIDER_DISABLED`; step 2 sign-in routes use it. Session hosting and the other feature modules arrive in later roadmap steps.

## Prerequisites

- Node.js 24 LTS (see `.nvmrc`; Node 26 also works locally) and npm 11+
- Docker with Compose v2 (for the local PostGIS database and DB test suites)

## Local setup

```bash
npm ci
cp .env.example .env          # local defaults; never commit .env
npm run db:up                 # starts postgis/postgis:18-3.6 on 127.0.0.1:5432
npm run build
npm run migration:run         # controlled step, never automatic on startup
npm run start:dev             # http://localhost:3000
```

Check it:

```bash
curl http://localhost:3000/health/live
curl http://localhost:3000/health/ready   # {"status":"ok","checks":{"database":"up","schema":"current"}}
open http://localhost:3000/docs           # Swagger UI (not in production)
```

Set `POSTGRES_PORT` before `npm run db:up` if port 5432 is taken (and update `DATABASE_URL`/`TEST_DATABASE_ADMIN_URL`). Stop the database with `npm run db:down` (data is kept in the `pgdata18` volume).

### Reaching the API from a phone or emulator

The server listens on `0.0.0.0:3000`. The Android emulator reaches the host as `http://10.0.2.2:3000`; the iOS simulator uses `http://localhost:3000`; physical devices use the computer's LAN address (for example `http://192.168.1.20:3000`) on the same network, with the OS firewall allowing inbound TCP 3000. See the app repository README for the matching app variable.

## Environment variables

| Variable                                                                                                                                  | Required                                                               | Default                                                   | Notes                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`                                                                                                                                 | yes                                                                    |                                                           | `local`, `test`, `staging` or `production`. Controls Swagger exposure; `NODE_ENV` is never used for this                                                                                                                               |
| `PORT`                                                                                                                                    | no                                                                     | `3000`                                                    |                                                                                                                                                                                                                                        |
| `DATABASE_URL`                                                                                                                            | yes                                                                    |                                                           | `postgres://` URL                                                                                                                                                                                                                      |
| `DATABASE_POOL_MAX`                                                                                                                       | no                                                                     | `5`                                                       | 1-20; keep small on serverless                                                                                                                                                                                                         |
| `DATABASE_SSL`                                                                                                                            | no                                                                     | `false`                                                   | must be `true` in staging and production                                                                                                                                                                                               |
| `DATABASE_CONNECT_TIMEOUT_MS`                                                                                                             | no                                                                     | `3000`                                                    | bounds readiness latency when the database is down                                                                                                                                                                                     |
| `LOG_LEVEL`                                                                                                                               | no                                                                     | `info`                                                    | pino level or `silent`                                                                                                                                                                                                                 |
| `AUTH_JWT_PRIVATE_KEYS`                                                                                                                   | staging/production                                                     | ephemeral locally                                         | JSON array `[{kid, privateKeyPem}]` of RS256 keys; the first signs, all verify (keep the previous key 24 h when rotating)                                                                                                              |
| `AUTH_JWT_ISSUER` / `AUTH_JWT_AUDIENCE`                                                                                                   | no                                                                     | `magic-session-planner-api` / `magic-session-planner-app` | Access token `iss` / `aud`                                                                                                                                                                                                             |
| `AUTH_HASH_KEY`                                                                                                                           | staging/production                                                     | ephemeral locally                                         | HMAC key (32+ chars) for installation and IP throttle buckets                                                                                                                                                                          |
| `GOOGLE_WEB_CLIENT_ID`                                                                                                                    | staging/production when Google is enabled                              |                                                           | Google OAuth Web client ID = expected ID token audience                                                                                                                                                                                |
| `GEOAPIFY_API_KEY`                                                                                                                        | no (lookups answer `503 GEOCODING_UNAVAILABLE` without it)             |                                                           | Geoapify Free key, server-side only: host address lookup and canonical city/timezone resolution. No paid fallback                                                                                                                      |
| `WEB_ALLOWED_ORIGINS`                                                                                                                     | no (no cross-origin access; local defaults to `http://localhost:8081`) |                                                           | Exact `https://` origins of the web app allowed by CORS, comma-separated, no wildcards ([web target](https://github.com/alessandroferraridev/magic-session-planner-docs/blob/dev/web.md))                                              |
| `APPLE_BUNDLE_ID`, `APPLE_SERVICE_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_REDIRECT_URI`, `APPLE_APP_RETURN_URL` | only when Apple is enabled                                             |                                                           | App ID (native audience), Services ID (browser audience), Team/Key IDs and the PKCS#8 Sign in with Apple key, the HTTPS callback `https://<host>/v1/auth/apple/callback`, the app return route (`magicsessionplanner[-variant]://...`) |
| `AUTH_CREDENTIAL_KEY`                                                                                                                     | only when Apple is enabled                                             |                                                           | Base64 of 32 random bytes; encrypts provider revocation credentials                                                                                                                                                                    |
| `AUTH_PROVIDERS`                                                                                                                          | no                                                                     | `google`                                                  | Enabled sign-in providers (`google`, `apple`), comma-separated, in display order. Apple is prepared in code but disabled until the Apple Developer Program is funded                                                                   |
| `EXPO_ACCESS_TOKEN`                                                                                                                       | no                                                                     |                                                           | Optional Expo access token for push sends (Vercel sensitive variable); only needed when enhanced push security is enabled on the Expo project. FCM credentials live in the Expo project, never here                                    |
| `TEST_DATABASE_ADMIN_URL`                                                                                                                 | tests only                                                             | `postgres://msp:msp_local_only@localhost:5432/postgres`   | loopback hosts only                                                                                                                                                                                                                    |

## Commands

| Command                                                         | Purpose                                                                                                              |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `npm run lint` / `npm run format:check` / `npm run typecheck`   | Static checks                                                                                                        |
| `npm run build`                                                 | Compile to `dist/` with SWC (Workflow plugin)                                                                        |
| `npm run vercel-build`                                          | Build plus the Vercel Build Output API (app + Workflow functions)                                                    |
| `npm run migration:run` / `migration:revert` / `migration:show` | Migration runner (`dist/database/migrate.js`), uses the validated config; `show` exits 2 when migrations are pending |
| `npm run openapi:export`                                        | Writes `openapi/openapi.json` with the same builder as `/docs-json` (no database needed)                             |
| `npm run test:unit`                                             | Unit specs beside the source (`src/**/*.spec.ts`) and test helpers; no database                                      |
| `npm run test:integration`                                      | `test/integration`: migrations and readiness against real PostGIS                                                    |
| `npm run test:e2e`                                              | `test/e2e`: complete Nest app over HTTP with Supertest against real PostGIS                                          |
| `npm run test:coverage`                                         | All suites with the 80% statements/functions/lines and 75% branches gates                                            |

### Database test lifecycle

Integration and E2E suites need the Compose database running (`npm run db:up`). Each suite creates its own empty database (`msp_test_<time>_<random>`, from `template0`, so PostGIS is installed by the real migration), and drops it with `WITH (FORCE)` afterwards, on success or failure. The helper refuses any non-loopback server before creating or dropping anything. Suites run with `--runInBand`. Jest runs in native ESM mode (`--experimental-vm-modules`) because NestJS 12 packages are ESM-only; import `jest`/`expect` from `@jest/globals` in specs.

### Adding a migration

Create a class in `src/database/migrations/<timestamp>-<Name>.ts` and append it to `src/database/migrations/index.ts`. Migrations are listed explicitly (no globs) so they work in compiled output, tests and bundled serverless deployments. The integration suite applies all migrations from empty, re-runs them as a no-op and reverts/re-applies the last one.

## Deployed environments

|                                                                      | Staging                                 | Production                   |
| -------------------------------------------------------------------- | --------------------------------------- | ---------------------------- |
| Vercel project (Hobby, `fra1`)                                       | `msp-api-staging`                       | `msp-api-production`         |
| Deploys from                                                         | every push to `dev` (Git integration)   | `main` (release merges only) |
| Public URL                                                           | https://msp-api-staging.vercel.app      | assigned at first release    |
| Neon project (Free, `aws-eu-central-1`, PostgreSQL 18 + PostGIS 3.6) | `msp-staging`                           | `msp-production`             |
| `APP_ENV` / Swagger                                                  | `staging` / `/docs` and `/docs-json` on | `production` / off           |

- Runtime variables live in each Vercel project (Production target): `APP_ENV`, `DATABASE_URL` (Neon **pooled** URL, sensitive), `DATABASE_SSL=true`, `DATABASE_POOL_MAX=2`, `LOG_LEVEL`. Nothing is committed.
- Preview deployments are disabled and only each project's production branch builds, so feature branches never reach a deployed database. Unique deployment URLs stay behind Vercel Authentication; only the project's production hostname is public.
- Migrations are a controlled step: run **Actions → Migrate database** (`workflow_dispatch`, choose the environment). It uses the GitHub Environment secret `DATABASE_URL_DIRECT` (Neon direct URL). Run it after merging a migration and before relying on the code that needs it; readiness reports `schema: pending` until then.
- **Staging smoke** runs on every push to `dev` (and on demand): it waits until `vars.STAGING_API_URL` serves the pushed commit (`X-Api-Revision` header on health routes), then checks liveness, readiness (`database: up`, `schema: current`), Swagger/OpenAPI exposure and the error envelope. A push with a new migration fails readiness until **Migrate database** has run, by design.
- On Vercel, `/docs` loads Swagger UI `swagger-ui-dist` (version pinned to the installed package, checked by a unit test) from jsDelivr because function bundles do not include its static files; locally it is self-hosted.
- All plans are free tiers with no billing; see the [operations policy](../magic-session-planner-docs/operations.md) for quotas.

## Authentication (roadmap step 2)

| Route (under `/v1`)                                      | Access                                | Purpose                                                                                                                                                                                |
| -------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/{provider}/start`                            | public, throttled                     | Single-use 10-minute transaction bound to the installation and an S256 code challenge; returns the nonce for the provider SDK                                                          |
| `POST /auth/{provider}/exchange`                         | public, throttled                     | Consumes the transaction, verifies the provider ID token (RS256 signature from the provider JWKS, issuer, audience, expiry, nonce), creates or resolves the account, issues tokens     |
| `POST /auth/refresh`                                     | refresh token                         | Single-use rotation; reusing a consumed token revokes the whole session                                                                                                                |
| `POST /auth/logout`, `POST /auth/logout-all`             | bearer                                | Immediate revocation                                                                                                                                                                   |
| `GET /me`, `PATCH /me`                                   | bearer, incomplete accounts allowed   | Profile/locale and onboarding: display name, 18+ declaration (cannot be withdrawn), current policy version                                                                             |
| `GET /me/auth-sessions`, `DELETE /me/auth-sessions/{id}` | bearer, incomplete accounts allowed   | Own devices; revoke one                                                                                                                                                                |
| `GET /me/identities`                                     | bearer, incomplete accounts allowed   | Linked providers, without credentials                                                                                                                                                  |
| `POST /me/identities/{provider}/start`                   | bearer                                | Single-use `link`/`unlink` transaction (with the Apple authorization URL when a browser proof is needed)                                                                               |
| `POST /me/identities/{provider}/link`                    | bearer, 5/hour/user                   | Fresh proofs (issued within 5 minutes, same transaction nonce) of the current and the new provider; `409 IDENTITY_ALREADY_LINKED` (never merges accounts) or `PROVIDER_ALREADY_LINKED` |
| `DELETE /me/identities/{provider}`                       | bearer, 5/hour/user                   | Fresh proof of the remaining provider; `409 LAST_IDENTITY`, `404 IDENTITY_NOT_LINKED`; queues the Apple grant revocation and revokes every session                                     |
| `POST /auth/apple/callback`                              | Apple form post (state = transaction) | Android browser flow: exchanges the code, verifies the Services-ID token and nonce, `303` to `APPLE_APP_RETURN_URL?code=` (one-time, 60 s) or `?error=cancelled                        | failed` |
| `POST /auth/complete`                                    | public, throttled                     | Redeems the completion code with the app-held verifier and installation                                                                                                                |
| `POST /auth/apple/notifications`                         | Apple-signed JWT                      | `consent-revoked`/`account-delete` revoke every session and drop the stored credential                                                                                                 |

- Access tokens: RS256 JWT, 15 minutes, `kid`, fixed issuer/audience; refresh tokens: 256-bit opaque secrets stored as SHA-256 hashes, 30-day inactivity and 90-day absolute session limits.
- Every protected request also checks the session and account in PostgreSQL (`@Authenticated()` guard), so logout, revocation and suspension apply immediately. Product routes additionally require completed onboarding (`403 ONBOARDING_REQUIRED`); `@AllowIncompleteOnboarding()` marks the exceptions.
- No provider email, name or avatar is stored; only issuer/subject. Nonces, challenges and installation IDs are stored as hashes.
- Throttling (PostgreSQL, shared across instances): start/exchange 10 per 10 minutes per installation and per IP bucket; refresh 60 per minute per session; `429` with `Retry-After`.
- Display names: 2-40 code points after trimming, no control/format characters, versioned impersonation filter (`src/auth/profile-rules.ts`); `422 CONTENT_NOT_ALLOWED`. Policy version `CURRENT_POLICY_VERSION` must be acknowledged.
- Provider verification uses `jose` with each provider's published JWKS. Tests inject a controlled issuer through DI (`test/support/controlled-issuer.ts`); no configuration disables verification.
- **Device E2E server** (`npm run e2e:server`, after `npm run build` and migrations, `APP_ENV=test` only): `test/e2e-server/server.mjs` starts the compiled API with controlled Google/Apple issuer keys injected through DI and adds `POST /v1/e2e/google-id-token {nonce}`, which signs a Google-shaped ID token for that nonce (optional `subject` for a second test account). It widens only its own sign-in limit (1000 per ten minutes instead of 10), because device and web E2E runs sign in many times from one address; deployed rules and their tests are unchanged. App builds made with `APP_E2E_AUTH=true` use it instead of Credential Manager, so Maestro drives signed-in journeys while the real verifier, transactions and sessions run unchanged. It lives under `test/`, is never compiled into `dist/` or deployed, and refuses to start outside `APP_ENV=test`. CI runs `npm run e2e:server:smoke` against it (start → token → exchange → `/v1/me`, and a nonce mismatch rejected).
- Coverage: authentication logic files have a 90% branch gate in `jest.config.js`.
- Retention: `npm run maintenance:retention` deletes, in bounded batches (5,000 rows per table per run), expired auth transactions, sessions 30 days after they ended (revocation, absolute limit or 30-day inactivity) with their refresh hashes, consumed refresh tokens after 30 days, throttle buckets after 24 hours, terminal command receipts after 8 days, notifications after 90 days, push associations after 90 days without a foreground registration and push diagnostics after 7 days; it also completes published games that ended over an hour ago. The **Maintenance** workflow runs it daily at 03:17 UTC on staging (production on demand once migrated).
- Apple (implemented, **disabled**: every Apple route answers `403 AUTH_PROVIDER_DISABLED` until `AUTH_PROVIDERS` includes `apple`): iOS native exchange requires the authorization code, exchanged at Apple for the refresh token kept only AES-256-GCM-encrypted (`AUTH_CREDENTIAL_KEY`, outside PostgreSQL) to revoke the grant on unlink/deletion. Unlinking queues the revocation in `provider_revocations`; it is attempted immediately and retried by the maintenance run with exponential backoff (1 minute to 24 hours). Tests use a controlled Apple client and issuer (`test/support/controlled-apple-client.ts`, `test/support/apple-env.ts`); Apple's real endpoints are never called in CI.
- Not yet: account deletion (later step), real-provider Apple smoke checks (need the Apple Developer Program).

## Places: address lookup, cities and venues (roadmap step 3)

| Route                       | Notes                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/locations/search` | Host address lookup (query 3-200 characters in the body, never logged). 10/min per user, 30/min per IP, 5/s globally (Geoapify Free)                                                                                                                                                                                |
| `GET /v1/venues/mine`       | Own saved venues with exact address/point (owner only)                                                                                                                                                                                                                                                              |
| `POST /v1/venues`           | Name 2-80, category `public_space`/`private_home` (descriptive only), address ≤ 500, exact point, optional IANA timezone and accessibility notes ≤ 500. The canonical city (provider ID, shared centroid, timezone) is resolved from the point; `422 CITY_UNRESOLVED` when none, `409 VENUE_LIMIT_REACHED` after 20 |
| `PATCH /v1/venues/:id`      | `expectedRevision` required (`409` when stale); moving the point re-resolves the city                                                                                                                                                                                                                               |
| `DELETE /v1/venues/:id`     | Removes the venue and its saved location                                                                                                                                                                                                                                                                            |

- `cities` holds one row per provider city with a `geography(Point, 4326)` centroid (GiST index): discovery will use only this shared point. Exact venue points live in `venue_locations`, readable only by the owner, for public spaces and private homes alike.
- `src/places/geocoder.ts`: Geoapify adapter (`/v1/geocode/search`, `/v1/geocode/reverse?type=city`); without a key every lookup is explicitly unavailable. Tests inject `test/support/controlled-geocoder.ts`; the device E2E server uses `test/e2e-server/e2e-geocoder.mjs` (Milan, Tokyo fixtures).
- Text fields: NFC, trimmed, code-point lengths, no control/format characters (`src/common/validation/text-rules.ts`).

## Formats: catalogue API, selection validation and suggestions (roadmap step 3)

| Route                                       | Notes                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/formats`                           | Whole catalogue (definitions, profiles, aliases, official hub) with `ETag` per revision (`304` on `If-None-Match` when unfiltered). Optional `q` (name/alias, 2-100; returns the alias `resolution`: exact or an explicit choice), `family`, `medium`, `lifecycle`, `limit` ≤ 100 |
| `GET /v1/formats/:code/revisions/:revision` | Immutable metadata of a published revision; unknown → `404`                                                                                                                                                                                                                       |
| `POST /v1/format-suggestions`               | Private suggestion (name 2-80, plain-text authority ≤ 200, rationale ≤ 1,000) for operator review; 2/24 h per user, 10/24 h per IP, ≤ 5 open (`409 SUGGESTION_LIMIT_REACHED`), expires after 90 days                                                                              |

- `src/formats/selection/format-selection.ts` validates a session `formatSelection` against the catalogue: current revision (`kind: revision` → `409 FORMAT_PROFILE_CHANGED` when sessions use it) and schema (`422 UNSUPPORTED_FORMAT_SCHEMA`), profile/medium/intent, pinned base and up to four modifier recipes, the game plan against layouts and human capacity (1-16; one only for solo-capable layouts), and one typed, bounded block per required host field (pool reference, proxies, commander/bracket, points, limited materials, cube, shared pool, roles, planar/scheme/vanguard decks, digital client, devices, rules authority, custom label, historical cutoff, layout notes). Unknown or foreign blocks are rejected; nothing is guessed except the pool reference, which defaults to `current`. It returns the sanitized snapshot, a slot plan (groups, teams, roles) and summary codes. Max 8 KiB.
- Public text (custom labels, notes, suggestions; later titles/descriptions) passes `src/common/validation/public-text-filter.ts`, versioned: no contact details (email/phone), service impersonation or explicit threats → `422 CONTENT_NOT_ALLOWED`.
- Tests: every catalogue profile accepts a generated minimal setup and rejects a missing one; the formats.md examples validate verbatim.

## Sessions: drafts, publication and the host seat (roadmap step 3)

| Route                                                                          | Notes                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/sessions`                                                            | Draft at one of your venues; `Idempotency-Key` (UUIDv7) required: the same key and body return the same session, another body `409 IDEMPOTENCY_CONFLICT`. `hostParticipates` (default `true`) approves the host's seat in the same transaction                                                                                        |
| `GET /v1/sessions/:id`                                                         | City-level detail with `viewerRole`, seats (`availableSeats = capacity − confirmedPlayers`), format snapshot/summary and groups with readiness. Drafts only for the host; ended/cancelled history only for the host and own participants (`404` otherwise). Never the address; the venue name only for the host                       |
| `PATCH /v1/sessions/:id`                                                       | Host only (`403` for others); `expectedVersion` required (`409 CONFLICT` when stale). Any business field: venue (new location snapshot), schedule, capacity, format and `hostParticipates`. Opting in on a full table → `409 TABLE_FULL`; capacity below confirmed → `409` with `capacity: belowConfirmed`; players are never evicted |
| `POST /v1/sessions/:id/publish`                                                | `expectedVersion`; revalidates schedule and format; at most 5 published games                                                                                                                                                                                                                                                         |
| `POST /v1/sessions/:id/cancel`                                                 | Safety action on the latest state, idempotent; ends location access immediately                                                                                                                                                                                                                                                       |
| `GET /v1/sessions/:id/location`                                                | Exact address/point for the host or approved players while the game has not ended (`403` otherwise)                                                                                                                                                                                                                                   |
| `GET /v1/me/sessions?role=hosted\|requested\|confirmed&status=active\|history` | Own session cards (max 100)                                                                                                                                                                                                                                                                                                           |

- Rules (data-and-api.md): title 3-80, description ≤ 2,000, notes ≤ 500 (public text filter), BCP 47 `playLanguage`, duration ≤ 24 h, start ≤ 90 days ahead, end in the future; 10 unexpired drafts, 5 published, 20 active memberships (`DRAFT_LIMIT_REACHED`, `PUBLISHED_LIMIT_REACHED`, `MEMBERSHIP_LIMIT_REACHED`); creation 5/h per user and 20/h per IP, other writes 30/min (60/min per IP) and 20 edits per session per day, cancellation in the separate safety bucket, reads 60/min (120/min per IP).
- Locks: actor user, then the session row. Group/team/role rows follow the validated slot plan in place; a playing host takes the first free slot.
- The device E2E smoke (`npm run e2e:server:smoke`) hosts and publishes a four-player table and checks the three open seats.

## Seat requests and approvals (roadmap step 5)

| Route                                                             | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/sessions/:id/requests`                                  | Durable command (`Idempotency-Key` UUIDv7, see below). One-seat request with `expectedVersion` and an optional `preferredGroupIndex`/`preferredTeamIndex`/`preferredRole` (preferences only). Only for published games that have not started and have a free seat. Retrying returns the existing pending/approved membership; a withdrawn player can ask again, a rejected one cannot (`409 REQUEST_REJECTED`). A pending request never reserves a seat |
| `DELETE /v1/sessions/:id/participation`                           | Immediate own withdrawal (safety bucket), allowed until the end, also after the start; idempotent; frees the seat, removes the assignment and the address access. It never reopens joining. The host uses `hostParticipates` instead                                                                                                                                                                                                                    |
| `GET /v1/sessions/:id/participants`                               | Host: pending requests (oldest first, with preferences) and approved players. Approved players: confirmed players only. Others `403`; drafts `404`                                                                                                                                                                                                                                                                                                      |
| `PATCH /v1/sessions/:id/requests/:requestId`                      | Durable command (`Idempotency-Key`). Host: `{ decision: approve\|reject, expectedVersion, assignment? }`. Approval recounts seats under the session lock (`409 TABLE_FULL`) and places the player in the given slot (`409 SLOT_UNAVAILABLE`), their preference or the first free slot. Repeating the same decision succeeds without effect                                                                                                              |
| `PATCH /v1/sessions/:id/participants/:participationId/assignment` | Host moves an approved player to another group/team/role; never adds a seat                                                                                                                                                                                                                                                                                                                                                                             |

- Joining (requests and approvals) closes at the start: `409 JOINING_CLOSED`. At most 50 pending requests per game (`409 REQUEST_LIMIT_REACHED`) and 20 active memberships per player. Games of a host whose account is not active answer `404`.
- Locks: actor user, session, then memberships. Concurrent approvals of the last seat give it to exactly one player (HTTP E2E test). Participation changes do not advance the session `version`, which tracks the details a player saw; seats are always recounted under the lock.
- Session detail includes `ownParticipation`: status and assignment of the viewer's own request or seat.

### Durable participation commands

Seat requests and host decisions follow the durable command protocol (delivery-and-recovery.md), on the same Workflow runtime as the step 1 prototype (`src/workflows/participation-command.workflow.ts`):

1. The API validates the shape, applies the ordinary write throttle and stores a keyed receipt (`command_operations`, actor = user, `target_id` = session) with no game effect. Unknown keys must be UUIDv7 at most 24 hours old and 5 minutes ahead (`IDEMPOTENCY_KEY_EXPIRED`, `INVALID_IDEMPOTENCY_KEY`); at most 3 unfinished commands per user (`409 COMMAND_LIMIT_REACHED`).
2. It starts the durable run with the operation ID only, then waits up to ten seconds: success returns `200` with the session (or decision result); a domain rejection returns its stored error; otherwise `202` with the operation (`operationId`, `status`, `executionDeadlineAt`, `serverTime`). A `202` never means a seat.
3. The worker locks the actor, then the command, runs the shared rules (`participation-core.ts`, framework-free) and commits the effect, its notifications and the terminal outcome together. A rejection rolls back to a savepoint and keeps only the outcome. Every terminal outcome advances the actor's sync revision (`syncRevision`).
4. Retrying the same key and body replays the stored outcome for seven days; a different body is `409 IDEMPOTENCY_CONFLICT`. After the two-minute deadline the command expires (`409 OPERATION_EXPIRED`); a late run changes nothing.

`GET /v1/me/operations/:id` reads one of your commands explicitly (Check result, re-entry) with a bounded lock (`503` while busy) and expires accepted work past its deadline. `GET /v1/me/snapshot` lists every unfinished command and up to 20 recent outcomes. Withdrawal stays an immediate safety transaction: it first marks the player's queued requests for that game `OPERATION_SUPERSEDED`, so a delayed run can never recreate the membership. `APP_ENV=test` (HTTP suites, device E2E server) runs the same steps in-process; staging and production start Workflow runs.

## Inbox and entry snapshot (roadmap step 5)

Every participation change records an in-app notification for the affected users in the same transaction as the change, with a per-user monotonic revision (`user_sync_cursors`, locked after session and membership rows, in UUID order). The inbox is the authoritative record; push only delivers these entries faster (see below).

| Event                                    | Recipients                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| `request.received` / `request.withdrawn` | Host, when a player asks or withdraws                                           |
| `request.approved` / `request.rejected`  | The player                                                                      |
| `session.updated` / `session.cancelled`  | Pending and approved players when the host edits a published game or cancels it |

Payloads carry a safe session projection (title, lifecycle, start, timezone, city, version, open seats) and the actor's display name; never the venue or the address (2 KiB cap).

| Route                                     | Behavior                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/me/snapshot`                     | One repeatable-read snapshot: `serverTime`, watermark `W`, active hosted/requested/confirmed game cards and the 50 newest notifications at or below `W` with the unread count. Only once per launch, login or foreground return, or on explicit refresh; 6/min per user, 20/min per IP |
| `GET /v1/me/notifications?before=&limit=` | Older pages on explicit scroll (cursor pagination, max 50)                                                                                                                                                                                                                             |
| `PATCH /v1/me/notifications/:id`          | `{ read: true }`: synchronous acknowledgement that advances the recipient revision and returns the entry and unread count; it never creates another notification                                                                                                                       |

Notifications are deleted 90 days after creation by the daily retention run.

## Account deletion (roadmap step 5)

| Route                                  | Behavior                                                                                                  |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /v1/me/deletion/:provider/start` | Single-use transaction (PKCE, nonce) for proving a linked provider                                        |
| `DELETE /v1/me`                        | With a proof of that provider issued within five minutes: deletes the account (`200`, ledger `requestId`) |

The effects commit in one transaction under the user's lock: the account becomes unavailable, every application session and push association is revoked, queued commands are superseded, draft and published games you host are cancelled (`HOST_UNAVAILABLE`, members notified) and your pending/approved seats elsewhere are released (the host sees a withdrawal without your name). Stored Apple grants are queued for revocation, and a `deletion_requests` ledger row records the request. The account row is then purged right away (cascading to identities, games, venues, memberships, notifications, blocks and devices); if that step fails, the daily maintenance run resumes it (`purgedAccounts`). The ledger row has no foreign key and outlives the account.

## Blocking (roadmap step 5)

| Route                          | Behavior                                                                                                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/me/blocks`            | Your own blocks, newest first (`before` cursor, up to 50 per page)                                                                                                                                                                         |
| `PUT /v1/me/blocks/:userId`    | Blocks a user you have seen (shared game, or a host with a public game) and applies the effects in the same transaction. Idempotent; never yourself (`400`); unknown or unseen users `404`; 500 blocks at most (`409 BLOCK_LIMIT_REACHED`) |
| `DELETE /v1/me/blocks/:userId` | Removes only your directed block (`204`, idempotent); memberships and location access are not restored                                                                                                                                     |

Block and unblock are safety actions on the safety bucket (10/min per user, 30/min per IP). Under the blocker's user lock, every shared active game is locked in UUID order and the other user's membership is rechecked inside the lock:

- the blocker hosts: the blocked user's pending/approved seat ends, with a generic `membership.ended` notification (no actor);
- the blocked user hosts, or both are players: the blocker withdraws (the host sees an ordinary withdrawal).

A block in either direction then hides the other user's hosted games from discovery and detail (`404`), denies the location (`403`), and rejects a request or approval when the candidate is blocked with the host or any approved player (`409 PARTICIPATION_UNAVAILABLE`, without saying who blocked whom). Games of hosts whose account is no longer active are hidden the same way; players keep seeing their own record, without the address.

## Game completion (roadmap step 5)

Publishing a game, or moving the end time of a published one, starts a `sessionCompletionWorkflow` run with `{ sessionId, generation, endsAt }` (`src/workflows/session-completion.workflow.ts`). It sleeps until the end and marks the game `completed` only if it is still published with the same `completion_generation`. Only end-time and lifecycle changes (edit of `endsAt`, cancellation) advance the generation, so title edits and membership changes never suppress completion, while a moved end makes the old run stale. Completed and cancelled games are terminal (`409 SESSION_CLOSED`).

Access, joining and edits already follow the current server time, so a late or lost job changes no authorization. If the handoff fails, the daily retention run completes published games that ended over an hour ago (bounded batch, `completedSessions` in its result). `APP_ENV=test` records schedules instead of starting runs.

## Push notifications (roadmap step 5)

Push is best effort through the Expo push service (`expo-server-sdk`, FCM for Android); the inbox, the snapshot and command outcomes stay authoritative.

| Route                                        | Behavior                                                                                                                                                                                                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /v1/me/push-devices/:installationId`    | `{ token, platform, enabled }` with an Expo push token. Only the installation of the current auth session (`403 INSTALLATION_MISMATCH` otherwise); signing in with another account on the same phone rebinds it. Call on sign-in and on foreground return: it renews the association. 20/min per user |
| `DELETE /v1/me/push-devices/:installationId` | Removes the association (idempotent, `204`)                                                                                                                                                                                                                                                           |

- **Association lifetime.** One row per installation, bound to the auth session that registered it. Logout, `logout-all`, session revocation and refresh-token reuse remove it in the same transaction; 90 days without a foreground registration end it (retention). `enabled: false` keeps the row but sends nothing. A token the provider reports as `DeviceNotRegistered` is disabled until the app registers again.
- **Dispatch.** Every change that records notifications hands their event IDs to delivery after commit: the durable participation workflow (one step after the outcome) and the synchronous paths (withdrawal, game edits, cancellation). The command's actor also receives the terminal outcome as a data-only update (`operation.completed`). Each committed change starts one `pushDeliveryWorkflow` run (`src/workflows/push-delivery.workflow.ts`) with IDs only; a failed handoff never undoes the change.
- **Bounded execution.** Messages are built inside steps from the committed state, after rechecking that the device is enabled, its auth session is live and the account is active. At most five sends with jittered delays around 1, 5, 15 and 60 minutes (or the provider's `Retry-After`) within 24 hours; permanent errors are never retried. One receipt check about 15 minutes later and at most one more for receipts still missing; unconfirmed deliveries end as `unknown`. Nothing scans the notification table.
- **Payload.** Localized title/body (`en`/`it`, from the recipient's profile) and `data` with `eventId`, recipient `revision`, `type`, the notification and the safe session projection; never the venue, the address or command input. Envelopes stay below 4 KiB, otherwise a typed invalidation is sent.
- **Diagnostics.** `push_deliveries` keeps per-device status, attempts, ticket and error for 7 days.
- `APP_ENV=test` (HTTP suites, device E2E server) runs the same delivery steps in-process through a recording transport and never reaches Expo.

## Session games and scoreboard (roadmap step 5c)

Rules: [scoreboard.md](https://github.com/alessandroferraridev/magic-session-planner-docs/blob/dev/scoreboard.md). Module `src/scoreboard`; tables `session_guests`, `session_games`, `game_sides`, `game_side_members`, `game_commander_damage`, `game_adjustments`.

| Route                                                      | Notes                                                                                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/sessions/:id/games`                               | Games, guests, eligible players, suggested defaults (`startingLife`, `commanderDamage`, `teamSize`), `canChange` and the summary  |
| `POST /v1/sessions/:id/games`                              | `Idempotency-Key` (UUIDv7); 1-8 sides, at most 16 people, each the host, an approved participant or a guest; 30 games per session |
| `GET /v1/sessions/:id/games/:gameId`                       | Refresh one game                                                                                                                  |
| `POST /v1/sessions/:id/games/:gameId/adjustments`          | `{ operationId, changes }`, 1-20 deltas of ±999; a replayed `operationId` is not applied again; 120 batches per minute per user   |
| `PATCH /v1/sessions/:id/games/:gameId`                     | `expectedVersion` + `finish` / `draw` / `reopen` / `void` / `startingLife`                                                        |
| `POST`/`PATCH`/`DELETE /v1/sessions/:id/guests[/:guestId]` | 20 guests per session; a guest who played can only be renamed                                                                     |

Only the host and approved participants (with a reachable host) see the games; others get `404`. Writes are allowed for published or completed sessions until the end plus 24 hours (`SCOREBOARD_CLOSED` otherwise). No notifications or push.

## Discovery: nearby games (roadmap step 4)

| Route                       | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/discovery/search` | Published games that have not started, with at least `minAvailableSeats` (default 1) open, in the canonical city of the current position and in cities whose centroid lies within `radiusKm` (1-100, default 25). Position only in the body. Response: `origin` city, `radiusKm`, city-only cards (format summary, host display name, play language, seats, `viewerRole`; never venue, address, coordinates or distance) and `nextOffset` |

- Position → canonical city through the geocoder (Geoapify on deployed environments, controlled fixtures in tests); the city row is upserted, the position itself is never stored or logged (request bodies are not logged; latitude/longitude are redacted).
- Query (`src/discovery/discovery-store.ts`): nearby city centroids through the GiST index (`ST_DWithin` in meters, plus the origin city), then their published sessions through the partial `(city_id, starts_at)` index; ranking by city distance, start time and ID. Exact session points are never read. `test/integration/discovery-plan.int-spec.ts` checks the plan, units and paging on 5,000 cities and 2,000 games.
- Filters: `formatCodes` (primary or base), `families`, `modifierCodes`, `mediums`, `playIntents`, `playLanguages` (OR within a facet, AND across), `startsAfter`/`startsBefore` (default now → +30 days, window ≤ 90 days). Page `limit` ≤ 50 (default 20), `offset` ≤ 1,000.
- Errors: `422 CITY_UNRESOLVED` (no city for the position, e.g. open sea), `503 GEOCODING_UNAVAILABLE`, `429` above 20 searches a minute per user or 60 per IP (plus the shared provider budget).
- Migration `DiscoveryIndexes`: base-code, family and modifier indexes on `session_formats`.

## Durable command prototype (Workflow SDK)

Roadmap step 1 asks to prove the [durable command contract](../magic-session-planner-docs/delivery-and-recovery.md) on the selected Vercel Workflow/Nest consumer before features use it. `POST /v1/diagnostics/command-probe` is that prototype; business commands reuse the same pieces from step 3.

| Piece                                                                                                                                                           | Where                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Receipts and the probe's business effect                                                                                                                        | migration `CreateCommandOperations` (`command_operations`, `probe_effects`) |
| Idempotency: UUIDv7 key admission (24 h old / 5 min ahead), keyed HMAC digest, conflict on changed input                                                        | `src/commands/idempotency.ts`                                               |
| Prepare (no effect) → durable start with only the operation ID → conditional `prepared → queued` → wait at most 10 s → result or `202`                          | `src/diagnostics/command-probe.service.ts`                                  |
| Execution under the command row lock, stored terminal outcome returned on redelivery, effect + outcome + input erasure in one transaction, deadline arbitration | `src/commands/command-store.ts`, `src/commands/probe-execution.ts`          |
| Workflow and steps (`'use workflow'` / `'use step'`, 3 retries, deadline `sleep` then expiry)                                                                   | `src/workflows/command-probe.workflow.ts`                                   |
| Explicit outcome read with a `NOWAIT` lock (busy → 503, past deadline → expired); no client polling                                                             | `GET /v1/diagnostics/command-probe/:operationId`                            |

The probe body can simulate slow work (`delayMs`), crashes before the commit (`failAttempts`), a crash right after the commit (`failAfterCommit`) and a domain rejection (`outcome: "reject"`). There is no authentication yet (step 2), so the route only exists when `COMMAND_PROBE_ENABLED=true`, which configuration refuses in production; it requires `COMMAND_DIGEST_KEY`. On staging the flag is **off by default** so an unauthenticated public route cannot consume the free Workflow quota; to repeat the drill set it to `true` in the staging project, redeploy, run the probe, then set it back to `false`.

Build and runtime: the Nest build uses SWC with the Workflow plugin (`prebuild` runs `workflow-nest init --force` to generate the git-ignored `.swcrc`; `@swc/core` is pinned to 1.15.x as the plugin requires). Steps run outside Nest DI and read only the database variables (`src/commands/step-database-config.ts`), so `class-validator` stays out of the queue-consumer bundle. On Vercel, `npm run vercel-build` emits the Build Output API (app function `__nest`, Workflow queue consumer and webhook functions, all in `fra1`).

Run it locally with the real Workflow runtime (local world):

```bash
COMMAND_PROBE_ENABLED=true COMMAND_DIGEST_KEY=<32+ chars> npm run build && node dist/main.js
curl -X POST localhost:3000/v1/diagnostics/command-probe   -H "Idempotency-Key: <UUIDv7>" -H 'Content-Type: application/json' -d '{"failAttempts":2}'
```

Evidence recorded on 1 December 2026 against Vercel Workflow (staging project, preview deployment) and Neon staging: success `200` in about 3 s; same-key replay returns the same operation; two crashed attempts before the commit were retried by the managed queue and succeeded; a crash after the commit kept exactly one effect; rejection returned `409 PROBE_REJECTED` with no effect; 15 s of work returned `202` at 10.5 s and was `succeeded` on the next explicit read; operations stranded by a broken deployment were `expired` on explicit read after their deadline, with no effect. Database check: 4 succeeded operations with exactly 4 effects, input erased on every terminal row. Jest covers the same paths with an in-process runner over the same step function (`test/support/inline-command-starter.ts`).

Not yet covered by the prototype: encrypted command input, seven-day logical replay window and physical receipt purge, actor/user locking order, recipient events and push dispatch (steps 2 and 5).

## CI

`.github/workflows/ci.yml` runs on pull requests and pushes to `dev`/`main`, on standard `ubuntu-latest` runners only, cancelling superseded runs:

| Job (check name)                  | Content                                                                                      |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| `Lint, typecheck, build, OpenAPI` | Prettier check, oxlint, `tsc`, build, OpenAPI export uploaded as an artifact kept 7 days     |
| `Unit tests`                      | `npm run test:unit`                                                                          |
| `Integration tests`               | Migration runner against an empty PostGIS service container, then `npm run test:integration` |
| `HTTP E2E tests`                  | `npm run test:e2e` against a PostGIS service container                                       |
| `Coverage gates`                  | `npm run test:coverage`                                                                      |

## Not yet done for step 1

- Versioned format catalogue seed data and generated client metadata.
- Required status checks in the GitHub rulesets (add the check names above once they have passed on `dev`).
