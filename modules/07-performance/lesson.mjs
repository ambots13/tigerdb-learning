const HOT_QUERY = `
SELECT sensor_id, avg(temperature) AS avg_temp
FROM readings
WHERE sensor_id = 5
  AND time >= now() - INTERVAL '3 days'
GROUP BY sensor_id`;

const timings = { before: null };

export default {
  guide: {
    needsReadings: true,
    question: 'Does asking for fewer rows mean reading fewer chunks?',
    context: 'LIMIT controls the size of the answer. A time predicate can also rule out chunks before their contents are read. Inspect the plan for fetching one sensor’s readings rather than guessing from elapsed time.',
    predict: 'Without a time range, can the planner eliminate last month simply because we ask for three rows?',
    sql: `EXPLAIN (COSTS OFF)
SELECT time, temperature FROM readings
WHERE sensor_id = 1
ORDER BY time DESC LIMIT 3;`,
    read: 'Look below Limit for chunk scans. A chunk listed in an estimated plan is a candidate, not proof it was read. Ordered scans may stop early. A time predicate says something stronger: older chunks cannot contain a match.',
    task: 'Replay the dashboard as it looked one day before the newest reading. Return the three latest readings for sensor 1 at or before that cutoff, as time and temperature, newest first.',
    hint: 'Remove EXPLAIN to return rows. Use max(time) from readings minus one day as the upper bound, not today’s clock.',
    solution: `SELECT time, temperature FROM readings
WHERE sensor_id = 1
  AND time <= (SELECT max(time) FROM readings) - INTERVAL '1 day'
ORDER BY time DESC LIMIT 3;`,
  },
  title: 'Performance optimization',
  duration: '10 min',
  summary: 'Index for your real access pattern, size chunks sensibly, and read plans with confidence.',
  objectives: [
    'Read an EXPLAIN plan on a hypertable',
    'Add an index that matches how you actually filter',
    'Choose a chunk interval and change it safely',
    'Use chunk skipping and approximate counts',
  ],
  steps: [
    {
      title: 'What indexes exist by default?',
      explain:
        'A standard one-dimensional hypertable normally receives a descending index on its partitioning ' +
        'column unless default index creation is disabled. Inspect the actual catalog instead of assuming.',
      sql: `SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'readings';`,
    },
    {
      title: 'A query the default index does not serve',
      explain:
        'Filtering by device is the most common real-world pattern, and the time index alone cannot satisfy ' +
        'it. Time partitioning narrows the search to a few chunks, then every row in those chunks is checked ' +
        'against sensor_id. Watch for "Filter" and the number of rows removed by it.',
      run: async ({ query, timeQuery, print, c, ms }) => {
        const timed = await timeQuery(`${HOT_QUERY};`);
        timings.before = timed.ms;
        const plan = await query(
          `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ${HOT_QUERY};`,
        );
        print('');
        for (const row of plan.rows.slice(0, 10)) print('  ' + c.gray(row['QUERY PLAN']));
        print(`\n  ${c.bold('Best of 3:')} ${ms(timed.ms)}`);
      },
    },
    {
      title: 'Add an index that matches the access pattern',
      explain:
        'The column order matters. sensor_id first narrows to one device, then time DESC gives the range ' +
        'scan inside it. The reverse order would leave the database scanning every device in the range.\n\n' +
        'On a hypertable, CREATE INDEX creates the index on every chunk, including future ones.',
      sql: `CREATE INDEX IF NOT EXISTS readings_sensor_time_idx
  ON readings (sensor_id, time DESC);`,
    },
    {
      title: 'Measure the difference',
      explain: 'The same query again, unchanged. Only the available index changed.',
      run: async ({ query, timeQuery, print, c, ms, table }) => {
        const timed = await timeQuery(`${HOT_QUERY};`);
        const plan = await query(
          `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ${HOT_QUERY};`,
        );
        print('');
        for (const row of plan.rows.slice(0, 8)) print('  ' + c.gray(row['QUERY PLAN']));
        print('');
        print(
          table(
            [
              { index: 'time only (default)', best_of_3: ms(timings.before ?? 0) },
              { index: '(sensor_id, time DESC)', best_of_3: ms(timed.ms) },
            ],
            ['index', 'best_of_3'],
          ),
        );
        if (timings.before) {
          const speedup = timings.before / timed.ms;
          if (speedup >= 1.1) {
            print(
              `\n  ${c.bold(c.green(`${speedup.toFixed(1)}x faster`))} ` +
                c.gray('- and the gap widens as the table grows.'),
            );
          } else {
            print(
              `\n  ${c.yellow('No speedup measured.')} ` +
                c.gray('The index already existed from an earlier run, so step 2 was already using it. ' +
                  'Run npm run seed and retry this module to see the real difference.'),
            );
          }
        }
      },
      takeaway:
        'Indexes are not free: they cost write throughput and disk. Add them for the filters you really run, ' +
        'and check pg_stat_user_indexes later to find ones nobody uses.',
    },
    {
      title: 'SkipScan: DISTINCT without reading everything',
      explain:
        'Finding the distinct values of a column normally means scanning every row and de-duplicating. ' +
        'SkipScan uses the index you just created to hop straight from one distinct value to the next, ' +
        'reading a handful of index entries instead of half a million rows.\n\n' +
        'It applies to SELECT DISTINCT and to "latest row per device" style queries.',
      run: async ({ withClient, print, table, c, ms }) => {
        const sql = 'SELECT DISTINCT sensor_id FROM readings';
        const measure = async (client, enabled) => {
          await client.query(`SET timescaledb.enable_skipscan = ${enabled ? 'on' : 'off'}`);
          const plan = await client.query(`EXPLAIN (COSTS OFF) ${sql}`);
          let best = Infinity;
          for (let i = 0; i < 3; i += 1) {
            const started = process.hrtime.bigint();
            await client.query(sql);
            best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
          }
          return { plan: plan.rows.map((r) => r['QUERY PLAN']), ms: best };
        };

        await withClient(async (client) => {
          const off = await measure(client, false);
          const on = await measure(client, true);
          await client.query('RESET timescaledb.enable_skipscan');

          print(`\n  ${c.bold('Without SkipScan:')}`);
          for (const line of off.plan.slice(0, 4)) print('  ' + c.gray(line));
          print(`\n  ${c.bold('With SkipScan:')}`);
          for (const line of on.plan.slice(0, 5)) print('  ' + c.gray(line));
          print('');
          print(
            table(
              [
                { skipscan: 'off', best_of_3: ms(off.ms) },
                { skipscan: 'on', best_of_3: ms(on.ms) },
              ],
              ['skipscan', 'best_of_3'],
            ),
          );
          if (on.ms > 0) {
            print(
              `\n  ${c.bold(c.green(`${(off.ms / on.ms).toFixed(1)}x faster`))} ` +
                c.gray('- and it needs no query changes, only the right index.'),
            );
          }
        });
      },
      takeaway:
        'SkipScan is cost-based. A suitable index is necessary, but statistics, distinct cardinality, NULLs, ' +
        'filters, ordering, and competing plans all affect whether the planner selects it.',
    },
    {
      title: 'Constraints and schema changes',
      explain:
        'Hypertables accept ordinary DDL. Adding a column propagates to every chunk, including columnar ' +
        'ones, and CHECK constraints behave normally.\n\n' +
        'The one hypertable-specific rule is the one module 02 demonstrated: a UNIQUE index must include ' +
        'the partitioning column, because uniqueness is enforced per chunk.',
      sql: [
        `ALTER TABLE readings ADD COLUMN IF NOT EXISTS firmware TEXT;`,
        `ALTER TABLE readings ADD CONSTRAINT humidity_range CHECK (humidity IS NULL OR humidity BETWEEN 0 AND 100);`,
        `SELECT column_name, data_type
FROM information_schema.columns
WHERE table_name = 'readings'
ORDER BY ordinal_position;`,
        `ALTER TABLE readings DROP CONSTRAINT humidity_range;`,
        `ALTER TABLE readings DROP COLUMN firmware;`,
      ],
      note:
        'Adding a CHECK constraint validates every existing chunk, so it fails if any row violates it - ' +
        'which is exactly what you want. ADD COLUMN with a non-constant DEFAULT rewrites every chunk, so on ' +
        'a large hypertable add the column first and backfill in batches instead.',
    },
    {
      title: 'Chunk interval: the one sizing decision',
      explain:
        'A documented starting criterion is that indexes for all chunks currently receiving writes fit in ' +
        'roughly 25% of available memory. Estimate index growth, then measure: overly wide chunks pressure ' +
        'the cache, while overly narrow chunks increase metadata and planning overhead.',
      diagram: {
        title: 'Chunk interval is a balance, not a maximum',
        description: 'Narrow chunks multiply planning metadata; wide chunks enlarge active indexes and reduce pruning precision.',
        source: `flowchart LR
  NARROW["Too narrow"] --> NM["Many chunks and more planning work"]
  BALANCED["Measured interval"] --> BM["Active indexes fit memory and pruning stays useful"]
  WIDE["Too wide"] --> WM["Large active indexes and coarse pruning"]
  MEASURE["Observe ingest, index growth, memory, and plans"] --> BALANCED
  classDef bad fill:#3d2020,stroke:#f85149,color:#e6edf3
  classDef good fill:#173b2a,stroke:#3fb950,color:#e6edf3
  class NARROW,WIDE,NM,WM bad
  class BALANCED,BM,MEASURE good`,
      },
      sql: `SELECT
  h.hypertable_name,
  d.column_name AS partition_column,
  d.time_interval AS chunk_interval,
  (SELECT count(*) FROM timescaledb_information.chunks c
    WHERE c.hypertable_name = h.hypertable_name) AS chunks
FROM timescaledb_information.hypertables h
JOIN timescaledb_information.dimensions d
  ON d.hypertable_name = h.hypertable_name
WHERE d.dimension_number = 1;`,
    },
    {
      title: 'Changing the interval',
      explain:
        'set_chunk_time_interval only affects chunks created from now on. Existing chunks keep their range, ' +
        'which is safe but means the change is gradual.',
      sql: [
        `SELECT set_chunk_time_interval('readings', INTERVAL '2 days');`,
        `SELECT set_chunk_time_interval('readings', INTERVAL '1 day');`,
      ],
      note: 'Changed and immediately changed back, so the rest of the lab keeps its 1 day chunks.',
    },
    {
      title: 'Chunk skipping on a non-time column',
      explain:
        'In TimescaleDB 2.29, chunk skipping is a tech-preview feature for supported integer-like and ' +
        'timestamp-like columns on columnstore chunks. It is useful when a non-partition column is strongly ' +
        'correlated with time. The seed has no suitable supported column: sensor_id repeats in every chunk, ' +
        'so tracking its range would not exclude useful history.',
      sql: `SELECT
  round(corr(sensor_id::double precision, extract(epoch FROM time))::numeric, 4)
    AS sensor_time_correlation,
  count(DISTINCT sensor_id) AS sensors
FROM readings;`,
      note:
        'Enable tracking before converting chunks: statistics are recorded during conversion, and already ' +
        'converted chunks need reconversion to acquire them. Do not force the feature onto an unsuitable column.',
    },
    {
      title: 'Counting rows without counting rows',
      explain:
        'count(*) reads every row. approximate_row_count uses planner statistics instead and answers ' +
        'instantly, which is what you want for a "roughly how much data is here?" panel.',
      run: async ({ timeQuery, print, table, c, ms }) => {
        const exact = await timeQuery(`SELECT count(*) AS n FROM readings;`, 1);
        const approx = await timeQuery(`SELECT approximate_row_count('readings') AS n;`, 1);
        print('');
        print(
          table(
            [
              { method: 'count(*)', rows: exact.rows[0].n, took: ms(exact.ms) },
              { method: 'approximate_row_count()', rows: approx.rows[0].n, took: ms(approx.ms) },
            ],
            ['method', 'rows', 'took'],
          ),
        );
        print(
          `\n  ${c.gray('The estimate is only as fresh as the last ANALYZE, and ignores rows in columnar chunks it has no stats for.')}`,
        );
      },
    },
    {
      title: 'A short checklist',
      explain:
        'In order of impact:\n' +
        '1. Filter on the partitioning column so chunks can be excluded.\n' +
        '2. Index the columns you filter by, with the selective column first.\n' +
        '3. Move repeated rollups into continuous aggregates.\n' +
        '4. Convert historical chunks to the columnstore.\n' +
        '5. Only then start tuning chunk intervals and planner settings.',
      sql: `SELECT
  relname AS index_name,
  idx_scan AS times_used
FROM pg_stat_user_indexes
WHERE relname LIKE 'readings%'
ORDER BY idx_scan DESC
LIMIT 5;`,
      takeaway:
        'pg_stat_user_indexes tells you which indexes earn their keep. An index with zero scans after a ' +
        'representative workload is pure overhead.',
    },
  ],
  challenge: {
    prompt:
      'Return the three largest chunks of readings by total size: columns chunk_name and total_bytes, ' +
      'largest first, breaking ties by chunk_name ascending.',
    hint: 'chunks_detailed_size() returns one row per chunk. Order by total_bytes DESC, then chunk_name.',
    solution: `SELECT chunk_name, total_bytes FROM chunks_detailed_size('readings') ORDER BY total_bytes DESC, chunk_name LIMIT 3;`,
  },
  next: 'Next: npm run lesson 08  (capstone)',
};
