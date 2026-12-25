import { Database } from "bun:sqlite";

const groups = new Set([
  "codex",
  "claude",
  "antigravity",
  "opencode",
  "muse",
  "grok",
  "cursor",
  "other",
  "server",
  "electron",
  "browser",
  "terminal",
  "resource-monitor",
]);
const gauges = new Set([
  "t3_process_group_cpu_percent",
  "t3_process_group_resident_bytes",
  "t3_process_group_count",
]);
const outcomes = new Set(["completed", "cancelled", "failed", "interrupted"]);
type Attribute = { key: string; value: { stringValue?: string } };
type Export = {
  resourceMetrics: {
    resource: { attributes: Attribute[] };
    scopeMetrics: {
      metrics: {
        name: string;
        gauge?: {
          dataPoints: { attributes: Attribute[]; asDouble?: number; asInt?: string }[];
        };
      }[];
    }[];
  }[];
};
function attribute(attrs: Attribute[], key: string) {
  return attrs.find((a) => a.key === key)?.value.stringValue;
}
function amount(x: unknown) {
  if (x === null) return null;
  if (typeof x !== "number" || !Number.isFinite(x) || x > Number.MAX_SAFE_INTEGER)
    throw Error("Invalid value");
  return x < 0 ? null : x;
}

export function accounting(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS turns (
   id TEXT PRIMARY KEY, agent TEXT, finished INTEGER, input INTEGER, output INTEGER, cached INTEGER, quality INTEGER
 );
 CREATE TABLE IF NOT EXISTS runs (
   id TEXT PRIMARY KEY, agent TEXT, finished INTEGER, outcome TEXT, duration REAL, wait REAL
 );
 CREATE INDEX IF NOT EXISTS turns_time ON turns(finished);
 CREATE INDEX IF NOT EXISTS runs_time ON runs(finished);`);
  const turn = db.prepare(`INSERT INTO turns VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET input=excluded.input, output=excluded.output, cached=excluded.cached, quality=excluded.quality
 WHERE excluded.quality > turns.quality`);
  const run = db.prepare("INSERT OR IGNORE INTO runs VALUES(?,?,?,?,?,?)");
  const ingest = db.transaction((rows: unknown[][], now: number) => {
    if (!Array.isArray(rows) || rows.length > 500) throw Error("Invalid batch");
    for (const [kind, driver, id, t, a, b, c, status] of rows) {
      const agent = driver === "claudeAgent" ? "claude" : driver;
      if (
        typeof agent !== "string" ||
        !groups.has(agent) ||
        typeof id !== "string" ||
        !/^[a-f0-9]{64}$/.test(id) ||
        typeof t !== "number" ||
        !Number.isSafeInteger(t) ||
        t > now + 300
      )
        throw Error("Invalid record");
      if (t < now - 2592000) continue;
      if (kind === "turn") {
        const input = amount(a),
          output = amount(b),
          cached = amount(c);
        const quality =
          input === null || output === null ? 0 : status === "complete" ? 2 : 1;
        turn.run(id, agent, t, input, output, cached, quality);
      } else if (kind === "run" && typeof a === "string" && outcomes.has(a)) {
        run.run(id, agent, t, a, amount(b), amount(c));
      } else throw Error("Invalid record");
    }
  });
  const summary = db.query(`WITH usage AS (
 SELECT agent,count(*) turns,sum(quality=2) complete,sum(input) input,sum(output) output,sum(cached) cached
 FROM turns WHERE finished > ?1 AND finished <= ?2 GROUP BY agent
 ), performance AS (
 SELECT agent,count(*) runs,sum(outcome='failed') failed,avg(duration) duration,avg(wait) wait
 FROM runs WHERE finished > ?1 AND finished <= ?2 GROUP BY agent
 )
 SELECT * FROM usage FULL JOIN performance USING(agent) ORDER BY agent`);
  const prune = db.transaction((before: number) => {
    db.query("DELETE FROM runs WHERE finished < ?").run(before);
    db.query("DELETE FROM turns WHERE finished < ?").run(before);
  });
  return {
    ingest,
    summary: (start: number, end: number) => summary.all(start, end),
    prune,
  };
}

export function startAgents() {
  if (!Bun.env.AGENT_BIND) return;
  const db = accounting(Bun.env.STATE_DIRECTORY + "/agents.sqlite");
  const hosts = new Map(
    Object.entries(JSON.parse(Bun.env.AGENT_HOSTS!) as Record<string, string>),
  );
  const samples = new Map<string, { at: number; lines: string[] }>();
  const now = () => Math.floor(Date.now() / 1000);
  const cleanup = () => db.prune(now() - 2592000);
  cleanup();
  setInterval(cleanup, 3600000);
  Bun.serve({
    hostname: Bun.env.AGENT_BIND,
    port: 4318,
    maxRequestBodySize: 4 * 1024 * 1024,
    async fetch(req, server) {
      const host = hosts.get(server.requestIP(req)?.address ?? "");
      if (
        !host ||
        req.method !== "POST" ||
        !req.headers.get("content-type")?.startsWith("application/json")
      )
        return new Response(null, { status: 403 });
      try {
        const path = new URL(req.url).pathname;
        if (path === "/accounting") {
          db.ingest(await req.json(), now());
          return new Response(null, { status: 204 });
        }
        if (path !== "/v1/metrics") return new Response(null, { status: 404 });
        // Keep only the three process gauges. Never promote arbitrary OTLP attributes to labels.
        const bytes = new Uint8Array(await req.arrayBuffer());
        const body =
          req.headers.get("content-encoding") === "gzip"
            ? Bun.gunzipSync(bytes)
            : bytes;
        const payload = JSON.parse(new TextDecoder().decode(body)) as Export;
        for (const resource of payload.resourceMetrics) {
          const instance = attribute(
            resource.resource.attributes,
            "service.instance.id",
          );
          if (!instance || !/^[a-zA-Z0-9._-]{1,80}$/.test(instance)) continue;
          const lines: string[] = [];
          for (const scope of resource.scopeMetrics)
            for (const { name, gauge } of scope.metrics) {
              if (!gauges.has(name)) continue;
              for (const point of gauge?.dataPoints ?? []) {
                const agent = attribute(point.attributes, "group");
                const value = point.asDouble ?? Number(point.asInt);
                if (agent && groups.has(agent) && Number.isFinite(value))
                  lines.push(
                    `${name}{host="${host}",agent="${agent}",server_id="${instance}"} ${value}`,
                  );
              }
            }
          if (lines.length) samples.set(host + ":" + instance, { at: now(), lines });
        }
        return Response.json({});
      } catch {
        return new Response(null, { status: 400 });
      }
    },
  });
  Bun.serve({
    hostname: "127.0.0.1",
    port: 3041,
    fetch() {
      const lines: string[] = [];
      for (const [key, sample] of samples) {
        if (sample.at < now() - 120) samples.delete(key);
        else lines.push(...sample.lines);
      }
      for (const row of db.summary(now() - 2592000, now()) as Record<
        string,
        string | number | null
      >[]) {
        for (const field of [
          "input",
          "output",
          "cached",
          "runs",
          "failed",
          "turns",
          "complete",
        ]) {
          if (row[field] != null)
            lines.push(`hoenn_agent_${field}_30d{agent="${row.agent}"} ${row[field]}`);
        }
      }
      return new Response(lines.join("\n") + "\n", {
        headers: { "Content-Type": "text/plain; version=0.0.4" },
      });
    },
  });
  return db;
}
