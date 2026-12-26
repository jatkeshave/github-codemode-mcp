# syntax=docker/dockerfile:1

FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
ENV PNPM_HOME=/pnpm \
    PATH="/pnpm/bin:$PATH"
COPY --from=ghcr.io/pnpm/pnpm:12@sha256:e995993dd0438c025b50b4aa23206755956c391793a3ee3ad84afe34e843a881 /opt/pnpm /opt/pnpm
RUN ln -sf /opt/pnpm/pn /usr/local/bin/pn \
    && ln -sf /opt/pnpm/pnpm /usr/local/bin/pnpm \
    && ln -sf /opt/pnpm/pnpx /usr/local/bin/pnpx \
    && ln -sf /opt/pnpm/pnx /usr/local/bin/pnx
WORKDIR /app

FROM base AS build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY specs ./specs
RUN pnpm run build

FROM base AS prod-deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS runtime
LABEL org.opencontainers.image.title="@jatkeshave/github-codemode-mcp" \
      org.opencontainers.image.description="Complete GitHub REST OpenAPI 3 & GraphQL passthrough MCP server powered by Cloudflare Code Mode" \
      org.opencontainers.image.source="https://github.com/jatkeshave/github-codemode-mcp" \
      org.opencontainers.image.licenses="MIT" \
      io.modelcontextprotocol.server.name="io.github.jatkeshave/github-codemode-mcp"

WORKDIR /app
ENV NODE_ENV=production

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json server.json LICENSE README.md ./

USER node

ENTRYPOINT ["node", "dist/cli.js"]
