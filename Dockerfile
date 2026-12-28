FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS bun
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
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
