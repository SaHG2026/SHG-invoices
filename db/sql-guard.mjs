/**
 * Statements in a SQL file that start or end a transaction, at the top level.
 *
 * ---------------------------------------------------------------------------
 * Why `db/apply.mjs` refuses any file that has one (2026-12-03, ARCHITECTURE §67)
 *
 * `apply.mjs` wraps the whole file in a transaction of its own: `begin`, the
 * file, then `rollback` for a rehearsal or a read-only run, `commit` for a
 * real one. That wrapper is the whole of what makes a rehearsal safe.
 *
 * A file with its own `begin; ... commit;` breaks it. Postgres ignores the
 * file's `begin` with a warning, and the file's `commit` commits the
 * script's transaction FOR REAL. The rollback afterwards has nothing left to
 * undo. `RESET_TO_CLEAN_SLATE.sql` is shaped exactly like that, and the
 * script used to let it through as a rehearsal: a "practice run" that would
 * have emptied the live ledger, with no backup, and then said the database
 * was exactly as it was. Proven on an in-memory Postgres, 5 rows to 0.
 *
 * The script already makes every file one transaction, so a file never needs
 * these. One that has them is refused and has to have them taken out.
 * ---------------------------------------------------------------------------
 *
 * Only the top level counts. `begin` and `end` inside a `do $$ ... $$` block
 * or a function body are plpgsql, not transaction control, and they are in
 * nearly every CATCH_UP file. So comments, string literals, quoted names and
 * dollar-quoted bodies are blanked out first, and only then is each
 * statement's first word read.
 *
 * Conservative on purpose: `savepoint`, `release` and `rollback to` are
 * refused too. Nothing here uses them, and a list of "safe" transaction
 * statements is one more thing to get wrong.
 */

const CONTROL =
  /^(begin|start\s+transaction|commit|end|rollback|abort|savepoint|release|prepare\s+transaction)\b/i;

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const DOLLAR_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * @param {string} sql
 * @returns {{ line: number, statement: string }[]}
 */
export function transactionControl(sql) {
  const found = [];
  let statement = '';
  let statementLine = 0;
  let line = 1;
  let i = 0;

  /** Add significant text to the current statement, remembering where it began. */
  const keep = (text) => {
    if (statementLine === 0 && text.trim() !== '') statementLine = line;
    statement += text;
  };

  /** Step over `count` characters that are not part of any statement's words. */
  const skip = (count) => {
    for (let k = 0; k < count && i < sql.length; k += 1, i += 1) {
      if (sql[i] === '\n') line += 1;
    }
  };

  const finish = () => {
    const words = statement.trim().replace(/\s+/g, ' ');
    if (CONTROL.test(words)) {
      found.push({ line: statementLine, statement: words.slice(0, 60) });
    }
    statement = '';
    statementLine = 0;
  };

  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];
    const before = i > 0 ? sql[i - 1] : '';

    // -- a comment, to the end of the line
    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      skip(end === -1 ? sql.length - i : end - i);
      continue;
    }

    // /* a comment */, which Postgres lets nest
    if (char === '/' && next === '*') {
      let depth = 0;
      while (i < sql.length) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1;
          skip(2);
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1;
          skip(2);
          if (depth === 0) break;
        } else {
          skip(1);
        }
      }
      keep(' ');
      continue;
    }

    // 'a string', or E'one with \' backslash escapes'
    if (char === "'") {
      const escapes =
        (before === 'e' || before === 'E') && !IDENTIFIER_CHAR.test(i > 1 ? sql[i - 2] : '');
      skip(1);
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') {
          skip(2);
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          skip(2);
        } else if (sql[i] === "'") {
          skip(1);
          break;
        } else {
          skip(1);
        }
      }
      keep(' x ');
      continue;
    }

    // "a quoted name"
    if (char === '"') {
      skip(1);
      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          skip(2);
        } else if (sql[i] === '"') {
          skip(1);
          break;
        } else {
          skip(1);
        }
      }
      keep(' x ');
      continue;
    }

    // $tag$ a dollar-quoted body $tag$ -- every function and do block.
    // Not when the $ is part of a name: Postgres allows $ inside identifiers.
    if (char === '$' && !IDENTIFIER_CHAR.test(before)) {
      const match = DOLLAR_TAG.exec(sql.slice(i));
      if (match) {
        const tag = match[0];
        const close = sql.indexOf(tag, i + tag.length);
        skip(close === -1 ? sql.length - i : close + tag.length - i);
        keep(' x ');
        continue;
      }
    }

    if (char === ';') {
      skip(1);
      finish();
      continue;
    }

    keep(char);
    skip(1);
  }

  finish();
  return found;
}
