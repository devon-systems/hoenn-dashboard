import { startAgents } from "./agents";
const accounting = startAgents();
const group =
  'cluster="hoenn",job="t3",agent=~"codex|claude|opencode|antigravity|grok|cursor|muse|server|electron|other"';
const agents = {
  cpu: `sum by(host,agent) (t3_process_group_cpu_percent{${group}})`,
  memory: `sum by(host,agent) (t3_process_group_resident_bytes{${group}}) / 1048576`,
  processes: `sum by(host,agent) (t3_process_group_count{${group}})`,
};
const node = 'cluster="hoenn",job="node"';
const root = node + ',mountpoint=~"/|/System/Volumes/Data"';
const darwin = node + ',os="darwin"';
// Keep pre-migration CPU and memory history until it expires in Prometheus.
const mac = 'cluster="hoenn",job="macmon"';
const metrics = {
  cpu: `100 * (1 - avg by(host) (rate(node_cpu_seconds_total{${node},mode="idle"}[5m]))) or 100 * avg by(host) (avg_over_time(macmon_cpu_active_ratio{${mac}}[5m]))`,
  memory: `max by(host) (
    100 * (1 - node_memory_MemAvailable_bytes{${node}} / node_memory_MemTotal_bytes{${node}})
    or 100 * (node_memory_active_bytes{${darwin}} + node_memory_wired_bytes{${darwin}} + node_memory_compressed_bytes{${darwin}}) / node_memory_total_bytes{${darwin}}
  ) or 100 * max by(host) (macmon_memory_ram_used_bytes{${mac}} / macmon_memory_ram_total_bytes{${mac}})`,
  disk: `max by(host) (100 * (1 - node_filesystem_avail_bytes{${root}} / node_filesystem_size_bytes{${root}}))`,
  load: `node_load1{${node}}`,
  // Core IDs are local to a package. Apple silicon has one thread per core.
  cores: `count by(host) (group by(host,package,core) (node_cpu_info{${node},package!="",core!=""}))
    or (count by(host) (node_cpu_seconds_total{${darwin},mode="idle"}) and on(host) node_uname_info{${darwin},machine="arm64"})`,
};
const containers =
  'cluster="hoenn",job="cadvisor",container!="",container!="POD",pod!=""';
const pods = {
  cpu: `sum by(namespace,pod) (rate(container_cpu_usage_seconds_total{${containers}}[5m]))`,
  memory: `sum by(namespace,pod) (container_memory_working_set_bytes{${containers}}) / 1048576`,
};
const ranges = new Map([
  ["1h", 3600],
  ["6h", 21600],
  ["24h", 86400],
  ["7d", 604800],
  ["30d", 2592000],
]);
type Sample = [number, string];
type Series = {
  metric: Record<string, string>;
  values: Sample[];
  value: Sample;
};
type Stream = { stream: { namespace?: string }; values: [string, string][] };
async function query<T>(path: string, params: Record<string, string>) {
  const host = Bun.env.MONITOR_HOST ?? "127.0.0.1";
  const response = await fetch(
    `http://${host}:${path.startsWith("/loki") ? 3030 : 3020}${path}?${new URLSearchParams(params)}`,
    { signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) throw Error(`Upstream ${response.status}`);
  const result = (await response.json()) as { data: { result: T[] } };
  return result.data.result;
}
async function snapshot(view: string, seconds: number) {
  const end = Math.floor(Date.now() / 1000);
  const interval = { start: String(end - seconds), end: String(end) };
  if (view === "events") {
    const streams = await query<Stream>("/loki/api/v1/query_range", {
      ...interval,
      query: '{cluster="hoenn",job="kubernetes-events"}',
      limit: "100",
      direction: "backward",
    });
    return streams
      .flatMap(({ stream, values }) =>
        values.map(([time, line]) => {
          const { name, kind, reason, type, msg } = JSON.parse(line);
          return {
            time: Number(time) / 1e6,
            namespace: stream.namespace,
            name,
            kind,
            reason,
            type,
            msg,
          };
        }),
      )
      .sort((a, b) => b.time - a.time);
  }
  const history = view !== "pods";
  const step = Math.max(60, seconds / 240);
  const rows = await Promise.all(
    Object.entries(view === "agents" ? agents : history ? metrics : pods).map(
      async ([key, expr]) => {
        const series = await query<Series>(
          history ? "/api/v1/query_range" : "/api/v1/query",
          history
            ? { ...interval, step: String(step), query: expr }
            : { query: expr, time: interval.end },
        );
        return [
          key,
          series.map(({ metric, values, value }) => ({
            name:
              view === "agents"
                ? metric.agent
                : history
                  ? metric.host
                  : metric.namespace + "/" + metric.pod,
            host: view === "agents" ? metric.host : undefined,
            points: (history ? values : [value]).map(([t, v]) => [t, Number(v)]),
          })),
        ] as const;
      },
    ),
  );
  return {
    end,
    step,
    seconds,
    usage:
      view === "agents" ? (accounting?.summary(end - seconds, end) ?? []) : undefined,
    rows: Object.fromEntries(rows),
  };
}
const cache = new Map<string, { until: number; data: Promise<unknown> }>();
Bun.serve({
  hostname: Bun.env.BIND_ADDRESS ?? "127.0.0.1",
  port: 3040,
  idleTimeout: 20,
  async fetch(req) {
    const { pathname, searchParams } = new URL(req.url);
    if (req.method !== "GET") return new Response(null, { status: 405 });
    const match = pathname.match(/^\/api\/(hosts|pods|events|agents)$/);
    if (match) {
      const view = match[1];
      const seconds = ranges.get(
        view === "pods" ? "1h" : (searchParams.get("range") ?? "1h"),
      );
      if (!seconds) return new Response(null, { status: 400 });
      const key = view + seconds;
      let entry = cache.get(key);
      if (!entry || entry.until <= Date.now()) {
        entry = { until: Date.now() + 20000, data: snapshot(view, seconds) };
        cache.set(key, entry);
      }
      try {
        return Response.json(await entry.data, {
          headers: { "Cache-Control": "no-store" },
        });
      } catch (error) {
        cache.delete(key);
        console.error(error);
        return new Response(null, { status: 502 });
      }
    }
    const file = /^\/assets\/[\w.-]+$/.test(pathname)
      ? pathname
      : ["/", "/pods", "/events", "/agents"].includes(pathname)
        ? "/index.html"
        : null;
    if (!file) return new Response(null, { status: 404 });
    return new Response(Bun.file(import.meta.dir + "/dist" + file), {
      headers: {
        "Content-Security-Policy":
          "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      },
    });
  },
});
