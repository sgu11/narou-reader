# Narou Reader

| Rule                                                                                                       | Enforcement                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Keep HTTP route handlers in `src/app/api/**`. Module `api/` holds schemas                                  | ESLint module boundary via `pnpm check`                                         |
| Preserve TypeScript contracts                                                                              | `pnpm typecheck`                                                                |
| Keep guide links and the `CLAUDE.md` alias valid. Keep private environment references out of tracked files | `pnpm docs:check`                                                               |
| Verify migration and DB behavior on a disposable database                                                  | `pnpm test:migrations`, `pnpm test:db`                                          |
| Verify offline behavior and actual reader faces in Chromium                                                | `pnpm test:browser` against the production build with isolated browser fixtures |

- Keep applied SQL immutable. Stop local app pools before manual DDL. Use the
  migration recovery path in [runtime operations](docs/runtime-operations.md).
- Freeze Reviewer policy with durable work. Bump affected prompt contracts
  when changing injected instructions. [Translation contracts](docs/translation-prompts.md).
- Keep the DB test database separate from browser seed data. Skipped DB tests
  do not establish DB behavior. Keep Vitest concurrency bounded and subprocess
  timeouts explicit.
- For UI changes, inspect rendered results. Verify fonts with Chromium CDP,
  not computed CSS. [Reader rendering](docs/reader-rendering.md).
- Use the external operator runbook for private deployment targets and access.
  Preserve host configuration and data volumes.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
