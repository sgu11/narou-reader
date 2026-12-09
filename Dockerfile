FROM node:22.23.4-alpine AS base
# Corepack honors the "packageManager" field in package.json (single source of
# truth for the pnpm version). pnpm 10.16+ defaults strict-dep-builds=true and
# hard-errors when packages with build scripts (esbuild, sharp, unrs-resolver)
# aren't on the approval list — see the install flags below.
RUN corepack enable

# --- Dependencies ---
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY v2/package.json ./v2/package.json
RUN pnpm install --frozen-lockfile --config.strict-dep-builds=false

# --- Build ---
FROM base AS builder
WORKDIR /app
ARG APP_REVISION=dev
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ENV APP_REVISION=${APP_REVISION}
# Dummy DATABASE_URL so env validation passes during build (not used at runtime)
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN set -eu; \
    revision="$APP_REVISION"; \
    if [ -f .git/HEAD ]; then \
      head_ref="$(cat .git/HEAD)"; \
      case "$head_ref" in \
        ref:\ *) \
          ref_name="${head_ref#ref: }"; \
          ref_path=".git/$ref_name"; \
          if [ -f "$ref_path" ]; then \
            revision="$(cut -c1-7 "$ref_path")"; \
          elif [ -f .git/packed-refs ]; then \
            packed="$(grep " $ref_name$" .git/packed-refs | head -n 1 | cut -c1-7 || true)"; \
            revision="${packed:-$revision}"; \
          fi \
          ;; \
        *) \
          revision="$(printf '%s' "$head_ref" | cut -c1-7)" \
          ;; \
      esac; \
    fi; \
    printf '%s\n' "${revision:-dev}" > .app-revision
RUN pnpm build

# --- Production dependencies (runtime only, no dev toolchain in the image) ---
FROM base AS prod-deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY v2/package.json ./v2/package.json
RUN pnpm install --frozen-lockfile --prod --config.strict-dep-builds=false

# --- Production ---
FROM base AS runner
WORKDIR /app
ARG APP_REVISION=dev
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV APP_REVISION=${APP_REVISION}

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/src ./src
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/.app-revision ./.app-revision

# Migration runner and SQL files (no drizzle-kit/esbuild needed at runtime)
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/migrate.mjs ./migrate.mjs
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --chown=nextjs:nodejs docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x docker-entrypoint.sh

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# busybox wget resolves localhost to ::1 but Next listens on IPv4 only
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/api/ready || exit 1

CMD ["sh", "docker-entrypoint.sh"]
