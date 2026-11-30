# TigerData Learning Lab

Learn time-series SQL on a local PostgreSQL database with TimescaleDB and Toolkit. Start with one question at a time; use the longer workshops when you want to build and measure the full system.

## Requirements

Docker, and Node.js 20+. That is all — there is no `psql` or PostgreSQL install needed on your machine.

## Start here

```bash
npm install
npm run db:up     # starts TimescaleDB in Docker on port 5433
npm run seed      # generates ~518k rows of IoT sensor data (~10s)
npm run play      # open http://localhost:4000
```

On a first visit, leave both menus as they are: **Lesson topic** starts at **00 · Setup & orientation**, and **How to practice this topic** starts at **Guided lab**. Choose **Run example**; there is nothing to type yet. Look at the returned rows, then choose **Read what this result means**. When ready, choose **Try it yourself**, edit the SQL, and choose **Check answer**. The check compares your result, not your wording, with a reference query.

Prefer a terminal? `npm run study 00` teaches the same lab. For an offline reading copy, use the [module index](docs/modules.md).

Use **Next lesson** or **Previous lesson** below the lesson to move between topics without changing practice mode. In a workshop, **Next step** stays in the same lesson. Moving ahead does not mark skipped work complete.

## The modules

**Core track (00–08).** Start with 00–02: inspect your database, locate readings in chunks, then group samples for a chart. The tables below describe the **full workshops**, not prerequisites for the short labs.

| # | Module | Time | What you learn |
| --- | --- | --- | --- |
| 00 | Setup & orientation | 4 min | Verify the extensions; confirm it really is just PostgreSQL |
| 01 | Hypertables & chunks | 8 min | Create a hypertable, watch chunks appear, read chunk exclusion in EXPLAIN |
| 02 | Write & query | 9 min | Bulk loading, update/upsert/delete, `time_bucket()`, `first()`/`last()`, joins |
| 03 | Continuous aggregates | 10 min | Incremental rollups, refresh policies, real-time aggregation, hierarchies |
| 04 | Hypercore columnstore | 10 min | `segmentby`/`orderby`, chunk conversion, measured size and speed gains |
| 05 | Jobs, policies & retention | 9 min | The job scheduler, all four built-in policies, `drop_chunks`, custom background jobs |
| 06 | Hyperfunctions | 11 min | Gapfilling, `counter_agg`, `time_weight`, approximate percentiles |
| 07 | Performance optimization | 10 min | Indexing, SkipScan, constraints, chunk sizing, chunk skipping |
| 08 | Capstone | 12 min | One complete pipeline: ingest → rollup → compress → retain → dashboard |

**Advanced track (09–14)** — standalone deep dives, take them in any order.

| # | Module | Time | What you learn |
| --- | --- | --- | --- |
| 09 | The index toolbox | 12 min | Partial, expression, covering, BRIN, GIN, hash, and columnstore sparse indexes |
| 10 | Roaring bitmaps | 12 min | Exact distinct, retention and churn from compressed id sets |
| 11 | Continuous aggregates in production | 11 min | The backfill trap, refresh watermarks, policy offsets |
| 12 | Schema design & cardinality | 11 min | Choosing `segmentby`, narrow vs wide, where metadata belongs |
| 13 | The analytics toolkit | 11 min | `lttb` downsampling, `state_agg`, `heartbeat_agg`, OHLC, `integral` |
| 14 | Reading query plans | 13 min | `EXPLAIN` end to end: estimates vs reality, scan and join nodes, `BUFFERS` |

Full text for each module also lives in `modules/<name>/README.md` — see [docs/modules.md](docs/modules.md).

## When you want more depth

- **Full workshop:** follow the steps in order to build objects, schedule jobs and inspect plans. Loading SQL does not execute it. Use `npm run lesson 04` (substitute your module number) for the complete sequence including scripted before/after measurements.
- **Hardcore practice:** each module moves from a small reproducible fault to a live investigation. **Diagnose** the suspect report; **Repair** it against two sets of inputs; then take the **Field test** on your seeded database. Experienced learners can go straight to the field test. **Inspect live evidence** runs a starting query without replacing your draft. **Run only** explores; **Check field test** grades a deliverable and explains what the result does and does not prove. All three stages are read-only.
- Field tests use the dataset's newest observation as their clock, not today's date. Modules 07 and 14 capture real execution plans. Answers are compared with the same plan capture, not with timing or node names from the author's machine. The browser remembers the module, stage, passing SQL and a small sample of passing evidence.
- For a first Hardcore case, try **02**: a device's “latest temperature” is really its highest temperature. Can your fix still pick the right reading when timestamps tie? The **Extended practice library** keeps the original measured investigations, retrieval checks, references and saved progress separate from the case.
- **SQL term guide:** hover or focus highlighted SQL for definitions. **Query plan** executes the editor query with `EXPLAIN (ANALYZE, BUFFERS)`; use it on a query you intend to run.

