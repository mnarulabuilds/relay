# Relay

Relay is a small, self-hostable chat app with accounts, profiles, group conversations, persistent text messages, image attachments, search, reactions, and message moderation actions.

## Run locally

Use Node 24.12 or newer. Install dependencies, run `npm test`, `npm run build`, and `npm start`; open <http://localhost:3000>. The database and uploaded media are written under `./data` by default. Set `DATABASE_PATH`, `MEDIA_PATH`, `PORT`, `BIND_HOST`, `PUBLIC_ORIGIN`, and `MEDIA_QUOTA_BYTES` to configure a deployment. To show a sponsored sidebar card, set `SPONSOR_TITLE`, `SPONSOR_TEXT`, and `SPONSOR_URL`; only HTTP(S) destinations are accepted.

`PUBLIC_ORIGIN` defaults to `http://localhost:3000`. Cookie-authenticated mutating HTTP requests are accepted only when `Origin`, or `Referer` if `Origin` is absent, matches that origin.

For Docker, run `docker compose up --build`. Compose stores the SQLite database and uploaded images in the persistent `relay-data` volume and sets `PUBLIC_ORIGIN=http://localhost:3000` so local HTTP login keeps working. Stop with `docker compose down`; use `docker compose down -v` only when you intend to delete that data.

## Architecture

- `client/` contains the React UI and Socket.IO client.
- `server/main.ts` is the HTTP and WebSocket transport layer. It handles cookies, routes, origin checks, rate limits, and event routing.
- `server/services.ts` contains authentication and chat use cases and enforces validation and membership rules.
- `server/database.ts` owns the SQLite schema and persistence queries.
- `server/types.ts` contains shared application types.
- `test/` exercises the services and persistence layer. `npm test` enforces at least 75% line coverage for code loaded by the suite.

## Security decisions

Passwords are stored as salted scrypt hashes computed with asynchronous `crypto.scrypt`, so hashing does not block the event loop. Sessions use random bearer tokens stored as hashes in SQLite and are sent in `HttpOnly`, `SameSite=Lax` cookies.

Session cookies include the `Secure` attribute only when `NODE_ENV=production` **and** `PUBLIC_ORIGIN` starts with `https`. That keeps Compose and other local HTTP setups usable. Production deployments should terminate TLS and set `PUBLIC_ORIGIN` to the public HTTPS origin so cookies are marked Secure.

Cross-origin cookie-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` requests are rejected unless `Origin` or `Referer` matches `PUBLIC_ORIGIN`. Socket connections still require a valid session and an exact allowed browser origin.

The full user directory is no longer returned. Clients search `GET /api/users?q=` by username prefix. Auth, media upload, search, reports, and conversation creation are rate-limited per client IP. Each account has a media storage quota (`MEDIA_QUOTA_BYTES`, default 50 MiB). Conversations and messages are checked against membership before access. Image uploads are size-limited and checked against image signatures; image data is served only to a conversation member or its uploader.

## Product scope

The starter includes a shared General room, profile editing, named group conversations, cursor-based message history, text search scoped to conversations a user belongs to, image attachments, typing indicators, read markers, reactions, editing/deleting your own messages, reporting, and blocking. A small optional sponsored card is configured by the operator without third-party tracking. The Relay Plus area previews possible paid features.

Payment checkout is deliberately disabled until a provider, webhook signature verification, and billing account are configured. The `subscriptions` table is reserved for provider-backed entitlements; do not grant paid access from an unverified client request.

## Deployment notes

This is a deployable product foundation, not a horizontally scaled production chat service. SQLite and local media storage suit a single application instance; use PostgreSQL, object storage, and a shared Socket.IO adapter before running multiple replicas.

Put the service behind TLS (a reverse proxy such as Caddy, nginx, or a cloud load balancer). Set `PUBLIC_ORIGIN` to the public HTTPS origin, for example `https://chat.example.com`, and set `TRUST_PROXY=1` only when the service is behind a proxy you control. If you run Compose on a public host, place a TLS proxy in front of `127.0.0.1:3000` and change `PUBLIC_ORIGIN` to that HTTPS origin. Configure backups, media malware scanning, centralized rate limits, monitoring, and a payment provider before opening a public service.

Keep `.env` and `./data` out of version control. CI runs `npm test` and `npm run build` on GitHub Actions.
