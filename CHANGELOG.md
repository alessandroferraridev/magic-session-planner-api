# Changelog

All notable changes to the Magic Session Planner API. Versions follow [Semantic Versioning](https://semver.org/) and are tagged `vX.Y.Z` on `main` (see the [Git workflow](https://github.com/alessandroferraridev/magic-session-planner-docs/blob/main/git-workflow.md)). API and app versions are independent.

## [Unreleased]

### Changed

- Device/web E2E server: sign-in limit widened to 1000 per ten minutes in the test server only, so two-account E2E flows from one address are not throttled.

### Added

- Session games and scoreboard (docs roadmap step 5c): `GET`/`POST /sessions/:id/games`, `GET`/`PATCH /sessions/:id/games/:gameId` (finish, draw, reopen, void, starting life with `expectedVersion`), `POST .../adjustments` (life, poison and commander-damage deltas applied once per UUIDv7 `operationId`), `POST`/`PATCH`/`DELETE /sessions/:id/guests`. Host and approved participants only; changes until the session end plus 24 hours; defaults from the format snapshot; session summary computed on read; deleted accounts shown as "Deleted player"; 31-day retention of batch receipts.
- Seat requests, withdrawal, host approval/rejection, participant lists and slot assignments, with capacity recounted under the session lock (#22).
- In-app notifications with per-user sync revisions, `GET /me/snapshot`, inbox pages and read acknowledgements; 90-day inbox retention (#23).
- Seat requests and host decisions as durable commands: `Idempotency-Key`, `202` with the operation, `GET /me/operations/:id`, superseding on withdrawal, three open commands per user (#24).
- Push notifications through Expo: `PUT`/`DELETE /me/push-devices/:installationId`, associations bound to the auth session, bounded delivery workflow with retries and receipt checks, data-only command outcomes, 90-day device and 7-day diagnostics retention (#25).
- Automatic game completion: a completion workflow per publish or end-time change, guarded by the completion generation, plus a daily batch for overdue games (#26).
- User blocks: `GET`/`PUT`/`DELETE /me/blocks`, immediate effects in shared active games, join/approval guards (`PARTICIPATION_UNAVAILABLE`), generic `membership.ended` notification; discovery, detail and location hide games of blocked or unavailable hosts (#27).
- Web target: CORS for the exact origins in `WEB_ALLOWED_ORIGINS` (bearer tokens only, no credentials); `platform: "web"` in auth start/exchange and device lists (migration `WebPlatform`); `GET /auth/providers` adds a `web` flow per provider (`web` for Google, `unavailable` for Apple, refused at start with `403 AUTH_PROVIDER_DISABLED`).
- Account deletion: `POST /me/deletion/:provider/start` and `DELETE /me` with a fresh proof; immediate effects (access and push revoked, hosted games cancelled, seats released, queued commands superseded) in one transaction, `deletion_requests` ledger, immediate purge resumed by the daily run.

### Changed

- Format catalogue revision `2026-12-07.1`: Standard Brawl, Arena Brawl and Competitive Brawl removed with the Brawl and Historic Brawl aliases and the Brawl hub label; searching Brawl finds no format. Existing sessions keep their snapshot; editing one pinned to the previous revision answers `409 FORMAT_PROFILE_CHANGED` as for any revision change.
- `POST /sessions/:id/requests` and `PATCH /sessions/:id/requests/:requestId` now require an `Idempotency-Key` header.

## [0.1.0] - 2026-12-03

First milestone release, covering roadmap steps 1-4. Delivered to **staging only**: production delivery stays disabled (`git.deploymentEnabled.main: false` in `vercel.json`) until the pilot.

Compatible app: `v0.1.0` (`/v1` contract as exported by this version's OpenAPI document).

### Added

- NestJS API with PostGIS readiness, OpenAPI export and unit, integration and HTTP E2E suites; Vercel and Neon staging and production environments; manual database migrations (#5, #6, #10).
- Versioned format catalogue with contract checks and client metadata; durable command prototype on Vercel Workflow (#7, #9).
- Google sign-in with application sessions, refresh rotation, profiles and 18+ onboarding; identity linking and unlinking; Apple flows prepared and disabled (#11, #12, #14).
- Daily bounded retention for auth data and command receipts (#13).
- Device E2E server with a controlled issuer, for app device tests (#15).
- Canonical cities, owner-only venues and address lookup through Geoapify (#16).
- Format catalogue API, typed `formatSelection` validation and format suggestions (#17).
- Hosted sessions: drafts, publication, host seat toggle, cancellation and protected location (#18).
- Nearby discovery: city-level search from the current position with format, intent, language, seat and date filters (#19).
