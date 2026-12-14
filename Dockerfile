# syntax=docker/dockerfile:1
FROM node:22-alpine

WORKDIR /app

# Install all dependencies (tsx is required at runtime by `npm start`)
COPY package.json package-lock.json ./
RUN npm ci --include=dev

# Copy application source (includes client/public logos used by PDF generator)
COPY . .

# Build frontend static bundle as well (works standalone or behind Cloudflare Pages)
RUN npm run build

# Ensure upload directory exists for chat attachments
RUN mkdir -p /app/data/uploads

ENV NODE_ENV=production
ENV PORT=4000
ENV API_HOST=0.0.0.0
ENV TRUST_PROXY=true

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-4000}/api/health || exit 1

CMD ["npm", "start"]
