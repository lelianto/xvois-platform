FROM node:24-bookworm-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY . .
# NODE_ENV must not be "production" here, or npm ci skips devDependencies needed for the Next build.
RUN npm ci && npm run build:web && npm prune --omit=dev && npm cache clean --force

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8080 \
    XVOIS_SELLERS_DIR=/app/deploy/sellers
WORKDIR /app
COPY --from=build /app /app
# Next writes only to its cache at run time.
RUN mkdir -p apps/web/.next/cache && chown -R node:node apps/web/.next/cache
USER node
EXPOSE 8080
CMD ["node", "scripts/web-cli.mjs", "start"]
