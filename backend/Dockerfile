# SupportFlow Backend - Multi-Stage Production Node.js API Container
FROM node:20-alpine AS deps

WORKDIR /app

# Install only production dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force


FROM node:20-alpine AS runner

LABEL maintainer="SupportFlow Engineering"
LABEL description="SupportFlow REST API & PostgreSQL Service (Non-Root)"

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5000

# Copy production dependencies and backend source only (no frontend assets or DB server)
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node backend/ ./backend/

USER node

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://127.0.0.1:5000/api/health || exit 1

CMD ["node", "backend/src/server.js"]

