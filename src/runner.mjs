// The lesson engine: walks a lesson's steps, runs SQL, shows results, and
// grades the closing challenge.
import readline from 'node:readline';
import { query, timeQuery, withClient } from './db.mjs';
import { explainAnalyze, renderPlan, worstEstimate, misestimation } from './explain.mjs';
import { c, heading, wrap, sqlBlock, table, bytes, ms, rule, callout } from './render.mjs';

function createPrompt(auto) {
  if (auto) {
    return { ask: async () => '', close() {} };
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const pending = [];
  const waiting = [];
  let closed = false;

  // Lines are queued as they arrive rather than read via rl.question(), because
  // piped input is consumed in one burst and readline then closes, which would
  // otherwise discard every answer after the first.
  rl.on('line', (line) => {
    if (waiting.length) waiting.shift()(line);
    else pending.push(line);
  });
  rl.on('close', () => {
    closed = true;
    while (waiting.length) waiting.shift()('');
  });
  rl.on('SIGINT', () => {
    rl.close();
    process.exit(0);
  });

  return {
    ask: (question) => {
      process.stdout.write(question);
      if (pending.length) {
        const line = pending.shift();
        process.stdout.write(`${line}\n`);
        return Promise.resolve(line);
      }
      // At EOF, behave as if the user pressed Enter instead of throwing.
      if (closed) {
        process.stdout.write('\n');
        return Promise.resolve('');
      }
      return new Promise((resolve) => waiting.push(resolve));
    },
    close: () => {
      if (!closed) rl.close();
    },
  };
}

const print = (text = '') => console.log(text);

/** Helpers handed to a step's custom run() function. */
function makeContext() {
  return {
    query,
    timeQuery,
    withClient,
    explainAnalyze,
    renderPlan,
    worstEstimate,
    misestimation,
    print,
    table,
    c,
    bytes,
    ms,
    wrap,
    heading,
    sqlBlock,
  };
}

function normalize(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

/** Numeric comparison with a small relative tolerance, string comparison otherwise. */
function sameValue(a, b) {
  if (a === null || b === null) return a === b;
  if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
  // Bit strings are membership vectors: dropping a leading zero changes the set.
  if ([a, b].some((value) => typeof value === 'string' && /^0\d/.test(value))) return a === b;
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && a !== '' && b !== '') {
    const scale = Math.max(Math.abs(na), Math.abs(nb), 1);
    return Math.abs(na - nb) / scale < 1e-6;
  }
  return String(a) === String(b);
}

/**
 * Compare an answer against the reference result. Grading on the actual values
 * matters: checking only the shape of the result would accept an answer like
 * `SELECT 1 AS old_chunks`.
 */
export function compareRows(actual, expected) {
  if (actual.length !== expected.length) {
    return { ok: false, rowIndex: Math.min(expected.length, actual.length), reason: `expected ${expected.length} row(s), got ${actual.length}` };
  }
  if (!expected.length) return { ok: true };

  const wanted = Object.keys(expected[0]);
  for (const column of wanted) {
    if (!(column in actual[0])) {
      return { ok: false, reason: `missing the column "${column}"` };
    }
  }

  for (let i = 0; i < expected.length; i += 1) {
    for (const column of wanted) {
      if (!sameValue(normalize(actual[i][column]), normalize(expected[i][column]))) {
        return {
          ok: false,
          rowIndex: i,
          reason: `row ${i + 1}, column "${column}" returned ${JSON.stringify(normalize(actual[i][column]))}; expected ${JSON.stringify(normalize(expected[i][column]))}`,
        };
      }
    }
  }
  return { ok: true };
}

/** Grade an answer by running the reference solution and diffing the results. */
async function gradeAnswer(challenge, rows) {
  const expected = await query(challenge.solution);
  return compareRows(rows, expected.rows);
}

async function runStep(step, index, total, options, prompt) {
  print(heading(`Step ${index + 1}/${total} · ${step.title}`));
  if (step.explain) print('\n' + wrap(step.explain, '  '));

  if (step.sql) {
    const statements = Array.isArray(step.sql) ? step.sql : [step.sql];
    print('\n' + statements.map((s) => sqlBlock(s)).join('\n'));
    if (!options.auto) {
      const answer = await prompt.ask(
        `\n  ${c.dim('[Enter] run  ·  [s] skip  ·  [q] quit  ')}`,
      );
      const key = answer.trim().toLowerCase();
      if (key === 'q') return 'quit';
      if (key === 's') return 'skipped';
    }

    // Statements are sent one at a time: a multi-statement string runs inside an
    // implicit transaction, and procedures such as refresh_continuous_aggregate
    // are not allowed there.
    let result;
    for (const [index, statement] of statements.entries()) {
      const expectedCode = step.expectError?.statement === index + 1 ? step.expectError.code : null;
      const started = Date.now();
      try {
        result = await query(statement);
      } catch (error) {
        // Some steps deliberately run SQL that fails, to teach the error itself.
        if (expectedCode && error.code === expectedCode) {
          print(`\n  ${c.yellow('✗ expected error:')} ${error.message}`);
          if (error.hint) print(`  ${c.gray(`HINT: ${error.hint}`)}`);
          continue;
        }
        throw error;
      }
      if (expectedCode) throw new Error(`Statement ${index + 1} should have failed with SQLSTATE ${expectedCode}.`);
      const elapsed = Date.now() - started;

      if (result.rows.length) {
        if (result.fields.length === 1 && result.fields[0] === 'QUERY PLAN') {
          const limit = step.maxRows ?? 14;
          print('');
          for (const row of result.rows.slice(0, limit)) print('  ' + c.gray(row['QUERY PLAN']));
          if (result.rows.length > limit) {
            print('  ' + c.gray(`… ${result.rows.length - limit} more plan line(s)`));
          }
        } else {
          print('\n' + table(result.rows, result.fields, step.maxRows ?? 10));
        }
        print(`\n  ${c.gray(`${result.rows.length} row(s) · ${ms(elapsed)}`)}`);
      } else {
        print(`\n  ${c.green('✓')} ${result.command || 'OK'} ${c.gray(`· ${ms(elapsed)}`)}`);
      }
    }

    if (step.verify) await step.verify(result);
  }

  if (step.run) {
    if (!options.auto && !step.sql) {
      const answer = await prompt.ask(`\n  ${c.dim('[Enter] run  ·  [q] quit  ')}`);
      if (answer.trim().toLowerCase() === 'q') return 'quit';
    }
    await step.run(makeContext());
  }

  if (step.takeaway) print(callout('Takeaway', step.takeaway, c.green));
  if (step.note) print(callout('Note', step.note, c.yellow));
  return 'ok';
}

async function runChallenge(challenge, options, prompt) {
  print(heading('Challenge'));
  print('\n' + wrap(challenge.prompt, '  '));

  if (options.auto) {
    // Two assertions: the reference solution still works, and the grader is not
    // vacuous - a placeholder answer of the right shape must be rejected.
    const reference = await query(challenge.solution);
    const referenceOk = (await gradeAnswer(challenge, reference.rows)).ok;

    const columns = Object.keys(reference.rows[0] ?? {});
    const decoy = columns.length
      ? `SELECT ${columns.map((col) => `1 AS "${col}"`).join(', ')}`
      : null;
    let decoyRejected = true;
    if (decoy) {
      try {
        const decoyRows = (await query(decoy)).rows;
        decoyRejected = !(await gradeAnswer(challenge, decoyRows)).ok;
      } catch {
        decoyRejected = true;
      }
    }

    print(
      referenceOk
        ? `\n  ${c.green('✓ reference solution passes')}`
        : `\n  ${c.red('✗ reference solution FAILED')}`,
    );
    print(
      decoyRejected
        ? `  ${c.green('✓ placeholder answer rejected')}`
        : `  ${c.red('✗ grader accepts a placeholder answer')}`,
    );
    return referenceOk && decoyRejected;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    print(`\n  ${c.dim('Type SQL on one line, ? for a hint, or Enter for the solution.')}`);
    const answer = (await prompt.ask('  sql> ')).trim();
    if (!answer) break;
    if (answer === '?') {
      print(callout('Hint', challenge.hint, c.blue));
      attempt -= 1;
      continue;
    }
    try {
      const result = await query(answer);
      print('\n' + table(result.rows, result.fields, 10));
      const verdict = await gradeAnswer(challenge, result.rows);
      if (verdict.ok) {
        print(`\n  ${c.green('✓ Correct.')}`);
        return true;
      }
      print(`\n  ${c.yellow('Not quite:')} ${verdict.reason}. ${c.gray('Try again.')}`);
    } catch (error) {
      print(`\n  ${c.red('SQL error:')} ${error.message}`);
    }
  }

  print(`\n  ${c.bold('Reference solution:')}`);
  print('\n' + sqlBlock(challenge.solution));
  return false;
}

export async function runLesson(lesson, options = {}) {
  const steps = lesson.steps.filter((s) => !s.skip);
  const prompt = createPrompt(options.auto);

  print('');
  print(rule('═'));
  print(`  ${c.bold(c.cyan(`Module ${lesson.id} · ${lesson.title}`))}`);
  print(`  ${c.gray(lesson.summary)}`);
  if (lesson.objectives?.length) {
    print('');
    print(`  ${c.bold('You will learn to:')}`);
    for (const objective of lesson.objectives) print(`    ${c.cyan('·')} ${objective}`);
  }
  print(rule('═'));

  try {
    if (lesson.setup) await lesson.setup(makeContext());

    let from = 0;
    if (options.from) {
      if (!Number.isFinite(options.from) || options.from < 1 || options.from > steps.length) {
        print(
          `\n  ${c.yellow('!')} --from ${options.from} is outside this module ` +
            `(1-${steps.length}). Starting from the beginning.\n`,
        );
      } else {
        from = options.from - 1;
      }
    }

    for (let i = from; i < steps.length; i += 1) {
      const outcome = await runStep(steps[i], i, steps.length, options, prompt);
      if (outcome === 'quit') {
        print(`\n  ${c.gray('Stopped. Resume with:')} npm run lesson ${lesson.id} -- --from ${i + 1}`);
        return { completed: false };
      }
    }

    let challengePassed = true;
    if (lesson.challenge) {
      challengePassed = await runChallenge(lesson.challenge, options, prompt);
    }

    print('\n' + rule('═'));
    print(challengePassed
      ? `  ${c.green(c.bold('Module complete.'))}`
      : `  ${c.yellow('Practice unfinished. Retry the challenge without the solution.')}`);
    if (lesson.next) print(`  ${c.gray(lesson.next)}`);
    print(rule('═') + '\n');
    return { completed: true, challengePassed };
  } finally {
    prompt.close();
  }
}
