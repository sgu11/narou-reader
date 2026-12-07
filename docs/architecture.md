# Architecture

Narou Reader is a Next.js App Router modular monolith. PostgreSQL stores source
revisions, translation editions, glossary entries, preferences, and durable
work. Redis delivers wake signals and supports shared caches.

| Boundary                           | Responsibility                                                  |
| ---------------------------------- | --------------------------------------------------------------- |
| `src/app`                          | Pages, layouts, and HTTP route handlers                         |
| `src/modules/<module>/domain`      | Domain rules and value types                                    |
| `src/modules/<module>/application` | Use cases, transactions, and workflow coordination              |
| `src/modules/<module>/infra`       | Persistence adapters, source fetches, and translation providers |
| `src/modules/<module>/api`         | Request and response schemas                                    |

## Household and profile state

The household shares one shelf, including subscriptions, new-episode state,
automation policy, and saved translations. Progress, continue-reading, locale,
and adult-content preference belong to the active profile. Theme and typography
are device preferences. Translation settings belong to the instance. Profiles
organize reading state on a trusted deployment. Put access control at the
deployment boundary and protect administrative routes with the admin bearer key.

## Reader and offline storage

Cozy renders in the DOM. Reader responses retain an empty `glossary` array for
compatibility. Glossary management and translation references live in the
workbench. See [reader rendering](reader-rendering.md).

An explicit download captures the selected edition. Profile-partitioned
IndexedDB stores the download catalog and pending progress. The service worker
keeps the selected page and response snapshots plus their required assets in
Cache Storage. A save is complete when its content and required assets are
available. The built offline shell reads the catalog locally and must ship with
the matching worker. Reconciliation repairs interrupted download mutations.
Progress replay preserves the original reading timestamp and profile.

## Work and publication

PostgreSQL owns job state. Workers claim due deliveries under leases and
recover work when a lease expires. A novel has one active ordered translation
session. Its lease and cursor fence episode advancement. Queued work freezes
the relevant source and prompt configuration. Publication rechecks ownership
and eligibility and retains the earlier edition. Novel cancellation and child
job admission share a transaction boundary, so cancellation preserves completed
work while revoking ownership of unfinished work.
