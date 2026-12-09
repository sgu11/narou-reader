# Runtime operations

## Self-hosted Docker Compose

The Compose project name is `narou-reader`. Keep `.env.production`, overrides,
and data volumes host-owned. Configure the
same translation provider, endpoint, model policy, and credentials for the app
and workers. Protect the instance at its ingress. Private targets and release
access are documented in the operator runbook.

Prepare `.env.production` from `.env.example`. Set unique PostgreSQL and Redis
passwords, an admin bearer key, and the chosen provider credentials. Compose
supplies the service database and Redis URLs.

```bash
export APP_REVISION="$(git rev-parse --short=7 HEAD)"
docker compose --env-file .env.production up -d --build app
curl --fail http://127.0.0.1:3000/api/ready
docker compose --env-file .env.production up -d --build worker
docker compose --env-file .env.production ps
```

Run the readiness check after the app finishes startup. Set `WORKER_SCALE` to
the intended replica count before starting workers. Record the previous image
IDs, runtime configuration, and database backup before an update. Roll back
app and worker images together, keeping dependency volumes intact. Check schema
compatibility before rolling back across migrations.

### Adopting the new project name

An existing `shosetu-reader` project may have Compose volumes named with the
old project prefix. Before switching, inspect the running PostgreSQL and Redis
mounts and take verified backups. Drain active work and stop the old stack
before starting the new one. Keep the existing volumes attached by their
explicit names, or preserve the existing bind directories when moving a
deployment checkout. Verify the resolved mounts, listener bindings, and worker
count before starting the renamed stack. Keep the old configuration and images
available for rollback.

| Probe                   | Contract                                                                         |
| ----------------------- | -------------------------------------------------------------------------------- |
| `/api/health`           | Process liveness                                                                 |
| `/api/ready`            | Bounded PostgreSQL and Redis probes. Dependency failure returns 503              |
| Worker container health | Live process and a recent queue or active-work heartbeat after dependency probes |
| `/api/system/status`    | Served revision from `APP_REVISION`                                              |

Redis can be unconfigured in local inline mode. Production verification
requires configured Redis and healthy workers. To verify a deployment with
an existing library, use the explicitly configured origin.

```bash
PW_LIVE=1 PW_LIVE_BASE_URL=https://reader.example.com \
  PW_EXPECTED_REVISION="$APP_REVISION" pnpm test:browser
```

Set `PW_LIVE_PIN` if the chosen ingress presents the six-digit PIN form.
Set `TRUST_FORWARDED_IP` only when the ingress overwrites client forwarding
headers.

## Migrations

The app entrypoint applies Drizzle migrations. Workers use the same schema.
The runner holds a PostgreSQL session advisory lock over journal reads, SQL,
and recording. Keep applied SQL immutable. For interrupted concurrent-index
migrations, rerun the supported migration runner, which delegates known
partial states to `scripts/migration-recovery.mjs`. Check schema state and
backups before resuming after an unrecognized failure.
Stop the local app before applying manual DDL.

## Verification and isolation

Use a disposable database for DB tests and a separate database for Chromium
fixtures. Neither should point at a deployed library.

```bash
pnpm check
pnpm test
export TEST_DATABASE_URL='postgresql://localhost/narou_test'
pnpm test:db
pnpm test:migrations
pnpm build
```

For local Chromium acceptance, seed the browser database with
`node --env-file-if-exists=.env --import tsx tests/browser/seed.ts`, start
`pnpm start` with its database URL, then run `pnpm test:browser`. Use the
production build for Service Worker and offline tests. `PW_BASE_URL` selects
a local alternate port. `PW_OBSCURA=1` applies to the read-only local smoke
subset.
