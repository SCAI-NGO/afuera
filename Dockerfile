# SPDX-License-Identifier: AGPL-3.0-or-later
# Base images by digest; the tag in the comment is what Dependabot follows.

# node:26-slim
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /src
RUN npm install -g pnpm@10.32.1 bun@1.4.5
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/crypto-formats/package.json packages/crypto-formats/
COPY packages/shared/package.json packages/shared/
COPY packages/client/package.json packages/client/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile --filter @afuera/server... --filter @afuera/web...
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
ARG VERSION=0.0.0-dev
RUN pnpm --filter @afuera/web build && pnpm --filter @afuera/server build

# oven/bun:1.4.5-slim
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
ARG VERSION=0.0.0-dev
ARG GIT_SHA=""
ARG BUILT_AT=""
WORKDIR /app
COPY --from=build /src/apps/server/dist/afuera.js /app/afuera.js
COPY --from=build /src/apps/web/dist /app/web
COPY LICENSE /app/LICENSE
RUN printf '%s\n' "$VERSION ($GIT_SHA, $BUILT_AT)" > /app/VERSION && \
    printf '#!/bin/sh\nexec bun /app/afuera.js "$@"\n' > /usr/local/bin/afuera && \
    chmod 0755 /usr/local/bin/afuera
ENV AFUERA_PORT=8080 \
    AFUERA_WEB_DIR=/app/web \
    NODE_ENV=production
EXPOSE 8080
USER bun
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "/app/afuera.js", "healthcheck"]
ENTRYPOINT ["bun", "/app/afuera.js"]
CMD ["serve"]
