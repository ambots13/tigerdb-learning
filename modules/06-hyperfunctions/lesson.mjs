export default {
  guide: {
    question: 'How much energy was used if the meter restarted?',
    context: 'A cumulative meter reports a running total, not consumption per sample. These successive readings are 10, 15, 2 and 6 kWh. A drop represents a reset to zero, not energy flowing backward.',
    predict: 'Subtract the first value from the last. Is that a plausible total consumption?',
    sql: `WITH meter(t, kwh) AS (VALUES
  (timestamptz '2025-01-01 00:00+00', 10.0),
  (timestamptz '2025-01-01 01:00+00', 15.0),
  (timestamptz '2025-01-01 02:00+00', 2.0),
  (timestamptz '2025-01-01 03:00+00', 6.0)
)
SELECT delta(counter_agg(t, kwh::float8)) AS used FROM meter;`,
    read: 'The answer is 11: five before the reset, two since zero, then four more. counter_agg summarizes an ordered counter and delta reads its increase. This interpretation would be wrong for temperature, where a fall is not a reset.',
    task: 'Keep the readings. Report both the number of resets as resets and the energy used as used.',
    hint: 'Use the num_resets accessor on the same counter_agg summary.',
    solution: `WITH meter(t, kwh) AS (VALUES
  (timestamptz '2025-01-01 00:00+00', 10.0),
  (timestamptz '2025-01-01 01:00+00', 15.0),
  (timestamptz '2025-01-01 02:00+00', 2.0),
  (timestamptz '2025-01-01 03:00+00', 6.0)
)
SELECT num_resets(counter_agg(t, kwh::float8)) AS resets,
       delta(counter_agg(t, kwh::float8)) AS used
FROM meter;`,
  },
  title: 'Hyperfunctions for analytics',
  duration: '11 min',
  summary: 'Fill gaps, measure counters and rates, and compute percentiles without dragging raw rows around.',
  objectives: [
    'Repair missing buckets with time_bucket_gapfill, locf and interpolate',
    'Measure a monotonic counter correctly with counter_agg',
    'Use time_weight for irregularly sampled data',
    'Compute percentiles and summary statistics with aggregate types',
  ],
  steps: [
    {
      title: 'The problem: your data has holes',
      explain:
        'Sensor 7 in this dataset went offline for six hours. A plain GROUP BY simply omits those buckets, ' +
        'which silently breaks charts, joins and any "value per interval" calculation - the gap looks like ' +
        'compressed time rather than missing data.',
      sql: `SELECT
  time_bucket('1 hour', time) AS bucket,
  count(*)                    AS samples
FROM readings
WHERE sensor_id = 7
  AND time >= now() - INTERVAL '3 days 2 hours'
  AND time <  now() - INTERVAL '2 days 14 hours'
GROUP BY bucket
ORDER BY bucket;`,
      maxRows: 14,
      takeaway:
        'Count the rows: a 12 hour window returns far fewer than 12 buckets. The missing hours are the outage.',
    },
    {
      title: 'time_bucket_gapfill: make the missing buckets appear',
      explain:
        'gapfill emits a row for every bucket in the requested range, whether or not data exists. The range ' +
        'comes from the WHERE clause, so it needs explicit start and end bounds on the time column.',
      analogy: {
        title: 'Put the missing pages back into a calendar',
        description: 'A calendar should show every day, even when nothing happened on Tuesday.',
        mapping: 'Calendar pages are time buckets. Existing notes are measured values. gapfill restores missing bucket rows, while the value stays blank or NULL until you choose how to fill it.',
        source: `flowchart LR
  BEFORE["Calendar has Monday, Wednesday, Thursday"] --> GAP["Add the missing dated page"]
  GAP --> AFTER["Monday, Tuesday blank, Wednesday, Thursday"]
  AFTER --> CHOICE["Leave Tuesday blank or estimate a value later"]
  classDef main fill:#332659,stroke:#d2a8ff,color:#ffffff
  classDef blank fill:#3d2020,stroke:#f85149,color:#ffffff
  class GAP main
  class CHOICE blank`,
      },
      diagram: {
        title: 'Gapfill creates the missing time buckets',
        description: 'The original query omits empty hours; gapfill restores the complete time axis and leaves missing values as NULL.',
        source: `flowchart LR
  BEFORE["Before: 09 value, 10 value, 13 value, 14 value"] --> GAP["time_bucket_gapfill"]
  GAP --> B9["09 value"]
  GAP --> B10["10 value"]
  GAP --> B11["11 NULL"]
  GAP --> B12["12 NULL"]
  GAP --> B13["13 value"]
  GAP --> B14["14 value"]
  B9 --> AFTER["After: every requested hour exists"]
  B10 --> AFTER
  B11 --> AFTER
  B12 --> AFTER
  B13 --> AFTER
  B14 --> AFTER
  classDef missing fill:#3d2020,stroke:#f85149,color:#e6edf3
  classDef complete fill:#173b2a,stroke:#3fb950,color:#e6edf3
  class B11,B12 missing
  class AFTER complete`,
      },
      sql: `SELECT
  time_bucket_gapfill('1 hour', time) AS bucket,
  count(*)                            AS samples,
  round(avg(temperature)::numeric, 2) AS avg_temp
FROM readings
WHERE sensor_id = 7
  AND time >= now() - INTERVAL '3 days 2 hours'
  AND time <  now() - INTERVAL '2 days 14 hours'
GROUP BY bucket
ORDER BY bucket;`,
      maxRows: 14,
      takeaway:
        'Now every hour is present and the outage is explicit: avg_temp is NULL exactly where data is missing.',
    },
    {
      title: 'locf() and interpolate(): decide what a gap means',
      explain:
        'A NULL is honest but rarely what a dashboard wants. locf ("last observation carried forward") holds ' +
        'the previous value, which suits state-like readings. interpolate draws a straight line between the ' +
        'values on either side, which suits continuous physical measurements.',
      sql: `SELECT
  time_bucket_gapfill('1 hour', time)              AS bucket,
  round(avg(temperature)::numeric, 2)              AS raw,
  locf(round(avg(temperature)::numeric, 2))        AS locf,
  interpolate(round(avg(temperature)::numeric, 2)) AS interpolated
FROM readings
WHERE sensor_id = 7
  AND time >= now() - INTERVAL '3 days 2 hours'
  AND time <  now() - INTERVAL '2 days 14 hours'
GROUP BY bucket
ORDER BY bucket;`,
      maxRows: 14,
      note:
        'locf and interpolate must be the outermost call in their column, so any rounding goes inside them. ' +
        'Choose deliberately: locf on a temperature graph invents a flat line, and interpolate on a device ' +
        'status invents states that never existed.',
    },
    {
      title: 'counter_agg: the right way to read a counter',
      explain:
        'energy_kwh only ever increases - it is a meter reading, not a measurement. max() - min() is wrong ' +
        'the moment the device restarts and the counter resets to zero. counter_agg understands resets, and ' +
        'delta() and rate() read the answer out of it.',
      sql: `SELECT
  sensor_id,
  round(delta(counter_agg(time, energy_kwh))::numeric, 2)       AS kwh_consumed,
  round((rate(counter_agg(time, energy_kwh)) * 3600)::numeric, 3) AS kwh_per_hour,
  num_resets(counter_agg(time, energy_kwh))                      AS resets
FROM readings
WHERE time >= now() - INTERVAL '24 hours'
GROUP BY sensor_id
ORDER BY sensor_id
LIMIT 6;`,
      takeaway:
        'rate() is per second, so multiply by 3600 for an hourly figure. This is the same family of functions ' +
        'as Prometheus rate/increase, but computed in the database.',
    },
    {
      title: 'time_weight: when samples are not evenly spaced',
      explain:
        'A plain avg() treats every row equally. If a sensor reports every minute while idle and every second ' +
        'while busy, the busy period dominates the average purely because it produced more rows. A ' +
        'time-weighted average weights each value by how long it was in effect.',
      sql: `SELECT
  sensor_id,
  round(avg(temperature)::numeric, 3)                                AS plain_avg,
  round(average(time_weight('Linear', time, temperature))::numeric, 3) AS time_weighted_avg
FROM readings
WHERE time >= now() - INTERVAL '24 hours'
GROUP BY sensor_id
ORDER BY sensor_id
LIMIT 6;`,
      note:
        "'Linear' assumes the value moved smoothly between samples; 'LOCF' assumes it held its last value " +
        'until the next reading. Use LOCF for step-like signals such as a thermostat setpoint.',
    },
    {
      title: 'Percentiles without sorting everything',
      explain:
        'An exact percentile has to sort the whole input. approx_percentile builds a small sketch instead, ' +
        'which is dramatically cheaper on large inputs and accurate enough for latency and SLA reporting.',
      sql: `SELECT
  round(approx_percentile(0.50, percentile_agg(temperature))::numeric, 2) AS p50,
  round(approx_percentile(0.95, percentile_agg(temperature))::numeric, 2) AS p95,
  round(approx_percentile(0.99, percentile_agg(temperature))::numeric, 2) AS p99
FROM readings
WHERE time >= now() - INTERVAL '7 days';`,
      takeaway:
        'percentile_agg builds the sketch and approx_percentile reads it. Because the sketch is a value, you ' +
        'can store it in a continuous aggregate and query percentiles later without the raw rows.',
    },
    {
      title: 'stats_agg: one pass, several statistics',
      explain:
        'stats_agg computes a summary in a single pass, then accessors pull individual numbers out of it. ' +
        'PostgreSQL can compute several ordinary aggregates in one scan too; the advantage here is a reusable ' +
        'intermediate state that supports many accessors and can be stored and rolled up.',
      sql: `SELECT
  s.site,
  round(average(stats_agg(r.temperature))::numeric, 2) AS mean,
  round(stddev(stats_agg(r.temperature))::numeric, 3)  AS stddev,
  round(num_vals(stats_agg(r.temperature))::numeric, 0) AS samples
FROM readings AS r
JOIN sensors  AS s USING (sensor_id)
WHERE r.time >= now() - INTERVAL '24 hours'
GROUP BY s.site
ORDER BY s.site;`,
    },
    {
      title: 'Why these compose so well with continuous aggregates',
      explain:
        'Aggregate types such as percentile_agg, stats_agg, counter_agg and time_weight are values you can ' +
        'store. Materialise the aggregate once per hour, then combine compatible states with their rollup() ' +
        'aggregate before applying an accessor. Storing states alone does not make scalar results additive.',
      sql: `SELECT
  time_bucket('6 hours', time) AS bucket,
  round(approx_percentile(0.95, percentile_agg(temperature))::numeric, 2) AS p95_temp
FROM readings
WHERE time >= now() - INTERVAL '2 days'
GROUP BY bucket
ORDER BY bucket;`,
    },
  ],
  challenge: {
    prompt:
      'Return the 95th percentile of humidity over the last 24 hours, in a column named p95, using approx_percentile.',
    hint: 'approx_percentile(0.95, percentile_agg(humidity))',
    solution: `SELECT approx_percentile(0.95, percentile_agg(humidity)) AS p95 FROM readings WHERE time >= now() - INTERVAL '24 hours';`,
  },
  next: 'Next: npm run lesson 07  (performance tuning)',
};
