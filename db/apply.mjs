/**
 * Run one SQL file against the live Supabase database, from this laptop.
 *
 * Replaces pasting files into the Supabase SQL editor by hand (HANDOFF §3),
 * asked for 2026-12-02 so that Claude can apply a CATCH_UP itself, the way
 * Pluto is released. Still only with his OK, per file.
 *
 *   node db/apply.mjs db/CATCH_UP_032.sql --rehearse   run it, show the result, KEEP NOTHING
 *   node db/apply.mjs db/CATCH_UP_032.sql              run it for real, in one transaction
 *   node db/apply.mjs db/verify_catchups.sql --read-only
 *
 * ---------------------------------------------------------------------------
 * The connection string never lives in this project.
 *
 * It is read from %USERPROFILE%\.shg\database-url.txt (or SHG_DATABASE_URL).
 * Outside this folder on purpose: `vercel deploy` uploads whatever is in the
 * folder (there is no .vercelignore), and git is one `add -A` away. The
 * database password is the one key that can do anything, so it is kept
 * where neither can reach it. Rule 1 (no service-role key) is about the APP;
 * this is a maintenance tool that never ships, and the app is unchanged.
 *
 * TLS is VERIFIED against Supabase's own root certificate, saved beside it as
 * %USERPROFILE%\.shg\supabase-ca.crt. Without it the script refuses rather
 * than connecting unverified: a man in the middle of this connection would
 * be holding the database.
 * ---------------------------------------------------------------------------
 *
 * What it does that the SQL editor did not:
 *
 *  - **Prints `RAISE NOTICE`.** The editor swallowed every one (§59); a pg
 *    client receives them as they are raised, so they are shown here.
 *  - **Rehearses.** `--rehearse` runs the whole file inside a transaction and
 *    rolls it back: the real database, the real data, the real result table,
 *    and nothing kept. Every change file is rehearsed before it is applied.
 *  - **Keeps a record.** A real run appends one line to `db/applied.log` —
 *    when, which file, its hash, and the commit — so "has 032 been run?" is
 *    answered by a file in git rather than by somebody's memory.
 *
 * One transaction, like the editor: if any statement fails, nothing in the
 * file is kept.
 */

import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, basename, resolve } from 'node:path';
import pg from 'pg';

const HOME_DIR = join(homedir(), '.shg');
/*
 * `db.url` first: one line, the URL and nothing else, written by the reset
 * command in HANDOFF §3. `database-url.txt` was the first version, with
 * instructions in comments; the password ended up in a comment line too, so
 * it is being retired.
 */
const URL_FILE = existsSync(join(HOME_DIR, 'db.url'))
  ? join(HOME_DIR, 'db.url')
  : join(HOME_DIR, 'database-url.txt');
const CA_FILE = join(HOME_DIR, 'supabase-ca.crt');
const LOG_FILE = new URL('./applied.log', import.meta.url);

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith('--'));
const rehearse = args.includes('--rehearse');
const readOnly = args.includes('--read-only');

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

if (!file) {
  fail('Which file? e.g.  node db/apply.mjs db/CATCH_UP_032.sql --rehearse');
}
if (rehearse && readOnly) fail('Choose one of --rehearse and --read-only.');

/*
 * The two files that empty the ledger are refused outright. They exist for a
 * reset before go-live; run from here by a mistyped name they would delete
 * real invoices, and there is no backup (§33.1).
 */
if (/RESET|WIPE/i.test(basename(file)) && !rehearse) {
  fail(`${basename(file)} empties the ledger. It is not run from this script.`);
}

function connectionString() {
  const fromEnv = process.env.SHG_DATABASE_URL?.trim();
  if (fromEnv) return fromEnv;

  if (!existsSync(URL_FILE)) {
    fail(`No connection string. Put it in ${URL_FILE} (HANDOFF §3 says how).`);
  }
  const line = readFileSync(URL_FILE, 'utf8')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry !== '' && !entry.startsWith('#'));

  if (!line) fail(`${URL_FILE} has no connection string in it yet.`);
  if (line.includes('[YOUR-PASSWORD]')) {
    fail(`${URL_FILE} still says [YOUR-PASSWORD]. Replace it with the database password.`);
  }
  return line;
}

