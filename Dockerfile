# syntax=docker/dockerfile:1

# ==============================================================================
# DaNeon [10 Ne] — Multi-Stage Production Dockerfile (Next.js 16 + pnpm)
# Compatible with Google Cloud Run, Render, Fly.io, Railway, and VPS.
# ==============================================================================

FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate
WORKDIR /app

# 1. Install production & build dependencies (cached layer)
FROM base AS deps
RUN apk add --no-cache libc6-compat
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# 2. Build slim Next.js 16 standalone bundle
FROM base AS builder
ENV NEXT_OUTPUT_STANDALONE=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm run build

# 3. Minimal non-root production runner
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME="0.0.0.0"
ENV PORT=3000
# Reverse-proxy IP detection for per-client rate limiting:
# Cloud Run (K_SERVICE), Fly.io (FLY_APP_NAME), Render (RENDER), and Railway
# (RAILWAY_ENVIRONMENT) are auto-detected automatically.
# When deploying behind Nginx/Caddy/ALB/Cloudflare, pass `-e TRUST_PROXY_PLATFORM=proxy`
# (or `cloudflare`) at container runtime so clients never share a single 127.0.0.1 bucket.

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3000}/api/health || exit 1

CMD ["node", "server.js"]
