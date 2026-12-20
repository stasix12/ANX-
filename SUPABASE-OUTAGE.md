# Supabase support — Data API outage, project `atcsfvkulltkaadanplv`

Region `ap-northeast-1`. Project status reads `ACTIVE_HEALTHY` throughout.

## Symptom

The Data API (PostgREST) returns 503/504 or hangs for **every** table read,
while the same host answers instantly on everything that does not touch
Postgres:

```
GET /                      -> 404 in 0.24s   OK
GET /auth/v1/health        -> 401 in 0.26s   OK
GET /rest/v1/              -> 401 in 0.25s   OK   (PostgREST is up)
GET /rest/v1/<any table>   -> 503, or no response at all
```

Your own health advisor reported `log_data_api_error_rate_high`:
`Data API (100% of 646 requests failing)` at 2026-12-20T04:42Z, and
`99.25% of 265 requests failing` at 2026-12-19T05:30Z.

## This is the second outage in 24 hours

Per-minute success counts from `edge_logs`, 20.12:

```
05:44  0 ok / 48 failed      05:50  0 ok / 161 failed
05:45  0 ok / 58 failed      05:51  0 ok / 164 failed
05:46  0 ok / 18 failed      05:52  0 ok / 104 failed
05:47  0 ok / 22 failed      05:53  0 ok / 138 failed
05:48  0 ok / 90 failed      05:54  0 ok / 159 failed
05:49  0 ok / 218 failed     05:55  0 ok / 147 failed
```

Twelve consecutive minutes with zero successful requests.

## It is not our query load

**With client traffic at zero** (all workers stopped, no dashboard open,
`edge_logs` shows no incoming requests), reads still return 503 in 1.4-6.0s.
Removing all load did not restore service.

## What the slow-query log actually contains

Every entry in `postgres_logs` with a `duration:` is **your own platform
monitoring**, never an application query:

```
duration: 17093.693 ms  SELECT sum(calls), sum(total_exec_time/1000)
                        FROM extensions.pg_stat_statements t1
                        JOIN pg_database t3 ON (t1.dbid=t3.oid)
                        Aggregate (cost=13.81..13.82 rows=1 width=40)

duration: 16647.992 ms  (same query)
duration: 16528.225 ms  (same query)
duration: 15321.059 ms  (same query)
duration: 11217.480 ms  SELECT 'direct', count(*) FROM pg_stat_activity ...
duration: 10249.821 ms  with normalized_pg_stat_statements as (...)
```

A plan costed at **13.81** taking **17 seconds**. No application query appears
in the slow log at any point.

`postgres_logs` contains **no** FATAL, PANIC or ERROR entries for the window —
only `canceling statement due to statement timeout` (241 in the 02:00 hour,
against 3-15 per hour for the rest of the day) and
`PGRST003 Timed out acquiring connection from connection pool`.

## What `pg_stat_activity` showed when a connection did get through

18 connections, **all `idle`**, no long-running query, nothing blocked.

## Questions

1. Is this instance CPU-throttled, and if it is burstable, had its credits
   been exhausted at these times?
2. `pg_stat_statements` aggregation taking 17s for `rows=1` suggests the
   statement cache may be pathologically large — can you check its entry
   count and whether a reset is warranted?
3. What compute size would you recommend for a sustained 13,000-16,500
   Data API requests/hour on this schema?