if (!existsSync(CA_FILE)) {
  fail(
    `No ${CA_FILE}.\n` +
      'Download it from Supabase: Project Settings > Database > SSL Configuration >\n' +
      'Download certificate, and save it there under that name.',
  );
}

const sql = readFileSync(file, 'utf8');
const hash = createHash('sha256').update(sql).digest('hex').slice(0, 12);

/*
 * The URL is parsed by hand into its parts rather than handed to pg as a
 * string, because pg lets `sslmode` in a connection string OVERRIDE the ssl
 * object below — a string ending `?sslmode=require` would quietly turn
 * verification off.
 */
const parsed = new URL(connectionString());

/*
 * 6543, not the 5432 Supabase's Connect panel shows, for the pooler host.
 *
 * Measured 2026-12-03 from this laptop: 5432 (session pooler) accepts the TCP
 * connection and then resets it or times out, every time, verified TLS or not;
 * 6543 (transaction pooler) connects and authenticates first time. Same
 * database, same user, same certificate. Transaction mode is fine for this
 * script: everything runs inside one explicit transaction on one client, so
 * the pooler keeps the same server connection for the whole file.
 */
const port = parsed.hostname.endsWith('.pooler.supabase.com')
  ? 6543
  : Number(parsed.port || 5432);

const client = new pg.Client({
  host: parsed.hostname,
  port,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  database: parsed.pathname.replace(/^\//, '') || 'postgres',
  ssl: { ca: readFileSync(CA_FILE, 'utf8'), rejectUnauthorized: true },
  application_name: 'shg-apply',
  statement_timeout: 120_000,
});

client.on('notice', (notice) => console.log(`  NOTICE: ${notice.message}`));

const mode = rehearse ? 'REHEARSAL — nothing will be kept' : readOnly ? 'read-only' : 'APPLYING for real';
console.log(`\n${basename(file)}  (sha ${hash})  ${mode}\n`);

try {
  await client.connect();
} catch (error) {
  fail(`Could not connect: ${error.message}`);
}

let results;
try {
  await client.query(readOnly ? 'begin read only' : 'begin');
  results = await client.query(sql);
  await client.query(rehearse || readOnly ? 'rollback' : 'commit');
} catch (error) {
  await client.query('rollback').catch(() => {});
  await client.end();
  console.error(`REFUSED — nothing in the file was kept.\n  ${error.message}`);
  if (error.detail) console.error(`  detail: ${error.detail}`);
  if (error.hint) console.error(`  hint: ${error.hint}`);
  if (error.where) console.error(`  where: ${error.where}`);
  process.exit(1);
}
await client.end();

/* Every result that returned rows, in order — usually the closing table. */
const sets = (Array.isArray(results) ? results : [results]).filter(
  (result) => result.command === 'SELECT' && result.fields.length > 0,
);
for (const set of sets) {
  console.table(set.rows);
}

const bad = sets
  .flatMap((set) => set.rows)
  .filter((row) => Object.values(row).some((value) => /^MISSING/.test(String(value))));

if (rehearse) {
  console.log('\nRehearsal finished. Rolled back: the database is exactly as it was.');
} else if (readOnly) {
  console.log('\nRead only. Nothing was changed.');
} else {
  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    /* not fatal: the log still says when and which file */
  }
  appendFileSync(
    LOG_FILE,
    JSON.stringify({
      at: new Date().toISOString(),
      file: basename(resolve(file)),
      sha: hash,
      commit,
    }) + '\n',
  );
  console.log(`\nApplied and committed in the database. Recorded in db/applied.log.`);
}

if (bad.length > 0) {
  console.log(`\n${bad.length} row(s) say MISSING — read the table above.`);
  process.exit(2);
}
