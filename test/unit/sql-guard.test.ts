import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { transactionControl } from '../../db/sql-guard.mjs';

/**
 * The rehearsal that would have been real. ARCHITECTURE §67.
 *
 * `db/apply.mjs` wraps a file in its own transaction and rolls it back for
 * `--rehearse` and `--read-only`. A file carrying its own `commit;` commits
 * that transaction for real, and `RESET_TO_CLEAN_SLATE.sql` -- which the
 * script used to allow as a rehearsal -- is shaped exactly that way. Proven
 * on an in-memory Postgres before this was written: 5 rows to 0, and the
 * script would have said the database was exactly as it was.
 *
 * These tests never connect to anything. The two that run the script point
 * it at an address where nothing listens, and both are refused before the
 * script looks at a connection at all.
 */

const sqlFiles = [
  ...readdirSync('db').filter((name) => name.endsWith('.sql')).map((name) => `db/${name}`),
  ...readdirSync('db/migrations')
    .filter((name) => name.endsWith('.sql'))
    .map((name) => `db/migrations/${name}`),
];

describe('transactionControl — finds top-level begin/commit, and only those', () => {
  it('finds the reset file’s own begin and commit, at their lines', () => {
    expect(transactionControl(readFileSync('db/RESET_TO_CLEAN_SLATE.sql', 'utf8'))).toEqual([
      { line: 83, statement: 'begin' },
      { line: 119, statement: 'commit' },
    ]);
  });

  it('flags exactly the four files that have them, out of every .sql in the repo', () => {
    /*
     * If a new file lands in this list, it cannot be run by apply.mjs until
     * its own begin/commit come out -- which is the point. Change this list
     * only after reading why the file has them.
     */
    const flagged = sqlFiles.filter((path) => transactionControl(readFileSync(path, 'utf8')).length > 0);
    expect(flagged.sort()).toEqual([
      'db/CATCH_UP_009_RESET.sql',
      'db/CATCH_UP_019.sql',
      'db/RESET_TO_CLEAN_SLATE.sql',
      'db/verify_refs.sql',
    ]);
    // A scan that searched nothing would also flag nothing (§62).
    expect(sqlFiles.length).toBeGreaterThan(40);
  });

  it('ignores begin and end inside do blocks and function bodies', () => {
    const sql = [
      'do $do$ begin',
      '  perform 1;',
      'end $do$;',
      'create function f() returns int language plpgsql as $fn$',
      'begin',
      '  -- a $$ inside a different tag is still inside the body',
      '  return (select 1); commit;',
      'end;',
      '$fn$;',
      'do $$ begin rollback; end $$;',
    ].join('\n');
    expect(transactionControl(sql)).toEqual([]);
  });

  it('ignores the words in comments, strings and quoted names', () => {
    const sql = [
      '-- commit;',
      '/* commit; /* nested */ still a comment; commit; */',
      "select 'commit; rollback;' as a, E'it\\'s; commit;' as b;",
      "select 'don''t; commit' as c;",
      'select 1 as "commit;";',
    ].join('\n');
    expect(transactionControl(sql)).toEqual([]);
  });

  it('finds every spelling at the top level, with the line each starts on', () => {
    const sql = [
      'BEGIN TRANSACTION;',
      'start transaction read write;',
      'select 1;',
      '  Commit',
      '  work;',
      'end;',
      'rollback;',
      'abort;',
      'savepoint s;',
      'select 2; commit', // the last statement, with no semicolon after it
    ].join('\n');
    expect(transactionControl(sql).map(({ line, statement }) => [line, statement])).toEqual([
      [1, 'BEGIN TRANSACTION'],
      [2, 'start transaction read write'],
      [4, 'Commit work'],
      [6, 'end'],
      [7, 'rollback'],
      [8, 'abort'],
      [9, 'savepoint s'],
      [10, 'commit'],
    ]);
  });

  it('does not take a positional $1 or a $ inside a name for a dollar quote', () => {
    expect(transactionControl('select a$b from t; select $1;\ncommit;')).toEqual([
      { line: 2, statement: 'commit' },
    ]);
  });
});

describe('apply.mjs refuses before it connects', () => {
  /* Nothing listens on port 9 of this machine, and the env var wins over the
     key file -- so even a guard that failed could not reach the database. */
  const env = { ...process.env, SHG_DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:9/none' };

  function run(...args: string[]) {
    return spawnSync(process.execPath, ['db/apply.mjs', ...args], { env, encoding: 'utf8' });
  }

  it('will not rehearse the reset file, the exact command that would have emptied the ledger', () => {
    const result = run('db/RESET_TO_CLEAN_SLATE.sql', '--rehearse');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not even --rehearse');
    expect(result.stdout).not.toContain('Rolled back');
  });

  it('will not run, rehearse or read any file with its own begin/commit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shg-guard-'));
    const path = join(dir, 'practice.sql');
    writeFileSync(path, 'begin;\ndelete from invoices where true;\ncommit;\n');

    for (const mode of [[], ['--rehearse'], ['--read-only']]) {
      const result = run(path, ...mode);
      expect(result.status, `mode ${mode.join(' ') || '(real)'}`).toBe(1);
      expect(result.stderr).toContain('starts or ends a transaction itself');
      expect(result.stderr).toContain('line 1: begin');
      expect(result.stderr).toContain('line 3: commit');
    }
  });
});
