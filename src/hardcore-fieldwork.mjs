import { flattenPlan } from './explain.mjs';

// Field tests run on the learner's database. Time windows use the dataset clock
// so the evidence remains meaningful even weeks after seeding.
export const fieldwork = {
  '00': {
    title: 'Verify the deployment, not just the extension',
    brief: 'A deployment ticket claims both fleet tables use time partitioning. Audit the claim without relying on table names.',
    probe: `SELECT hypertable_schema, hypertable_name, num_chunks
FROM timescaledb_information.hypertables ORDER BY 1, 2;`,
    task: 'Report both public fleet relations (readings and sensors) as relation, chunks. Use zero for ordinary tables and sort by relation.',
    hint: 'Start with information_schema.tables. LEFT JOIN the view in the probe on both schema and name; coalesce the missing chunk count.',
    solution: `SELECT t.table_name AS relation, coalesce(h.num_chunks, 0) AS chunks
FROM information_schema.tables AS t
LEFT JOIN timescaledb_information.hypertables AS h
  ON (h.hypertable_schema, h.hypertable_name) = (t.table_schema, t.table_name)
WHERE t.table_schema = 'public' AND t.table_name IN ('readings','sensors')
ORDER BY relation;`,
    meaning: 'A positive count is evidence of physical chunks. Zero alone cannot distinguish an ordinary table from a newly created, empty hypertable: check whether its catalog row exists.',
  },
  '01': {
    title: 'Locate the chunk that owns the newest event',
    brief: 'Operations needs a physical chunk name to investigate the newest fleet event. The most recently created chunk is not necessarily the one that contains that timestamp.',
    probe: `SELECT chunk_name, range_start, range_end
FROM timescaledb_information.chunks
WHERE hypertable_name = 'readings' ORDER BY range_start DESC LIMIT 3;`,
    task: 'For public.readings, return chunk_name and latest (the maximum reading time) for the chunk that owns that event.',
    hint: 'Cross join a one-row max(time) query with the chunk catalog, then apply half-open bounds.',
    solution: `SELECT chunk_name, latest
FROM timescaledb_information.chunks
CROSS JOIN (SELECT max(time) AS latest FROM readings) AS event
WHERE hypertable_schema = 'public' AND hypertable_name = 'readings'
  AND range_start <= latest AND latest < range_end;`,
    meaning: 'The result names the physical range responsible for this event. It does not imply the event arrived when the chunk was created.',
  },
  '02': {
    title: 'Put the actual latest measurement on each site dashboard',
    brief: 'The dashboard needs a device and its temperature from the same observation. Many devices report at the same instant, so specify which one wins.',
    probe: `SELECT s.site, r.sensor_id, r.time, r.temperature
FROM readings r JOIN sensors s USING (sensor_id)
ORDER BY r.time DESC, r.sensor_id LIMIT 12;`,
    task: 'Return site, sensor_id, time, temperature for one newest reading per site. For tied times pick the smallest sensor_id, then the highest non-null temperature. Sort by site.',
    hint: 'DISTINCT ON (site) keeps the first row in each site. Give it an ordering that expresses all tie-breakers.',
    solution: `SELECT DISTINCT ON (site) site, sensor_id, time, temperature
FROM readings JOIN sensors USING (sensor_id)
ORDER BY site, time DESC, sensor_id, temperature DESC NULLS LAST;`,
    meaning: 'A row selection keeps the device, time and temperature together. The tie-breaker is a product rule, not evidence that the chosen device reported later.',
  },
  '03': {
    title: 'Publish an honest fleet humidity coverage rate',
    brief: 'Sensors keep reporting even when humidity is missing. Build an hourly summary that another analyst can combine without reading the raw observations again.',
    probe: `SELECT time_bucket('1 hour', time) AS hour,
       count(humidity) AS valid, count(*) AS samples
FROM readings GROUP BY hour ORDER BY hour DESC LIMIT 6;`,
    task: 'Use all readings. Return one row: hours (number of occupied hourly buckets) and coverage_pct (percentage of samples with non-null humidity, rounded to two decimals).',
    hint: 'Build valid and samples per hour without LIMIT. Count those groups, then divide the combined valid count by the combined sample count.',
    solution: `WITH hourly AS (
  SELECT time_bucket('1 hour', time) AS hour, count(humidity) AS valid, count(*) AS samples
  FROM readings GROUP BY hour
)
SELECT count(*) AS hours, round(100 * sum(valid) / sum(samples), 2) AS coverage_pct FROM hourly;`,
    meaning: 'You can combine counts from partial hours and full hours. Averaging their percentages would give both hours equal influence regardless of sample count.',
  },
  '04': {
    title: 'Sign off on measured storage savings',
    brief: 'Finance wants a storage ratio. A fresh seed has only rowstore chunks, so “we have no measurement yet” must be a possible answer.',
    probe: `SELECT chunk_name, before_compression_total_bytes, after_compression_total_bytes
FROM chunk_columnstore_stats('public.readings') ORDER BY chunk_name LIMIT 8;`,
    task: 'Return one row with measured_chunks and ratio for chunks with known before-bytes and positive after-bytes. Divide combined before-bytes by combined after-bytes, rounding to two decimals. No measurements means 0 chunks and NULL ratio.',
    hint: 'Filter before aggregating. A count over no rows is zero; a sum over no rows is NULL.',
    solution: `SELECT count(*) AS measured_chunks,
       round(sum(before_compression_total_bytes)::numeric / sum(after_compression_total_bytes), 2) AS ratio
FROM chunk_columnstore_stats('public.readings')
WHERE before_compression_total_bytes IS NOT NULL AND after_compression_total_bytes > 0;`,
    meaning: 'The ratio describes measured conversions, not the entire database. The result changes after the columnstore workshop; an unmeasured ratio is not 1:1.',
  },
  '05': {
    title: 'Preview expiration without deleting history',
    brief: 'Model a retention rule at the time of the newest fleet observation. Chunks older than ten days are eligible by age, but reporting has verified raw data only through the fourteen-day cutoff.',
    probe: `SELECT max(time) AS dataset_clock, max(time) - interval '10 days' AS age_cutoff,
       max(time) - interval '14 days' AS verified_through FROM readings;`,
    task: 'For public.readings, return eligible (chunks ending at or before the age cutoff) and blocked (eligible chunks ending after verified_through). Do not drop chunks.',
    hint: 'Join chunk ranges to the dataset clock. Count the eligible set, then count its unverified subset with FILTER.',
    solution: `WITH clock AS (SELECT max(time) AS t FROM readings)
SELECT count(*) AS eligible,
       count(*) FILTER (WHERE range_end > t - interval '14 days') AS blocked
FROM timescaledb_information.chunks CROSS JOIN clock
WHERE hypertable_schema = 'public' AND hypertable_name = 'readings'
  AND range_end <= t - interval '10 days';`,
    meaning: 'Blocked chunks pass the age test but fail the stated repair contract. The verified boundary here was a scenario input, not a watermark discovered in your database.',
  },
  '06': {
    title: 'Hand billing a counter audit, not a sum of meter displays',
    brief: 'The fleet has independent cumulative energy meters. Build a Toolkit counter state per device; combining meters first would turn ordinary differences between devices into apparent resets.',
    probe: `SELECT sensor_id, time, energy_kwh FROM readings
WHERE sensor_id = 1 ORDER BY time LIMIT 5;`,
    task: 'Using counter_agg, return sensor_id, resets and used_kwh over all available observations per sensor. Round the observed increase to two decimals and order by sensor_id.',
    hint: 'Group by sensor_id, build counter_agg(time, energy_kwh), then read num_resets and delta from each state.',
    solution: `WITH meters AS (
  SELECT sensor_id, counter_agg(time, energy_kwh) AS state
  FROM readings GROUP BY sensor_id
)
SELECT sensor_id, num_resets(state) AS resets, round(delta(state)::numeric, 2) AS used_kwh
FROM meters ORDER BY sensor_id;`,
    meaning: 'Zero resets is a legitimate measured result on the seeded meters. Delta covers the observed interval; it cannot recover energy consumed before the first reading.',
  },
  '07': {
    title: 'Compare block work, not stopwatch anecdotes',
    brief: 'Measure two actual dashboard queries. One aggregates a sensor’s entire history; the other restricts the time window. Read shared block activity at the root, where child work is already included.',
    plans: {
      history: 'SELECT avg(temperature) FROM readings WHERE sensor_id = 1',
      hour: "SELECT avg(temperature) FROM readings WHERE sensor_id = 1 AND time > (SELECT max(time) FROM readings) - interval '1 hour'",
    },
    probe: `SELECT probe, node, shared_hits, shared_reads
FROM plan_nodes WHERE depth = 0 ORDER BY probe;`,
    task: 'Return probe and blocks (shared hits plus reads) for each root, in ascending probe-name order. Do not sum descendants or assume which query wins.',
    hint: 'Each plan has one depth-zero row. A hit is an access served from memory, not a skipped access.',
    solution: `SELECT probe, shared_hits + shared_reads AS blocks
FROM plan_nodes WHERE depth = 0 ORDER BY probe;`,
    meaning: 'This measures PostgreSQL shared-buffer accesses, not unique disk pages or a latency guarantee. The narrower query also pays for finding the dataset clock.',
  },
  '08': {
    title: 'Reconstruct a dashboard during the outage',
    brief: 'Replay the fleet at one hour into the seeded sensor-7 outage: the newest fleet timestamp minus three days plus one hour. Using today’s latest reading would silently look into the future.',
    probe: `SELECT max(time) - interval '3 days' + interval '1 hour' AS as_of
FROM readings;`,
    task: 'As of that instant, return each enrolled sensor_id and status: never_seen if it had no reading yet, stale if its latest reading was more than ten minutes old, otherwise fresh. Order by sensor_id.',
    hint: 'Start with sensors. LEFT JOIN only readings at or before as_of; preserve devices without a match. Compare max(time) per device with as_of.',
    solution: `WITH clock AS (SELECT max(time) - interval '3 days' + interval '1 hour' AS t FROM readings)
SELECT s.sensor_id, CASE WHEN max(r.time) IS NULL THEN 'never_seen'
       WHEN max(r.time) < t - interval '10 minutes' THEN 'stale' ELSE 'fresh' END AS status
FROM sensors s CROSS JOIN clock LEFT JOIN readings r ON r.sensor_id = s.sensor_id AND r.time <= t
GROUP BY s.sensor_id, t ORDER BY s.sensor_id;`,
    meaning: 'On the seeded fleet, sensor 7 is stale while its peers are fresh. This establishes silence, not its cause: a broken sensor and a delayed network can look identical.',
  },
  '09': {
    title: 'Check the index contract before promising a heap-free lookup',
    brief: 'A reviewer says indexing sensors by ID means a lookup by ID can also return its site from the index. Inspect the database’s actual index definition rather than trusting its name.',
    probe: `SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'sensors' ORDER BY indexname;`,
    task: 'Inventory the public.sensors primary index using pg_index. Return index_name, key_columns and included_columns as counts for the last two fields (one row).',
    hint: 'indexrelid names the physical index; indnkeyatts excludes INCLUDE columns while indnatts includes them. Join pg_class to return the bare index name.',
    solution: `SELECT c.relname AS index_name, i.indnkeyatts AS key_columns,
       i.indnatts - i.indnkeyatts AS included_columns
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
WHERE i.indrelid = 'public.sensors'::regclass AND i.indisprimary;`,
    meaning: 'On a fresh seed the primary index stores sensor_id and has no included columns. Even a covering index would not prove zero heap visits: verify visibility work in the executed plan.',
  },
  '10': {
    title: 'Build an independent oracle for a bitmap dashboard',
    brief: 'A dashboard labels devices as new, returning or gone. Before trusting a compressed-set implementation, derive the exact membership comparison from raw IDs on either side of the known outage.',
    probe: `SELECT max(time) - interval '3 days' AS outage_start FROM readings;`,
    task: 'Compare the hour immediately before outage_start with the hour starting there (start inclusive, end exclusive). Return one row with new_devices, returning_devices and gone_devices. Count each device once per hour.',
    hint: 'Group by sensor_id across the two-hour window. bool_or(time < outage_start) and its counterpart tell you which side had a reading.',
    solution: `WITH clock AS (SELECT max(time) - interval '3 days' AS t FROM readings),
members AS (
  SELECT sensor_id, bool_or(time < t) AS was, bool_or(time >= t) AS now_present
  FROM readings CROSS JOIN clock WHERE time >= t - interval '1 hour' AND time < t + interval '1 hour'
  GROUP BY sensor_id
)
SELECT count(*) FILTER (WHERE NOT was AND now_present) AS new_devices,
       count(*) FILTER (WHERE was AND now_present) AS returning_devices,
       count(*) FILTER (WHERE was AND NOT now_present) AS gone_devices FROM members;`,
    meaning: 'The three counts are set differences and an intersection, not differences of hourly totals. They are a baseline against which to check a roaring-bitmap implementation; no optional extension is needed here.',
  },
  '11': {
    title: 'Prepare a bounded refresh for a hypothetical correction',
    brief: 'An operator plans to correct the first and last observed readings of sensor 7. Determine which hourly buckets need repair without changing any source data or running a refresh.',
    probe: `SELECT min(time) AS first_event, max(time) AS last_event
FROM readings WHERE sensor_id = 7;`,
    task: 'Return one row per distinct affected hour as refresh_start and refresh_end. Include the whole bucket and sort by start. Do not request one giant window spanning the two events.',
    hint: 'Turn min and max into two rows with UNION. Apply time_bucket to each timestamp and use the next bucket boundary as the exclusive end.',
    solution: `WITH events AS (
  SELECT min(time) AS t FROM readings WHERE sensor_id = 7
  UNION SELECT max(time) FROM readings WHERE sensor_id = 7
)
SELECT DISTINCT time_bucket('1 hour', t) AS refresh_start,
       time_bucket('1 hour', t) + interval '1 hour' AS refresh_end
FROM events WHERE t IS NOT NULL ORDER BY refresh_start;`,
    meaning: 'Two isolated corrections need not trigger a month-long refresh. These are candidate windows; they do not prove an aggregate exists or that either correction has already happened.',
  },
  '12': {
    title: 'Measure the weakest chunk for your segment key',
    brief: 'A proposed sensor_id segment key repeats often across fleet history. Check how often it repeats within each occupied readings chunk before recommending columnstore conversion.',
    probe: `SELECT tableoid::regclass::text AS chunk, sensor_id, count(*) AS n
FROM readings GROUP BY tableoid, sensor_id ORDER BY n, chunk, sensor_id LIMIT 6;`,
    task: 'For each physical readings table, calculate average readings per distinct sensor. Return the three lowest as chunk (tableoid::regclass::text) and rows_per_sensor rounded to one decimal. Rank by the rounded value, then chunk name.',
    hint: 'Within each tableoid, divide count(*) by count(DISTINCT sensor_id) using numeric division.',
    solution: `SELECT tableoid::regclass::text AS chunk,
       round(count(*)::numeric / count(DISTINCT sensor_id), 1) AS rows_per_sensor
FROM readings GROUP BY tableoid ORDER BY rows_per_sensor, chunk LIMIT 3;`,
    meaning: 'A small edge chunk can have low repetition because the data covers only part of its interval. Investigate coverage before rejecting the segment key; this measurement is not a storage ratio.',
  },
  '13': {
    title: 'Measure silence under an explicit liveness contract',
    brief: 'Support wants to compare sensor 7 with its neighbor during the outage. Treat a device as live for five minutes after each heartbeat. Use a four-day observation window ending at the dataset’s newest timestamp.',
    probe: `WITH clock AS (SELECT max(time) AS stop FROM readings)
SELECT sensor_id, count(*) AS heartbeats FROM readings CROSS JOIN clock
WHERE sensor_id IN (6,7) AND time >= stop - interval '4 days' AND time < stop
GROUP BY sensor_id ORDER BY sensor_id;`,
    task: 'Use heartbeat_agg and downtime. Return sensor_id and down_seconds for sensors 6 and 7 over [end − 4 days, end), sorted by sensor_id.',
    hint: 'heartbeat_agg takes the reading time, window start, window length and liveness interval. Extract epoch seconds from downtime(state).',
    solution: `WITH clock AS (SELECT max(time) - interval '4 days' AS start FROM readings),
states AS (
  SELECT sensor_id, heartbeat_agg(time, start, interval '4 days', interval '5 minutes') AS hb
  FROM readings CROSS JOIN clock WHERE sensor_id IN (6,7)
    AND time >= start AND time < start + interval '4 days' GROUP BY sensor_id
)
SELECT sensor_id, extract(epoch FROM downtime(hb)) AS down_seconds FROM states ORDER BY sensor_id;`,
    meaning: 'The last heartbeat before the gap buys five minutes of liveness. Downtime under this contract is not the raw distance between two consecutive timestamps.',
  },
  '14': {
    title: 'Find repeated work in a live lateral join',
    brief: 'A query fetches two recent readings per device. Inspect its actual execution tree rather than assuming a particular scan or join strategy.',
    plans: { dashboard: `SELECT s.sensor_id, r.time FROM sensors s CROSS JOIN LATERAL (
  SELECT time FROM readings WHERE sensor_id = s.sensor_id ORDER BY time DESC LIMIT 2
) AS r` },
    probe: `SELECT node_id, node, depth, rows_per_loop, loops
FROM plan_nodes ORDER BY node_id;`,
    task: 'Among non-root nodes that actually ran, return the node with the highest total row production as node_id, node, produced. Multiply rows_per_loop by loops; break ties by smallest node_id.',
    hint: 'Ignore loops = 0. Depth 0 is the root. Do not add a parent’s rows to its children’s.',
    solution: `SELECT node_id, node, rows_per_loop * loops AS produced
FROM plan_nodes WHERE depth > 0 AND loops > 0
ORDER BY produced DESC, node_id LIMIT 1;`,
    meaning: 'The busiest node by row production need not be the slowest. Actual rows can be rounded per loop; this ranks measured work rather than adding inclusive node times.',
  },
};

// Capture once per submission: grading must not compare two different plans
// or penalize a learner for the second execution warming the buffer cache.
export async function capturePlanNodes(client, plans) {
  const rows = [];
  for (const [probe, query] of Object.entries(plans)) {
    const result = await client.query(`EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ${query}`);
    const tree = result.rows[0]['QUERY PLAN'][0].Plan;
    flattenPlan(tree).forEach((n, i) => rows.push({
      probe, node_id: i + 1, node: n.label, depth: n.depth,
      loops: n.loops, rows_per_loop: n.rowsPerLoop, shared_hits: n.hit, shared_reads: n.read,
    }));
  }
  return JSON.stringify(rows);
}

export function withPlanNodes(sql) {
  return `WITH plan_nodes AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb) AS p(probe text, node_id int, node text, depth int,
      loops bigint, rows_per_loop numeric, shared_hits bigint, shared_reads bigint)
  ) SELECT * FROM (\n${sql.trim().replace(/;$/, '')}\n) AS result`;
}
