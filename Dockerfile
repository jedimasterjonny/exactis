# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

FROM docker.io/oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
# Override bunfig.toml's isolated linker inside the container build so
# @vercel/nft traces @google-cloud/firestore and @google-cloud/storage
# without .bun/ symlink failures while dev/CI stay strict isolated.
RUN bun install --frozen-lockfile --linker hoisted

FROM docker.io/library/node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN ./node_modules/.bin/next build \
  && test -f .next/standalone/server.js \
  && find .next/standalone/node_modules/@google-cloud/firestore/build/protos -name 'firestore.proto' | grep -q .

FROM docker.io/library/node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS runner
WORKDIR /app
ENV HOSTNAME=0.0.0.0 \
    KEEP_ALIVE_TIMEOUT=55000 \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=640" \
    PORT=8080
RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && mkdir -p .next \
  && chown nextjs:nodejs .next
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
USER nextjs
EXPOSE 8080
CMD ["node", "server.js"]
