"""Read only accounting fields from T3's local projection. No transcripts leave the host."""
import hashlib
import json
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

# A handoff can change the local provider instance. Prefer the native turn ID.
TURNS = """
SELECT json_extract(p.payload_json, '$.driver'),
       coalesce(nullif(json_extract(t.payload_json, '$.nativeTurnRef.nativeId'), ''), t.provider_turn_id),
       unixepoch(t.completed_at),
       json_extract(t.payload_json, '$.turnTokenUsage.inputTokens'),
       json_extract(t.payload_json, '$.turnTokenUsage.outputTokens'),
       json_extract(t.payload_json, '$.turnTokenUsage.cachedInputTokens'),
       json_extract(t.payload_json, '$.turnTokenUsage.usageStatus')
FROM orchestration_v2_projection_provider_turns t
JOIN orchestration_v2_projection_provider_threads p USING(provider_thread_id)
WHERE t.completed_at >= ?
"""
RUNS = """
SELECT coalesce(json_extract(p.payload_json, '$.driver'), r.provider), r.run_id,
       unixepoch(r.completed_at), r.status,
       round((julianday(r.completed_at)-julianday(json_extract(r.payload_json,'$.startedAt')))*86400, 2),
       round((julianday(json_extract(r.payload_json,'$.startedAt'))-julianday(r.requested_at))*86400, 2)
FROM orchestration_v2_projection_runs r
LEFT JOIN orchestration_v2_projection_provider_threads p USING(provider_thread_id)
WHERE r.completed_at >= ? AND r.status IN ('completed','failed','cancelled','interrupted')
"""
PROVIDERS = {'codex', 'claudeAgent', 'opencode', 'antigravity', 'muse', 'cursor', 'grok'}


def records(path, since):
    start = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(since))
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True) as db:
        for kind, sql in [('turn', TURNS), ('run', RUNS)]:
            for provider, identity, finished, *values in db.execute(sql, (start,)):
                if not finished or not identity:
                    continue
                key = hashlib.sha256(f'{provider}:{identity}'.encode()).hexdigest()
                yield [kind, provider if provider in PROVIDERS else 'other', key, finished, *values]


def collect(url):
    state = Path.home() / '.cache/hoenn-agents'
    state.mkdir(parents=True, exist_ok=True)
    for name in ['.t3', '.t3-desktop']:
        path = Path.home() / name / 'userdata/statev2.sqlite'
        if not path.exists():
            continue
        cursor = state / name
        now = int(time.time())
        last = int(cursor.read_text()) if cursor.exists() else 0
        # Reconcile the full retention window once a day for late usage and handoffs.
        since = last - 900 if last // 86400 == now // 86400 else now - 30 * 86400
        rows = list(records(path, since))
        for i in range(0, len(rows), 500):
            req = urllib.request.Request(url, json.dumps(rows[i:i+500]).encode(),
                                         {'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=15) as response:
                if response.status != 204:
                    raise RuntimeError(response.status)
        tmp = cursor.with_suffix('.tmp')
        tmp.write_text(str(now))
        tmp.replace(cursor)


if __name__ == '__main__':
    collect(sys.argv[1])
