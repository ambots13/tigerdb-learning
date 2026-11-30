import assert from 'node:assert/strict';
import test from 'node:test';
import { cases } from '../src/hardcore-cases.mjs';
import { listModuleDirs } from '../src/lessons.mjs';
import { fieldwork } from '../src/hardcore-fieldwork.mjs';

test('every module offers a diagnosis and a repair with distinct inputs', () => {
  for (const dir of listModuleDirs()) {
    const lab = cases[dir.slice(0, 2)];
    assert.ok(lab, dir);
    assert.ok(lab.choices[lab.answer] && lab.retry && lab.why);
    assert.equal(new Set(lab.samples).size, 2);
  }
});

test('live field tests accept evidence, distinguish exploration from grading, and reject starter reports', {
  skip: !process.env.GUIDED_LAB_URL && 'Set GUIDED_LAB_URL to a running seeded playground',
}, async () => {
  async function submit(fieldId, sql, previewField = false) {
    const response = await fetch(new URL('/api/query', process.env.GUIDED_LAB_URL), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fieldId, sql, previewField }),
    });
    const data = await response.json();
    assert.ok(response.ok, `${fieldId}: ${data.error}`);
    return data;
  }
  for (const dir of listModuleDirs()) {
    const id = dir.slice(0, 2);
    const { probe, solution } = fieldwork[id];
    assert.equal((await submit(id, probe, true)).verdict, undefined);
    assert.equal((await submit(id, probe)).verdict.ok, false, `${id}: evidence alone is not the deliverable`);
    const result = await submit(id, solution);
    assert.ok(result.verdict.ok && result.rows.length, id);
    if (id === '07') assert.deepEqual(result.rows.map((r) => r.probe), ['history', 'hour']);
    if (id === '13') {
      assert.deepEqual(result.rows.map((r) => r.sensor_id), [6, 7]);
      assert.ok(Number(result.rows[1].down_seconds) > Number(result.rows[0].down_seconds));
    }
    if (id === '14') assert.ok(Number(result.rows[0].produced) > 0);
  }
  const wrong = await submit('00', `SELECT 'bogus' AS relation, 1 AS chunks`);
  assert.equal(wrong.verdict.comparison.yours, null);
  assert.equal(wrong.verdict.comparison.reference.relation, 'sensors');
  await assert.rejects(submit('00', 'DELETE FROM sensors WHERE false', true), /read-only/);
});

const url = process.env.GUIDED_LAB_URL;
test('incident grader reproduces each fault and verifies repairs on changed data', {
  skip: !url && 'Set GUIDED_LAB_URL to a running playground',
}, async () => {
  async function submit(caseId, sql, checkRepair = true) {
    const response = await fetch(new URL('/api/query', url), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId, sql, checkRepair }),
    });
    const data = await response.json();
    assert.ok(response.ok, `${caseId}: ${data.error}`);
    return data;
  }
  for (const [id, lab] of Object.entries(cases)) {
    const initial = await submit(id, lab.broken, false);
    assert.ok(initial.rows.length && !initial.verdict, id);
    assert.equal((await submit(id, lab.broken)).verdict.ok, false, id);
    assert.equal((await submit(id, lab.solution)).verdict.ok, true, id);
  }
  const falseFlags = await submit('00', `SELECT table_schema, relation,
    CASE WHEN table_schema = registered_schema THEN 1 ELSE 0 END AS is_hypertable
    FROM case_input ORDER BY table_schema, relation`);
  assert.equal(falseFlags.verdict.ok, false);
  const memorized = await submit('13', 'SELECT 7 AS live_minutes;');
  assert.match(memorized.verdict.reason, /Changed sample: .*"live_minutes" returned 7; expected "6"/);
  const alternative = await submit('13', `SELECT count(DISTINCT m) AS live_minutes
FROM case_input, LATERAL generate_series(minute, least(9, minute + 4)) AS g(m)`);
  assert.deepEqual(alternative.rows, [{ live_minutes: '7' }]);
  assert.equal(alternative.verdict.ok, true);
});
