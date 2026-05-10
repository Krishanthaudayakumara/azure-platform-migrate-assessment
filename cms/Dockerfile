# Multi-stage build for Directus CMS
# Stage 1: Dependencies
FROM node:18-alpine AS base

WORKDIR /app

# Install build dependencies
RUN apk add --no-cache python3 make g++ cairo-dev jpeg-dev pango-dev giflib-dev

# Stage 2: Builder
FROM base AS builder

COPY package*.json ./

RUN npm ci --only=production

# Stage 3: Runtime
FROM node:18-alpine

WORKDIR /app

# Install runtime dependencies only
RUN apk add --no-cache cairo jpeg pango giflib tini

# Copy built node_modules from builder
COPY --from=builder /app/node_modules ./node_modules

# Create directus user (non-root for security)
RUN addgroup -g 1001 -S directus && \
    adduser -S directus -u 1001

# Create required directories
RUN mkdir -p /directus/uploads /directus/extensions /directus/database && \
    chown -R directus:directus /directus

# Use tini as init process to handle signals properly
ENTRYPOINT ["/sbin/tini", "--"]

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD node -e "require('http').get('http://localhost:8055/health', (r) => {if (r.statusCode !== 200) throw new Error(r.statusCode)})"

# Default port
EXPOSE 8055

# Run as non-root user
USER directus

# Start Directus
CMD ["npx", "directus", "start"]
