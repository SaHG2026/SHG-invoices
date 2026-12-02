import { formatCents, parseAmountToCents, sumCents } from '../money';

/**
 * A discount or a refund, as the compose screen builds it before the invoice
 * exists. ARCHITECTURE §64.
 *
 * ===========================================================================
 * These become ordinary adjustment rows.
 *
 * Nothing here is stored as itself. On save each draft is turned into
 * `{ kind, amount_cents, reason }` and sent with the invoice, and
 * `create_sales_invoice` hands each one to `add_sales_adjustment` — the same
 * function the issued invoice's own panel calls (CATCH_UP_032). So the
 * printed invoice, the PDF, the export and Receivables already know how to
 * show them, and they can be undone from the invoice's page like any other.
 *
 * That is also why the "selected lines" choice lives only in the REASON. An
 * adjustment comes off the invoice's total, not off a line, so the line a
 * customer sees keeps the price it was charged at and the discount appears
 * beneath it, named — "10% off Momo (pork), Achar".
 * ===========================================================================
 *
 * Pure functions, no React, so every figure the screen shows can be asserted
 * without rendering it.
 */

export type DiscountMode = 'percent' | 'amount';

/** A discount as it is being typed. Parsed at the edge, once. */
export interface DiscountDraft {
  key: string;
  mode: DiscountMode;
  /** What was typed: "10" for ten percent, or "5.00" for five dollars. */
  value: string;
  /** The whole bill, or only the lines ticked. */
  scope: 'all' | 'some';
  /** The draft lines it applies to when `scope` is 'some'. */
  lineKeys: readonly string[];
}

/** A refund or credit as it is being typed. */
export interface RefundDraft {
  key: string;
  /**
   * 'refund' for one typed here. A correction (§65) carries the original's
   * live adjustments over as these cards too, discounts included, so they
   * keep the kind they were issued with.
   */
  kind?: 'refund' | 'discount';
  /** Came over from the version being corrected, rather than typed here. */
  carried?: boolean;
  /** Free hand: "Refund for DDL-0012", "Credit — short delivery". */
  description: string;
  amount: string;
}

/** One complete line on the invoice, as much as a discount needs to know. */
export interface PricedLine {
  key: string;
  description: string;
  line_total_cents: number;
}

/** What a draft comes to. Three answers, because "not finished" is not "wrong". */
export type DraftResult =
  | { kind: 'ok'; cents: number; reason: string }
  /** Still being typed. Not counted, not complained about until Save. */
  | { kind: 'incomplete'; hint: string }
  /** Typed, and cannot be right. Shown under the card straight away. */
  | { kind: 'problem'; message: string };

/** Ten thousand basis points is one hundred percent. */
const WHOLE_BASIS_POINTS = 10_000;

/**
 * "12.5" -> 1250 basis points. Up to two decimal places, like money.
 *
 * Parsed from the string's digits rather than through `parseFloat`, for the
 * same reason `lib/money.ts` is: 0.1 + 0.2 is not 0.3, and this figure is
 * about to be printed on a customer's invoice. A trailing % is forgiven
 * because people type it.
 *
 * Null for anything that is not a number above zero. Above 100% is returned
 * as a number so the caller can say what is wrong with it rather than
 * treating it as unreadable.
 */
export function parsePercentToBasisPoints(input: string): number | null {
  const cleaned = input.trim().replace(/[%\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned) && !/^\.\d{1,2}$/.test(cleaned)) return null;

  const [whole = '', fraction = ''] = cleaned.split('.');
  const basisPoints = Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(basisPoints) || basisPoints <= 0) return null;
  return basisPoints;
}

/** "1250" -> "12.5". For the reason printed on the invoice. */
function formatPercent(basisPoints: number): string {
  const whole = Math.floor(basisPoints / 100);
  const fraction = basisPoints % 100;
  if (fraction === 0) return String(whole);
  return `${whole}.${String(fraction).padStart(2, '0').replace(/0$/, '')}`;
}

/** The lines a discount applies to, in the order they are on the invoice. */
export function linesUnder(discount: DiscountDraft, lines: readonly PricedLine[]): PricedLine[] {
  if (discount.scope === 'all') return [...lines];
  const chosen = new Set(discount.lineKeys);
  return lines.filter((line) => chosen.has(line.key));
}

