export default {
  guide: {
    needsReadings: true,
    question: 'Where did yesterday’s readings go?',
    context: 'The app writes to one table, readings. TimescaleDB stores its rows in smaller tables called chunks. A timestamp belongs to the chunk whose start it reaches but whose end it has not reached.',
    predict: 'Two chunks meet at midnight. Which one owns a reading stamped exactly at midnight?',
    sql: `SELECT chunk_name, range_start, range_end
FROM timescaledb_information.chunks
WHERE hypertable_name = 'readings'
ORDER BY range_start DESC
LIMIT 3;`,
    read: 'Compare the end of the second row to the start of the first. On the seeded fleet they touch. At that boundary the newer chunk owns the reading. A query restricted to the older interval can skip the newer chunk.',
    task: 'Find the oldest chunk of readings. Return just chunk_name and range_start, one row.',
    hint: 'Start with the same catalog rows. Which direction puts the earliest start first?',
    solution: `SELECT chunk_name, range_start
FROM timescaledb_information.chunks
WHERE hypertable_name = 'readings'
ORDER BY range_start
LIMIT 1;`,
  },
  title: 'Hypertables & chunks',
  duration: '8 min',
  summary: 'Create a hypertable, watch chunks appear, and see the planner skip the ones it does not need.',
  objectives: [
    'Create a hypertable with the WITH (tsdb.hypertable) syntax',
    'Understand what a chunk is and when one is created',
    'Inspect chunks through timescaledb_information.chunks',
    'Read an EXPLAIN plan showing chunk exclusion',
  ],
  steps: [
    {
      title: 'Create a hypertable',
      explain:
        'A hypertable looks and behaves like an ordinary table: you INSERT, SELECT, UPDATE and DELETE with ' +
        'standard SQL. Underneath, rows are automatically partitioned by time into chunks. The only new thing ' +
        'here is the WITH (tsdb.hypertable) clause. The first timestamp column becomes the partitioning ' +
        'column unless you name one explicitly.',
      analogy: {
        title: 'One toy box label, several drawers',
        description: 'You say “put away my toy,” and the cabinet chooses the drawer marked for that week.',
        mapping: 'The cabinet label is the hypertable. Each dated drawer is a chunk. The toy’s date tells TimescaleDB which chunk receives the row.',
        source: `flowchart LR
  KID["You hand over a toy dated Week 3"] --> CABINET["Toy cabinet called conditions"]
  CABINET --> D1["Week 1 drawer"]
  CABINET --> D2["Week 2 drawer"]
  CABINET --> D3["Week 3 drawer"]
  D3 --> FOUND["Toy goes into the matching drawer"]
  classDef main fill:#332659,stroke:#d2a8ff,color:#ffffff
  classDef chosen fill:#173b2a,stroke:#3fb950,color:#ffffff
  class CABINET main
  class D3,FOUND chosen`,
      },
      diagram: {
        title: 'One logical hypertable, many physical time chunks',
        description: 'Applications use one table while TimescaleDB routes each row to the chunk covering its timestamp.',
        source: `flowchart TD
  APP["Your app inserts into one table"] --> TABLE["conditions hypertable"]
  TABLE -->|timestamp falls in days 1 to 7| C1["Chunk 1"]
  TABLE -->|timestamp falls in days 8 to 14| C2["Chunk 2"]
  TABLE -->|timestamp falls in days 15 to 21| C3["Chunk 3"]
  QUERY["App queries conditions for days 15 to 21"] --> PRUNE["TimescaleDB checks the requested time range"]
  PRUNE --> C3
  C3 --> RESULT["Chunks 1 and 2 do not need to be read"]
  classDef logical fill:#1c2f45,stroke:#58a6ff,color:#e6edf3
  classDef physical fill:#173b2a,stroke:#3fb950,color:#e6edf3
  class TABLE,QUERY,PRUNE logical
  class C1,C2,C3 physical`,
      },
      sql: `DROP TABLE IF EXISTS conditions;

CREATE TABLE conditions (
  time        TIMESTAMPTZ      NOT NULL,
  location    TEXT             NOT NULL,
  device      TEXT             NOT NULL,
  temperature DOUBLE PRECISION,
  humidity    DOUBLE PRECISION
) WITH (
  tsdb.hypertable,
  tsdb.partition_column = 'time',
  tsdb.chunk_interval = '7 days'
);`,
      takeaway:
        'chunk_interval is the width of one chunk. A documented starting criterion is to keep indexes for ' +
        'all chunks currently receiving writes within roughly 25% of available memory, then measure the workload.',
    },
    {
      title: 'Insert rows and let chunks appear',
      explain:
        'You never create a chunk yourself. Insert a row whose timestamp falls outside every existing chunk ' +
        'and the database creates the chunk for you. These four rows are spread across four different weeks, ' +
        'so they land in four different chunks.',
      sql: `INSERT INTO conditions (time, location, device, temperature, humidity)
VALUES
  (now() - INTERVAL '21 days', 'office', 'sensor-1', 21.5, 44.0),
  (now() - INTERVAL '14 days', 'office', 'sensor-1', 22.1, 45.2),
  (now() - INTERVAL '7 days',  'office', 'sensor-1', 22.3, 44.8),
  (now(),                      'office', 'sensor-1', 22.2, 45.1)
RETURNING time, device, temperature;`,
    },
    {
      title: 'See the chunks that were created',
      explain:
        'Each chunk owns a half-open time range [range_start, range_end). A chunk is a real PostgreSQL ' +
        'table underneath, which is why it has its own schema and name.',
      sql: `SELECT
  chunk_name,
  range_start,
  range_end,
  is_compressed
FROM timescaledb_information.chunks
WHERE hypertable_name = 'conditions'
ORDER BY range_start;`,
      takeaway:
        'Four inserts, four weeks apart, produced four chunks. Insert another row into an existing week and ' +
        'no new chunk appears - it simply joins the matching one.',
    },
    {
      title: 'The same idea at realistic scale',
      explain:
        'The readings hypertable from the seed holds a month of sensor data with a 1 day chunk interval. ' +
        'Note that each chunk is queried, indexed and compressed independently - that is what keeps operations ' +
        'on huge tables cheap.',
      sql: `SELECT
  count(*)                                  AS chunks,
  pg_size_pretty(hypertable_size('readings')) AS total_size,
  min(range_start)                          AS oldest,
  max(range_end)                            AS newest
FROM timescaledb_information.chunks
WHERE hypertable_name = 'readings';`,
    },
    {
      title: 'Chunk-level detail',
      explain:
        'chunks_detailed_size breaks a hypertable down chunk by chunk. This is how you spot a chunk interval ' +
        'that is too wide (huge chunks) or too narrow (thousands of tiny chunks).',
      sql: `SELECT
  chunk_name,
  pg_size_pretty(table_bytes) AS table_size,
  pg_size_pretty(index_bytes) AS index_size,
  pg_size_pretty(total_bytes) AS total
FROM chunks_detailed_size('readings')
ORDER BY chunk_name
LIMIT 5;`,
      note: 'Index bytes are often a large share of an uncompressed chunk. Module 04 shrinks both.',
    },
    {
      title: 'Chunk exclusion: the payoff',
      explain:
        'This is the reason time partitioning matters. The query below asks for two hours of data out of a ' +
        "month. Count the scan nodes in your plan: only chunks whose ranges overlap the predicate should be " +
        "opened. The exact count depends on whether the two-hour window crosses a chunk boundary.",
      sql: `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF)
SELECT avg(temperature)
FROM readings
WHERE time >= now() - INTERVAL '2 hours';`,
      takeaway:
        'A time filter turns a whole-table scan into a scan of one or two chunks. Always filter on the ' +
        'partitioning column when you can - it is the single biggest performance lever you have.',
    },
    {
      title: 'What a query without a time filter costs',
      explain:
        'Remove the time predicate and every chunk has to be scanned. The plan below is truncated, but note ' +
        'that it lists a separate scan node for every single chunk in the table.',
      sql: `EXPLAIN (COSTS OFF, SUMMARY OFF)
SELECT avg(temperature) FROM readings;`,
      maxRows: 12,
      note: 'Both queries are valid SQL. The difference is purely how much data the planner can rule out.',
    },
    {
      title: 'Clean up',
      sql: `DROP TABLE IF EXISTS conditions;`,
    },
  ],
  challenge: {
    prompt:
      'Return how many chunks of readings hold data older than 20 days, in a column named old_chunks.',
    hint: 'Each row in timescaledb_information.chunks has range_end; compare it to now() - INTERVAL.',
    solution: `SELECT count(*) AS old_chunks FROM timescaledb_information.chunks WHERE hypertable_name = 'readings' AND range_end < now() - INTERVAL '20 days';`,
  },
  next: 'Next: npm run lesson 02  (writing and querying time-series data)',
};
