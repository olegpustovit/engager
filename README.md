# Engager

Engager keeps replies, post drafts, publishing history and a writing guide for LinkedIn and X. People sign in with Microapps ID. Agents connect over OAuth at /mcp with scope engager.

## Run

Start PostgreSQL with make db or set APP_DATABASE_URL for a private server. Register the app's public URL followed by /auth/callback with the identity provider. Set APP_PUBLIC_URL, APP_OIDC_ISSUER, APP_OIDC_CLIENT_ID and APP_OIDC_CLIENT_SECRET. Set APP_KEK to 32 random bytes encoded in base64 and keep it outside the database. Keep the same key across restarts and server copies.

Set DATA_DIR to a persistent directory. Copies serving the same database also need the same file volume. Run make run. The server listens on 127.0.0.1 and uses PORT (8080 by default). APP_LISTEN overrides the address. Deploy behind a reverse proxy that terminates HTTPS. Allow 20 MiB upload bodies and server-sent events through the proxy.

## Checks

Run mote t and mote check. The tests need PostgreSQL, permission to create disposable databases, and Node.js. The budget runner requires a public 200 and uses /healthz. Its allocation count covers that route. Use a configured development environment for mote check. Only sign-in needs a real OIDC provider during ordinary use.

Rebuild embedded page assets with make ui after the UI branch is merged.

The contract lives in [docs/CONTRACT.md](docs/CONTRACT.md).
