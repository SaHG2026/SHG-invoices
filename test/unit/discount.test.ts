import { describe, expect, it } from 'vitest';
import {
  evaluateDiscount,
  evaluateRefund,
  parsePercentToBasisPoints,
  totalOffCents,
  type DiscountDraft,
  type PricedLine,
} from '@/lib/derive/discount';

/**
 * The arithmetic behind the compose screen's discount and refund cards. §64.
 *
 * Every figure here ends up on paper in a customer's hand, as an adjustment
 * row the database checks again — but the screen shows it first, and a footer
 * that disagrees with the printed invoice is the trust-destroying bug rule 4
 * exists for.
 */

const LINES: PricedLine[] = [
  { key: 'a', description: 'Momo (pork)', line_total_cents: 5_000 },
  { key: 'b', description: 'Achar', line_total_cents: 899 },
  { key: 'c', description: 'Chips', line_total_cents: 1_001 },
];

function discount(changes: Partial<DiscountDraft>): DiscountDraft {
  return { key: 'd', mode: 'percent', value: '', scope: 'all', lineKeys: [], ...changes };
}

describe('reading a percentage', () => {
  it.each([
    ['10', 1_000],
    ['12.5', 1_250],
    ['12.25', 1_225],
    ['10%', 1_000],
    [' 7 % ', 700],
    ['.5', 50],
    ['100', 10_000],
    ['150', 15_000],
  ])('reads %j as %i basis points', (typed, expected) => {
    expect(parsePercentToBasisPoints(typed)).toBe(expected);
  });

  it.each(['', '0', '0.00', 'ten', '1.234', '-5', '1e2', '10.5.5'])('refuses %j', (typed) => {
    expect(parsePercentToBasisPoints(typed)).toBeNull();
  });
});

describe('a percentage discount', () => {
  it('comes off the whole bill', () => {
    const result = evaluateDiscount(discount({ value: '10' }), LINES);
    // 10% of $69.00 = $6.90.
    expect(result).toEqual({ kind: 'ok', cents: 690, reason: '10% off the whole bill' });
  });

  it('comes off only the lines ticked, and names them', () => {
    const result = evaluateDiscount(
      discount({ value: '10', scope: 'some', lineKeys: ['a', 'b'] }),
      LINES,
    );
    // 10% of $58.99 = $5.899, rounds to $5.90.
    expect(result).toEqual({ kind: 'ok', cents: 590, reason: '10% off Momo (pork), Achar' });
  });

  it('rounds half up, like the database rounds a line', () => {
    // 50% of $10.01 is 500.5 cents.
    const result = evaluateDiscount(
      discount({ value: '50', scope: 'some', lineKeys: ['c'] }),
      LINES,
    );
    expect(result).toMatchObject({ kind: 'ok', cents: 501 });
  });

  it('prints a fractional percentage without trailing zeros', () => {
    const result = evaluateDiscount(discount({ value: '12.50' }), LINES);
    expect(result).toMatchObject({ reason: '12.5% off the whole bill' });
  });

  it('can be the whole bill, and no more', () => {
    expect(evaluateDiscount(discount({ value: '100' }), LINES)).toMatchObject({ cents: 6_900 });
    expect(evaluateDiscount(discount({ value: '101' }), LINES)).toEqual({
      kind: 'problem',
      message: 'A discount can’t be more than 100%.',
    });
  });

  it('forgets a line that has come off the invoice', () => {
    // 'z' was ticked, then its product was taken off. It must not count.
    const result = evaluateDiscount(
      discount({ value: '10', scope: 'some', lineKeys: ['a', 'z'] }),
      LINES,
    );
    expect(result).toEqual({ kind: 'ok', cents: 500, reason: '10% off Momo (pork)' });
  });

  it('names at most three lines', () => {
    const many: PricedLine[] = ['A', 'B', 'C', 'D', 'E'].map((name) => ({
      key: name,
      description: name,
      line_total_cents: 100,
    }));
    const result = evaluateDiscount(
      discount({ value: '10', scope: 'some', lineKeys: ['A', 'B', 'C', 'D', 'E'] }),
      many,
    );
    expect(result).toMatchObject({ reason: '10% off A, B, C and 2 more' });
  });
});

describe('a dollar discount', () => {
  it('comes off the whole bill', () => {
    const result = evaluateDiscount(discount({ mode: 'amount', value: '5' }), LINES);
    expect(result).toEqual({ kind: 'ok', cents: 500, reason: 'on the whole bill' });
  });

  it('comes off a chosen line', () => {
    const result = evaluateDiscount(
      discount({ mode: 'amount', value: '2.50', scope: 'some', lineKeys: ['a'] }),
      LINES,
    );
    expect(result).toEqual({ kind: 'ok', cents: 250, reason: 'on Momo (pork)' });
  });

  it('cannot be more than the lines it is on', () => {
    const result = evaluateDiscount(
      discount({ mode: 'amount', value: '9.00', scope: 'some', lineKeys: ['b'] }),
      LINES,
    );
    expect(result).toEqual({ kind: 'problem', message: 'That’s more than those items ($8.99).' });
  });
});

describe('an unfinished discount', () => {
  it('asks for a figure before it has one', () => {
    expect(evaluateDiscount(discount({}), LINES)).toMatchObject({ kind: 'incomplete' });
  });

  it('asks for items when Selected items has none ticked', () => {
    expect(evaluateDiscount(discount({ value: '10', scope: 'some' }), LINES)).toEqual({
      kind: 'incomplete',
      hint: 'Tick the items this discount is for.',
    });
  });

  it('says there is nothing to take it off on an empty invoice', () => {
    expect(evaluateDiscount(discount({ value: '10' }), [])).toMatchObject({ kind: 'problem' });
  });
});

describe('a refund', () => {
  it('is the description as typed, and the amount', () => {
    expect(evaluateRefund({ key: 'r', description: '  Refund for DDL-0012 ', amount: '20' })).toEqual({
      kind: 'ok',
      cents: 2_000,
      reason: 'Refund for DDL-0012',
    });
  });

  it('will not go without a description, because it prints', () => {
    expect(evaluateRefund({ key: 'r', description: ' ', amount: '20' })).toMatchObject({
      kind: 'incomplete',
    });
  });

  it('refuses an amount that is not money', () => {
    expect(evaluateRefund({ key: 'r', description: 'x', amount: 'twenty' })).toMatchObject({
      kind: 'problem',
    });
  });
});

describe('everything taken off', () => {
  it('counts only the complete ones', () => {
    expect(
      totalOffCents([
        { kind: 'ok', cents: 690, reason: 'a' },
        { kind: 'incomplete', hint: 'x' },
        { kind: 'ok', cents: 2_000, reason: 'b' },
        { kind: 'problem', message: 'y' },
      ]),
    ).toBe(2_690);
  });
});