/** What the discount is taken off: the whole bill, or the lines ticked. */
export function discountBaseCents(discount: DiscountDraft, lines: readonly PricedLine[]): number {
  return sumCents(
    linesUnder(discount, lines).map((line) => ({ amount_cents: line.line_total_cents })),
  );
}

/**
 * "Momo (pork), Achar", or "Momo (pork), Achar, Chips and 2 more".
 *
 * Capped, because this is printed in the total block of an invoice and a
 * discount on nine lines would otherwise be a paragraph.
 */
function nameLines(lines: readonly PricedLine[]): string {
  const names = lines.map((line) => line.description);
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
}

/**
 * What one discount comes to, and the reason that prints beside it.
 *
 * The reason is written for the customer reading the paper:
 *
 *   10% off the whole bill          (percent, whole bill)
 *   10% off Momo (pork), Achar      (percent, selected items)
 *   on the whole bill               (dollars, whole bill)
 *   on Momo (pork)                  (dollars, selected items)
 *
 * The document prints it after "Discount —", and the dollar figure is on the
 * same row, so the dollar forms do not repeat the amount.
 */
export function evaluateDiscount(
  discount: DiscountDraft,
  lines: readonly PricedLine[],
): DraftResult {
  const under = linesUnder(discount, lines);

  if (discount.scope === 'some' && under.length === 0) {
    return { kind: 'incomplete', hint: 'Tick the items this discount is for.' };
  }

  const base = discountBaseCents(discount, lines);
  const target = discount.scope === 'all' ? 'the whole bill' : nameLines(under);

  if (discount.value.trim() === '') {
    return {
      kind: 'incomplete',
      hint:
        discount.mode === 'percent'
          ? 'Type the percentage to take off.'
          : 'Type the amount to take off.',
    };
  }

  if (base <= 0) {
    return { kind: 'problem', message: 'There is nothing on those items to take a discount off.' };
  }

  if (discount.mode === 'percent') {
    const basisPoints = parsePercentToBasisPoints(discount.value);
    if (basisPoints === null) {
      return { kind: 'problem', message: 'That percentage doesn’t look right. Use digits, like 10.' };
    }
    if (basisPoints > WHOLE_BASIS_POINTS) {
      return { kind: 'problem', message: 'A discount can’t be more than 100%.' };
    }

    // Integer arithmetic throughout: cents times basis points is a whole
    // number, and Math.round on a positive value rounds half up, the same way
    // the database rounds a line total.
    const cents = Math.round((base * basisPoints) / WHOLE_BASIS_POINTS);
    if (cents <= 0) {
      return { kind: 'problem', message: 'That comes to less than a cent.' };
    }
    return { kind: 'ok', cents, reason: `${formatPercent(basisPoints)}% off ${target}` };
  }

  const cents = parseAmountToCents(discount.value);
  if (cents === null) {
    return { kind: 'problem', message: 'That amount doesn’t look right. Use digits, like 5.00' };
  }
  if (cents > base) {
    return {
      kind: 'problem',
      message: `That’s more than ${discount.scope === 'all' ? 'the bill' : 'those items'} (${formatCents(base)}).`,
    };
  }
  return { kind: 'ok', cents, reason: `on ${target}` };
}

/** What one refund comes to. The description IS the reason, as typed. */
export function evaluateRefund(refund: RefundDraft): DraftResult {
  const description = refund.description.trim();
  const typedAmount = refund.amount.trim() !== '';

  if (!typedAmount && description === '') {
    return { kind: 'incomplete', hint: 'Say what it’s for, and how much.' };
  }
  if (!typedAmount) {
    return { kind: 'incomplete', hint: 'Type the amount to take off.' };
  }

  const cents = parseAmountToCents(refund.amount);
  if (cents === null) {
    return { kind: 'problem', message: 'That amount doesn’t look right. Use digits, like 20.00' };
  }
  if (description === '') {
    // The database refuses a blank reason too (CATCH_UP_023 §3). Saying so
    // here means nobody types a whole invoice and is refused at the end.
    return { kind: 'incomplete', hint: 'Say what it’s for — it prints on the invoice.' };
  }
  return { kind: 'ok', cents, reason: description };
}

/** Everything taken off, from the drafts that are complete. */
export function totalOffCents(results: readonly DraftResult[]): number {
  return sumCents(
    results.flatMap((result) => (result.kind === 'ok' ? [{ amount_cents: result.cents }] : [])),
  );
}
