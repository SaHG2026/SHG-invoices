import { describe, expect, it } from 'vitest';
import { buildLabel } from '../../lib/build-label';

/** The last line of Settings. ARCHITECTURE §68. */
describe('buildLabel', () => {
  it('leads with the number a person can say, then the exact commit', () => {
    expect(buildLabel('122', 'c3b5f6d')).toBe('Version 122 · c3b5f6d');
  });

  it('says what it said before when the build was given no number', () => {
    expect(buildLabel('', 'c3b5f6d')).toBe('Build c3b5f6d');
    expect(buildLabel(undefined, 'c3b5f6d')).toBe('Build c3b5f6d');
  });

  it('still says something with nothing given', () => {
    expect(buildLabel(undefined, undefined)).toBe('Build dev');
  });
});
