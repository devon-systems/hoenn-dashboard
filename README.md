# Hoenn dashboard

A live host and pod monitor for Hoenn. Bun serves the Vite app and queries Prometheus on port 3020 and Loki on port 3030. The server defaults to loopback on port 3040.

Run `bun install --frozen-lockfile` and `bun run build`, then `MONITOR_HOST=mauville.hoenn bun start` on the Hoenn network. For hot reload, run `bun run dev` in a second terminal. Vite proxies API requests to the local Bun server.

Run `bun run format:check`, `bun run lint`, and `bun run typecheck` before committing. Hoenn pins this repository as a flake input and builds package.nix for Mauville. When dependencies change, refresh the fixed output hash in package.nix.
