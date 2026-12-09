[English](README.md) · [한국어](README.ko.md)

![Narou Reader](docs/images/hero-banner.png)

# Narou Reader

Narou Reader is a self-hosted Japanese web novel reader and Korean translation
workbench for Syosetu, Nocturne, Kakuyomu, AlphaPolis, and TALES. Share a household
bookshelf, follow each story in Japanese or Korean, and keep the editions you
want to read offline.

- **Multi-source collection** — Browse rankings and fetch work details, episode lists, and source text from five sites. The v2 ranking shows up to 90 results per site in groups of 30. Expand a work's synopsis as needed. Synopses for displayed works are translated in the background and reused in rankings and work details.
- **Family bookshelf** — Share subscriptions and translations while keeping reading progress and continue-reading separate by profile.
- **Structured JA → KO translation** — Carry story recaps across episodes and supply confirmed names, readings, and speech-register notes in each chunk's `<active_reference>`.
- **Line-level quality checks** — Re-run deterministic lint without a model call, repair individual lines, or request a semantic audit and apply selected suggestions.
- **Cozy DOM reader** — Switch among JA, KO, and bilingual views, with self-hosted MaruBuri and author emphasis dots.
- **Offline-first PWA** — Download selected editions. A service worker serves saved content, and IndexedDB keeps the local catalog and pending reading progress.

## v2 Interface Preview

### Bilingual reader

![v2 reader pairing Japanese and Korean paragraphs, with emphasis dots over 계절 and floating reading controls](docs/images/showcase-reader-bilingual.png)

_Follow each Japanese paragraph with its Korean translation. The emphasis dots over 계절 preserve the author's emphasis._

### Shared bookshelf

![v2 shared bookshelf with a continue-reading card, reading progress, and book covers](docs/images/showcase-library.png)

_The household shares the shelf. Continue reading returns the active profile to its own saved episode and position._

### Translation glossary

![v2 novel glossary with a translation style guide, confirmed character names, and a suggested place name](docs/images/showcase-workbench.png)

_Set a translation style guide for each novel, add character and place names, and review suggested terms._

## System Architecture

```mermaid
flowchart LR
    sources["Syosetu · Nocturne · TALES<br/>Kakuyomu · AlphaPolis"] --> app["Next.js App Router<br/>Modular monolith"]
    app <--> postgres[("PostgreSQL")]
    app <--> redis[("Redis")]
    postgres <--> workers["Worker replicas"]
    redis --> workers
    workers <--> llms["OpenCode Go · DeepSeek<br/>OpenRouter"]
    app --> reader["Online Cozy DOM reader"]
    reader <--> offline["Offline · Service worker and IndexedDB"]
```

PostgreSQL owns editions and durable jobs. Redis wakes workers, which claim jobs under leases and publish new editions back to the app. The offline reader serves the snapshots each profile explicitly downloads.

## Translation & Quality Pipeline

```mermaid
flowchart TD
    source["Raw HTML<br/>#60;ruby#62; readings and emphasis dots"] --> context["Indexed lines #91;1#93;…#91;N#93;<br/>Story recap and #60;active_reference#62;"]
    context --> model["Worker LLM"]
    model --> decode["Decode and clean up<br/>Punctuation · Brackets"]
    decode --> lint["Deterministic lint<br/>Layout · Residue<br/>Punctuation · Glossary"]
    lint -->|Publishable| editions["Canonical edition and archived revisions"]
    lint -->|Repairable| repair["Surgical line repair"]
    repair -->|Recheck| lint
    repair -->|If needed| reviewer["Reviewer escalation"]
    reviewer -->|Recheck| lint
    editions --> audit["Reader · On-demand semantic audit"]
    audit --> apply["One-click apply for a selected line repair"]
    apply --> editions
```

Repairs verify the source and edition before publishing. Previous editions remain available in the archive.

## Repository Layout & Tech Stack

| Path                                         | Responsibility                                           | Stack                                        |
| -------------------------------------------- | -------------------------------------------------------- | -------------------------------------------- |
| `src/app`, `src/components`                  | Pages, HTTP routes, and UI                               | Next.js 16 App Router, React, Tailwind CSS 4 |
| `src/modules/<module>/domain`, `application` | Domain rules, use cases, and workflows                   | TypeScript                                   |
| `src/modules/<module>/infra`, `api`          | Source adapters, persistence, providers, and API schemas | Cheerio, Drizzle ORM, Zod                    |
| `scripts/worker.ts`                          | Background jobs and ordered translation sessions         | Node.js, PostgreSQL, Redis                   |
| `tests`                                      | Unit, database, and browser verification                 | Vitest, Playwright                           |

## Quick Start

### Local development

Install Node.js 22 and the pnpm version pinned in `package.json`. Start
PostgreSQL and Redis, then copy the sample environment file.

```bash
cp .env.example .env
pnpm install --frozen-lockfile
```

Set the database and Redis URLs and configure a translation provider in `.env`. Then run the migrations and start the app.

```bash
pnpm db:migrate
pnpm dev
```

Open <http://localhost:3000> and start the worker in a separate terminal.

```bash
pnpm worker
```

### Supported LLM providers

| Provider    | `TRANSLATION_PROVIDER` | Required settings    |
| ----------- | ---------------------- | -------------------- |
| OpenCode Go | `opencode-go`          | `OPENCODE_API_KEY`   |
| DeepSeek    | `deepseek-native`      | `DEEPSEEK_API_KEY`   |
| OpenRouter  | `openrouter`           | `OPENROUTER_API_KEY` |

Use the same provider settings for the app and workers. Set `TRANSLATION_DEFAULT_MODEL` to override the provider default. Use Translation settings to assign Worker, Reviewer, and System models and edit instance-wide guidelines.

### Self-hosted Docker Compose

Compose runs the app, worker replicas, PostgreSQL, and Redis. Configure `.env.production`, protect access at ingress, and check `/api/ready` before starting workers. The [runtime operations guide](docs/runtime-operations.md) covers deployment, health checks, and rollback.

## Documentation

- [Architecture](docs/architecture.md) — Module boundaries, profile state, offline storage, and job leases
- [Reader rendering](docs/reader-rendering.md) — Cozy layout, fonts, and emphasis rendering
- [Translation contracts](docs/translation-prompts.md) — Prompts, context, output, and validation
- [Translation workbench](docs/translation-workbench.md) — Batch work, glossary, quality checks, and repairs
- [Runtime operations](docs/runtime-operations.md) — Deployment, migrations, and test isolation

### Verification

Use an isolated `TEST_DATABASE_URL` for database tests and a separate seeded browser database. See the [verification setup](docs/runtime-operations.md#verification-and-isolation).

```bash
pnpm check
pnpm test
pnpm test:db
pnpm test:browser
```

## License & Visual Assets

The code is [MIT-licensed](LICENSE). Bundled fonts under `public/fonts/` keep their respective licenses, including [MaruBuri OFL.txt](public/fonts/maruburi/OFL.txt) and [Pretendard JP LICENSE.txt](public/fonts/pretendard-jp/LICENSE.txt).

The hero excerpt and all showcase screenshots use entirely synthetic demo text.
