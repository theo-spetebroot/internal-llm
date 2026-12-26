# syntax=docker/dockerfile:1

# Production image of the web client: the Vite build served by Nginx, which also proxies /api
# to the API. Build from the web/ folder: docker build -t internal-llm-web .
# Exact tags so that builds are reproducible (Node: same major as .nvmrc; Nginx: stable).
ARG NODE_IMAGE=node:24.24.0-trixie-slim
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.30.6-trixie

# --- Build -----------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
# Typecheck + Vite production build into dist/.
RUN npm run build

# --- Runtime ---------------------------------------------------------------------------------
# Unprivileged variant: Nginx runs as a non-root user (uid 101) and listens on 8080.
FROM ${NGINX_IMAGE} AS runtime

# The Nginx image is only rebuilt when Nginx is released, so its Debian packages fall behind the
# security fixes (the image scan of the CI fails on a fixed HIGH or CRITICAL vulnerability).
# Install the fixes the repositories already have. A cached layer would replay an old upgrade:
# the CI and the publish workflow build this stage with `no-cache-filter: runtime`.
USER root
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*
USER 101

# Where /api is proxied (host:port). Substituted into the template when the container starts.
ENV API_UPSTREAM=api:3000

COPY nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 8080

# Nginx itself is up (the API has its own health check).
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8080/"]
