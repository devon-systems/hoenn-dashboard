FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run format:check && npm run lint && npm run typecheck && bun test && npm run build

FROM bun
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server.ts agents.ts ./
USER 65534:65534
EXPOSE 3040
ENTRYPOINT ["bun", "server.ts"]
