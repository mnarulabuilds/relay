# Relay

Relay is a small, self-hostable chat app with accounts, profiles, group conversations, persistent text messages, image attachments, search, reactions, and message moderation actions.

## Run locally

Use Node 24.12 or newer. Install dependencies, run `npm test`, `npm run build`, and `npm start`; open <http://localhost:3000>. The database and uploaded media are written under `./data` by default. Set `DATABASE_PATH`, `MEDIA_PATH`, `PORT`, `BIND_HOST`, and `PUBLIC_ORIGIN` to configure a deployment. To show a sponsored sidebar card, set `SPONSOR_TITLE`, `SPONSOR_TEXT`, and `SPONSOR_URL`; only HTTP(S) destinations are accepted.

For Docker, run `docker compose up --build`. Compose stores the SQLite database and uploaded images in the persistent `relay-data` volume. Stop with `docker compose down`; use `docker compose down -v` only when you intend to delete that data.

## Architecture

- `client/` contains the React UI and Socket.IO client.
- `server/main.ts` is the HTTP and WebSocket transport layer. It handles cookies, routes, origin checks, and event routing.
- `server/services.ts` contains authentication and chat use cases and enforces validation and membership rules.
- `server/database.ts` owns the SQLite schema and persistence queries.
- `server/types.ts` contains shared application types.
- `test/` exercises the services and persistence layer. `npm test` enforces at least 75% line coverage for code loaded by the suite.

Passwords are stored as salted scrypt hashes. Sessions use random bearer tokens stored as hashes in SQLite and are sent in `HttpOnly`, `SameSite=Lax` cookies. Socket connections require a valid session and an exact allowed browser origin. Conversations and messages are checked against membership before access. Image uploads are size-limited and checked against image signatures; image data is served only to a conversation member or its uploader.

## Product scope

The starter includes a shared General room, profile editing, named group conversations, cursor-based message history, text search scoped to conversations a user belongs to, image attachments, typing indicators, read markers, reactions, editing/deleting your own messages, reporting, and blocking. A small optional sponsored card is configured by the operator without third-party tracking. The Relay Plus area previews possible paid features.

Payment checkout is deliberately disabled until a provider, webhook signature verification, and billing account are configured. The `subscriptions` table is reserved for provider-backed entitlements; do not grant paid access from an unverified client request.

## Deployment notes

This is a deployable product foundation, not a horizontally scaled production chat service. SQLite and local media storage suit a single application instance; use PostgreSQL, object storage, and a shared Socket.IO adapter before running multiple replicas. Put the service behind TLS, set `PUBLIC_ORIGIN` to the public HTTPS origin, and set `TRUST_PROXY=1` only when the service is behind a proxy you control. Configure backups, media malware scanning, centralized rate limits, monitoring, and a payment provider before opening a public service.
