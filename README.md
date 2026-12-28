# Hoenn dashboard

A live host and pod monitor for Hoenn. Bun serves the Vite app and queries Prometheus on port 3020 and Loki on port 3030. The server defaults to loopback on port 3040.

Run `npm ci --ignore-scripts` and `bun run build`, then `MONITOR_HOST=mauville.hoenn bun start` on the Hoenn network. For hot reload, run `bun run dev` in a second terminal. Vite proxies API requests to the local Bun server.

Run `bun run format:check`, `bun run lint`, and `bun run typecheck` before committing. The image workflow tests and publishes ghcr.io/devon-systems/hoenn-dashboard:sha-<commit> on main. Hoenn pins the image by digest for Flux on Mauville. Use npm to update dependencies and commit package-lock.json.

## T3 agents

The Agents page combines Prometheus process history with 30 days of run and token accounting. The host overview is independent. The API returns aggregates only.

Hoenn sets `AGENT_BIND` to Mauville’s Tailscale IPv4 address, `AGENT_HOSTS` to a JSON map of allowed Tailscale IPv4 addresses to hostnames, and `STATE_DIRECTORY` to persistent storage. The receiver listens on port 4318. Update the allowlist when replacing a machine. Prometheus scrapes `127.0.0.1:3041/metrics` for resource gauges and rolling 30-day totals. Use the selected time window in the dashboard for event-time accounting, including backfills.

- Set `T3CODE_OTLP_METRICS_URL` to the receiver’s `/v1/metrics` URL before launching T3. The receiver accepts T3’s default OTLP HTTP JSON format and keeps only process CPU, resident memory and count by group. Allow a minute for the first sample. Groups follow T3’s process classification, so unrecognized wrappers may appear under Other.
- Run `python3 collect.py http://<receiver>:4318/accounting` once a minute as the T3 user. It reads the T3 v0.1.17 SQLite projection in read-only mode and sends hashed identities, harness names, timestamps, outcomes, timings and token counts. No transcript or prompt fields are exported. A 15-minute overlap covers late reports, and a daily replay reconciles the last 30 days. The central database keys turns by provider and native turn ID, falling back to T3’s provider turn ID. Replays can upgrade partial reports. Distinct IDs cannot be matched reliably.
- Run `bun test` to exercise deduplication and retention.
