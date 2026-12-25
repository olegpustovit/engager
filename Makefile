DATABASE = $${APP_DATABASE_URL:-$$(sed -n 's/^database *= *"\(.*\)"/\1/p' mote.toml)}

dev:
	mote dev
run:
	APP_DATABASE_URL="$(DATABASE)" cargo run
test:
	mote t
check:
	mote check
sql:
	mote sql
ui:
	mote ui
build:
	mote build
# A local PostgreSQL in podman.
db:
	podman start engager-db || podman run -d --name engager-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=engager -p 127.0.0.1:5432:5432 docker.io/library/postgres:18-alpine

.PHONY: dev run test check sql ui build db