The default Docker image is pinned to PostgreSQL 17.11 and TimescaleDB 2.29.2 so version-sensitive
course behavior stays reproducible. Set `TIGERLAB_IMAGE` if you intentionally want to test another
release, and verify extension versions in module 00 before interpreting results.

### Optional local AI tutor

The tutor works with [Ollama](https://ollama.com/), which runs an open-weight model on your
computer and sends neither lesson content nor questions to a third party. Install Ollama, then run:

```bash
ollama pull qwen2.5:3b
npm run play
```

The local [`.env`](.env) is preconfigured for that model and endpoint. The first download is
roughly 2 GB; response speed depends on your hardware. Keep Ollama running while using the tutor.

### Hosted AI tutor

Alternatively, add `OPENAI_API_KEY` to [`.env.example`](.env.example) copied as `.env`, then
restart `npm run play`. The browser never receives your key. `OPENAI_MODEL` defaults to
`gpt-4o-mini`; set `OPENAI_BASE_URL` if you use another OpenAI-compatible provider.

If port 4000 is taken, use `PORT=4001 npm run play`.

## The sample dataset

`npm run seed` builds an IoT sensor fleet used by every module, so you learn one schema instead of nine:

- **`sensors`** — an ordinary PostgreSQL table: 12 devices across 4 sites.
- **`readings`** — a hypertable: 30 days of 1-minute samples (~518k rows, 1-day chunks).

Three quirks are deliberate, because later modules need them:

- sensor 7 is offline for 6 hours → gapfilling in module 06
- ~2% of humidity values are NULL → gapfilling in module 06
- `energy_kwh` is a monotonic counter → `counter_agg` in module 06

The seed also removes the columnstore policy that `WITH (tsdb.hypertable)` creates by default, so that
module 04 can show a genuine before/after.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run db:up` | Start TimescaleDB in Docker |
| `npm run db:down` | Stop it, keeping data |
| `npm run db:reset` | Destroy the container and start clean |
| `npm run db:psql` | Open `psql` inside the container |
| `npm run seed` | Rebuild the sample dataset |
| `npm run lessons` | List modules |
| `npm run study <id>` | Short guided lab and checked SQL exercise |
| `npm run lesson <id>` | Run a module (`-- --auto` for no pauses, `-- --from N` to resume) |
| `npm run play` | Browser playground |
| `npm run audit:references` | Check every Hardcore source URL and exact locator |
| `npm run hardcore:inventory` | Emit a reproducible manifest of Hardcore SQL blocks (`--run` executes them) |
| `npm run verify` | Run every step of every module and check it works (`-- --fresh` re-seeds first) |
| `npm run docs` | Regenerate module READMEs from the lesson files |

With the seeded playground running, `GUIDED_LAB_URL=http://localhost:4000 npm test` also exercises every guided lab and Hardcore incident, including failing repairs.

## Connecting your own tools

The database is a normal PostgreSQL server:

```
postgres://postgres:tigerlab@localhost:5433/tigerlab
```

To run the lessons against a Tiger Cloud service instead, copy `.env.example` to `.env` and point the
`PG*` variables at it.

## How this repo is put together

```
modules/<nn>-<slug>/lesson.mjs   the single source of truth: prose + SQL + challenge
modules/<nn>-<slug>/README.md    generated from lesson.mjs by `npm run docs`
src/runner.mjs                   lesson engine (stepping, timing, grading)
src/seed.mjs                     deterministic dataset generator
src/verify.mjs                   runs every module as an acceptance test
src/web/                         browser playground (express + vanilla JS)
scripts/db.sh                    Docker harness: up | down | reset | psql | logs
```

A module's prose, SQL and expected results live in one file, and the markdown is generated from it.
That is deliberate: the documentation cannot drift away from the code that actually executes.

## Reference

- [Coverage map](docs/coverage.md) — every Build docs page mapped to a module, including what is
  deliberately out of scope and why
- [SQL cheatsheet](docs/cheatsheet.md) — every function used in the lab, on one page
- [Troubleshooting](docs/troubleshooting.md) — gotchas found while building this, with fixes
