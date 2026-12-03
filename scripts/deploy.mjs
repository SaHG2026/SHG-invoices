/**
 * Release the app to https://shg-invoices.vercel.app. Run `npm run deploy`.
 * HANDOFF §3 "Deploying", ARCHITECTURE §68.
 *
 * This is the one way to release, because it does three things that a bare
 * `npx vercel deploy --prod --yes` leaves to memory:
 *
 * 1. It refuses uncommitted work. The build stamp is the commit, so a dirty
 *    tree ships code that the stamp does not describe (HANDOFF §6).
 * 2. It gives the build its version number. Vercel builds without the git
 *    history, so `git rev-list --count HEAD` can only be counted here, on the
 *    laptop. The script passes it in as NEXT_PUBLIC_BUILD_NUMBER.
 * 3. It checks that Vercel said "Aliased". That line means the live address
 *    now serves this build.
 */
import { execSync, spawn } from 'node:child_process';

function git(args) {
  // trimEnd: `status --porcelain` lines start with a meaningful space.
  return execSync(`git ${args}`, { encoding: 'utf8' }).trimEnd();
}

function stop(heading, detail) {
  console.error(`\n${heading} ${detail}`);
  process.exit(1);
}

const uncommitted = git('status --porcelain');
if (uncommitted) {
  stop('NOT DEPLOYED.', `Commit first. The Settings stamp would name a commit these are not in:\n${uncommitted}`);
}
if (git('rev-parse --is-shallow-repository') === 'true') {
  stop('NOT DEPLOYED.', 'This copy of the repo is shallow, so its count of commits is too low. Deploy from the laptop.');
}

const number = git('rev-list --count HEAD');
const commit = git('rev-parse --short HEAD');
console.log(`Deploying Version ${number} · ${commit}\n`);

const vercel = spawn(
  'npx',
  ['vercel', 'deploy', '--prod', '--yes', '--build-env', `NEXT_PUBLIC_BUILD_NUMBER=${number}`],
  // npx is a .cmd on Windows, and Node runs those only through a shell.
  { shell: process.platform === 'win32', stdio: ['inherit', 'pipe', 'pipe'] },
);

let said = '';
vercel.stdout.on('data', (chunk) => {
  said += chunk;
  process.stdout.write(chunk);
});
vercel.stderr.on('data', (chunk) => {
  said += chunk;
  process.stderr.write(chunk);
});
vercel.on('close', (code) => {
  if (code !== 0) stop('DEPLOY FAILED.', `vercel exited with ${code}. The live site still runs the previous build.`);
  if (!/Aliased/.test(said)) {
    stop('NOT CONFIRMED LIVE.', 'vercel finished but never said "Aliased", so the live address may still serve the previous build.');
  }
  console.log(`\nLive: Version ${number} · ${commit}. The last line of Settings should say exactly that.`);
});
