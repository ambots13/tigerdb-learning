import assert from 'node:assert/strict';
import test from 'node:test';
import { compareRows } from '../src/runner.mjs';

test('bitmap feedback distinguishes membership from a numeric lookalike', () => {
  const expected = [{ both_hours: '0100', returning: '1' }];
  assert.equal(compareRows([{ both_hours: '100', returning: 1 }], expected).ok, false);
  assert.equal(compareRows([{ both_hours: '0100', returning: 1 }], expected).ok, true);
});

const url = process.env.GUIDED_LAB_URL;
test('every guided example runs and its exercise distinguishes correct and incorrect results', {
  skip: !url && 'Set GUIDED_LAB_URL to a running seeded playground',
}, async () => {
  const query = async (sql, guideId) => {
    const response = await fetch(new URL('/api/query', url), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql, guideId }),
    });
    const data = await response.json();
    assert.ok(response.ok, data.error);
    return data;
  };
  const lessons = await fetch(new URL('/api/lessons', url)).then((r) => r.json());
  assert.ok(lessons.length);
  for (const { id, guide } of lessons) {
    const example = await query(guide.sql);
    assert.ok(example.rows.length, `No example evidence for ${id}`);
    const answer = await query(guide.solution, id);
    assert.ok(answer.verdict.ok && answer.rows.length, `No passing answer for ${id}`);
    const empty = await query(`SELECT * FROM (${guide.solution.trim().replace(/;$/, '')}) AS answer WHERE false`, id);
    assert.equal(empty.verdict.ok, false, `Empty answer accepted for ${id}`);
  }
  const buckets = lessons.find((lesson) => lesson.id === '02').guide;
  const { rows } = await query(buckets.sql);
  assert.deepEqual(rows.map(({ bucket, mean }) => [bucket, Number(mean)]), [
    ['2025-01-01T10:00:00.000Z', 20], ['2025-01-01T10:05:00.000Z', 26],
  ]);
});
