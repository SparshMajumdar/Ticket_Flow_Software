# SupportFlow Precision Enterprise - Full-Stack Node.js & Express Container
FROM node:20-alpine

LABEL maintainer="SupportFlow Engineering"
LABEL description="Customer Support Ticket Management System (Express API + Frontend)"

WORKDIR /app

# Install production dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy backend and frontend source
COPY backend/ ./backend/
COPY frontend/ ./frontend/

# Serve Express on port 80 inside the container so port 8080:80 mappings work seamlessly
ENV NODE_ENV=production
ENV PORT=80

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://127.0.0.1:80/healthz || exit 1

CMD ["node", "backend/src/server.js"]
