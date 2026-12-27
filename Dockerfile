# ==============================================================================
# PROFIT BULL — PRODUCTION GOOGLE CLOUD RUN CONTAINER
# ==============================================================================
# Builds the Vite React frontend and runs the Express + Angel One SmartAPI
# execution backend on Node.js 22 (native node:sqlite, non-root user).
# ==============================================================================

FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --legacy-peer-deps

COPY . .
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

# Create non-root runtime user and writable SQLite data directory
RUN groupadd -r profitbull && useradd -r -g profitbull -m profitbull \
  && mkdir -p /app/data \
  && chown -R profitbull:profitbull /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --legacy-peer-deps && ./node_modules/.bin/tsx --version

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/src/types ./src/types
COPY --from=builder /app/src/utils ./src/utils
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/firebase-applet-config.json ./firebase-applet-config.json

RUN chown -R profitbull:profitbull /app
USER profitbull

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
