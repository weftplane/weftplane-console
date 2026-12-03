# Build stage: compile the tokens package, BFF, and SPA.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY packages/design-tokens/package.json packages/design-tokens/package.json
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY server server
COPY web web
RUN pnpm build

# Runtime: static assets + BFF in one process; no runtime deps (the BFF is
# zero-dependency node:http), non-root.
FROM node:22-alpine
WORKDIR /app
COPY --from=build /src/server/dist ./server
COPY --from=build /src/web/dist ./web
ENV NODE_ENV=production \
    WFP_WEB_DIST=/app/web \
    WFP_COOKIE_SECURE=1 \
    PORT=8090
EXPOSE 8090
# Numeric uid: kubelet cannot verify runAsNonRoot against the non-numeric
# "node" name (CreateContainerConfigError); node:22-alpine's node user is 1000.
USER 1000:1000
CMD ["node", "server/index.js"]
