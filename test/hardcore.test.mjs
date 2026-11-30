import assert from 'node:assert/strict';
import test from 'node:test';
import { hardcoreByLesson, getHardcoreLesson } from '../src/hardcore.mjs';
import { loadAllLessons } from '../src/lessons.mjs';
import { validateHardcoreLesson } from '../src/hardcore-validation.mjs';

test('extended library SQL runs as displayed, including starters and reference answers', {
  skip: !process.env.GUIDED_LAB_URL && 'Set GUIDED_LAB_URL to a running seeded playground',
}, async (t) => {
  const submit = async (sql, label) => {
    const response = await fetch(new URL('/api/query', process.env.GUIDED_LAB_URL), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sql }),
    });
    const data = await response.json();
    assert.ok(response.ok, `${label}: ${data.error}`);
    return data;
  };
  const bitmap = await submit("SELECT extname FROM pg_extension WHERE extname = 'roaringbitmap'", 'Extension check');
  for (const [id, lesson] of Object.entries(hardcoreByLesson)) {
    const runItems = async (items) => {
      for (const item of items) {
        for (const field of ['sql', 'starterSql', 'solution']) {
          if (item[field]) await submit(item[field], `${id} / ${item.title} / ${field}`);
        }
      }
    };
    await runItems(lesson.deepDive.phases.flatMap((p) => p.activities));
    if (lesson.drillSetup && !bitmap.rows.length) {
      await t.test('optional bitmap drills', { skip: 'Run the module 10 bitmap setup SQL to include these two drills' }, () => {});
    } else {
      await runItems(lesson.drills);
    }
  }
});

test('every lesson has a complete Hardcore Mode supplement', async () => {
  const lessons = await loadAllLessons();

  assert.equal(Object.keys(hardcoreByLesson).length, lessons.length);
  for (const lesson of lessons) {
    const hardcore = getHardcoreLesson(lesson.id);
    assert.ok(hardcore, `missing Hardcore Mode content for lesson ${lesson.id}`);
    assert.match(hardcore.duration, /\d/);
    assert.ok(hardcore.mentalModel.length >= 120);
    assert.ok(hardcore.prerequisites.length >= 2);
    assert.ok(hardcore.pitfalls.length >= 2);
    assert.equal(hardcore.checkpoints.length, 3);
    assert.equal(hardcore.drills.length, 2);
    assert.ok(hardcore.deepDive, `missing deep curriculum for lesson ${lesson.id}`);
    assert.ok(hardcore.deepDive.estimatedMinutes >= 120);
    assert.ok(hardcore.deepDive.estimatedMinutes <= 240);
    assert.equal(
      hardcore.deepDive.phases.reduce((total, phase) => total + phase.minutes, 0),
      hardcore.deepDive.estimatedMinutes,
    );
    assert.ok(hardcore.deepDive.phases.length >= 8);
    assert.ok(hardcore.deepDive.outcomes.length >= 4);
    assert.ok(hardcore.deepDive.sources.length >= 3);
    assert.deepEqual(validateHardcoreLesson(hardcore), []);

    const sourceIds = new Set(hardcore.deepDive.sources.map((source) => source.id));
    const activities = hardcore.deepDive.phases.flatMap((phase) => phase.activities);
    assert.ok(activities.length >= 10);
    assert.equal(new Set(activities.map((activity) => activity.id)).size, activities.length);
    assert.ok(activities.some((activity) => activity.type === 'failure-lab'));
    assert.ok(activities.some((activity) => activity.type === 'scenario'));
    assert.ok(activities.some((activity) => activity.type === 'assessment'));

    for (const activity of activities) {
      assert.ok(['documented', 'measured', 'recommendation'].includes(activity.claim));
      assert.ok(activity.instructions.length >= 2);
      assert.ok(activity.evidence.length >= 1);
      for (const sourceId of activity.sourceIds ?? []) {
        assert.ok(sourceIds.has(sourceId), `${lesson.id} references unknown source ${sourceId}`);
      }
      if (!activity.sql && !activity.starterSql) {
        assert.ok(activity.checks.length >= 1, `${activity.id} needs authored concept checks`);
        for (const check of activity.checks) {
          assert.ok(check.id);
          assert.ok(check.options.length >= 3);
          assert.equal(new Set(check.options).size, check.options.length);
          assert.ok(Number.isInteger(check.answer));
          assert.ok(check.options[check.answer]);
          assert.ok(check.explanation);
          assert.equal(check.retryExplanations.length, check.options.length);
          const wrongFeedback = [];
          check.retryExplanations.forEach((feedback, optionIndex) => {
            if (optionIndex !== check.answer) {
              assert.ok(feedback.trim());
              assert.notEqual(feedback.trim(), check.explanation.trim());
              wrongFeedback.push(feedback.trim());
            }
          });
          assert.equal(
            new Set(wrongFeedback).size,
            wrongFeedback.length,
            `${activity.id} ${check.id} needs misconception-specific retry feedback`,
          );
        }
      }
    }

    for (const checkpoint of hardcore.checkpoints) {
      assert.equal(checkpoint.options.length, 3);
      assert.ok(Number.isInteger(checkpoint.answer));
      assert.ok(checkpoint.answer >= 0 && checkpoint.answer < checkpoint.options.length);
      assert.ok(checkpoint.options[checkpoint.answer]);
      assert.ok(checkpoint.explanation.length >= 20);
    }

    for (const drill of hardcore.drills) {
      for (const field of ['title', 'prompt', 'starterSql', 'hint', 'solution', 'success']) {
        assert.equal(typeof drill[field], 'string');
        assert.ok(drill[field].trim(), `${lesson.id} drill is missing ${field}`);
      }
    }
  }
});

test('non-SQL activities remain concept-specific and browser-answerable', () => {
  const forbidden = [
    'Which evidence would best show',
    'You have a concrete note, table, or answer',
    'Complete the requested work and show',
  ];
  for (const lessonId of Object.keys(hardcoreByLesson)) {
    const activities = getHardcoreLesson(lessonId).deepDive.phases
      .flatMap((phase) => phase.activities)
      .filter((activity) => !activity.sql && !activity.starterSql);
    for (const activity of activities) {
      const text = JSON.stringify(activity);
      for (const phrase of forbidden) {
        assert.ok(!text.includes(phrase), `${activity.id} contains generic text: ${phrase}`);
      }
      for (const step of activity.steps) {
        assert.doesNotMatch(
          step.action,
          /^(write|draw|sketch|prove)\b/i,
          `${activity.id} requires an unsupported response`,
        );
      }
    }
  }
});

test('unknown lessons do not receive unrelated Hardcore Mode content', () => {
  assert.equal(getHardcoreLesson('missing'), null);
});
