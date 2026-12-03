/**
 * The last line of Settings: which build this phone is running.
 * ARCHITECTURE §68.
 *
 * "Version 122 · 1a2b3c4". The number is for saying out loud, and a newer
 * release always has a bigger one. The code is the exact commit, for
 * checking. A build made without the number, such as a bare `vercel deploy`,
 * still says "Build 1a2b3c4", as it did before the number existed.
 */
export function buildLabel(number: string | undefined, stamp: string | undefined): string {
  const commit = stamp || 'dev';
  return number ? `Version ${number} · ${commit}` : `Build ${commit}`;
}
