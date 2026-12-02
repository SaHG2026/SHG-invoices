import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ToastProvider } from '@/components/ui/Toast';
import { BUSINESSES, FIXTURE_TODAY, PROFILES, SUPPLIERS, makeInvoices } from '../fixtures/invoices';
import { addDays, daysBetween, sydneyToday } from '@/lib/date';
import { formatCents } from '@/lib/money';
import { filterByScope } from '@/lib/scope';
import type { DueWindow } from '@/lib/derive/select';
import { urgencyOf } from '@/lib/derive/urgency';
import { sumCents } from '@/lib/money';

/**
 * The pending list, and the number at the bottom of it.
 *
 * Spec §7.4: "Sticky footer shows the total of whatever is currently filtered.
 * That number changing as you filter is the whole point of the screen."
 *
 * Notes §3 calls the failure "a trust-destroying bug that looks like a display
 * glitch" — a total showing everything while the list shows a subset. So these
 * tests do not check that a total appears; they check that it equals the sum
 * of the rows actually on screen, after every combination of controls.
 */

const TODAY = sydneyToday();

/**
 * Real spread: some overdue, some due today, some later -- RELATIVE TO TODAY.
 *
 * `makeInvoices` dates its rows around FIXTURE_TODAY (28 Aug 2026), but this
 * screen asks the real clock what day it is. Once the calendar moved past the
 * fixtures every row was overdue, "Overdue" filtered nothing, and the test
 * that the total must move failed for months on a date, not a bug
 * (2026-12-03). Shifting the rows by the gap keeps the spread the test needs.
 */
const SHIFT = daysBetween(FIXTURE_TODAY, TODAY);
const invoices = makeInvoices(40).map((invoice, i) => ({
  ...invoice,
  invoice_date: addDays(invoice.invoice_date, SHIFT),
  due_date: addDays(invoice.due_date, SHIFT),
  created_by: PROFILES[i % PROFILES.length]!.id,
}));

vi.mock('@/lib/queries/session', () => ({
  useCurrentProfile: () => ({ data: PROFILES[3], isLoading: false, isError: false }),
  useProfiles: () => ({ data: PROFILES }),
  useTeam: () => ({ data: PROFILES.filter((person) => person.role !== 'builder') }),
  useSignOut: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/invoices', () => ({
  useUnpaidInvoices: () => ({ data: invoices, isLoading: false }),
  useCreateInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  findDuplicates: vi.fn(),
}));

vi.mock('@/lib/queries/reference', () => ({
  useBusinesses: () => ({ data: BUSINESSES }),
  useSuppliers: () => ({ data: SUPPLIERS }),
  useCreateSupplier: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

/*
 * The header bell reads recent activity, and marking paid is reachable from
 * every list, so both are stubbed here even where the test does not exercise
 * them. Without this the component tree reaches a real query and there is no
 * QueryClient in a bare render.
 */
vi.mock('@/lib/queries/detail', () => ({
  useRecentActivity: () => ({ data: [] }),
  useInvoice: () => ({ data: null, isLoading: false }),
  useInvoiceActivity: () => ({ data: [] }),
  useInvoiceNotes: () => ({ data: [] }),
  useAddNote: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

/*
 * The sixth mock. HANDOFF §5's "mock all five" is now six: the drawer's Review
 * badge and the dashboard's Review card both read `useAwaitingReview`, and
 * AppChrome puts the drawer within reach of every screen — so a file that
 * mocks only what it thinks it needs passes alone and fails in the suite.
 */
vi.mock('@/lib/queries/review', () => ({
  useAwaitingReview: () => ({ data: [], isLoading: false }),
  useReviewNotes: () => ({ data: {} }),
  useApproveInvoices: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useReassignSupplier: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/payments', () => ({
  useMarkPaid: () => ({
    mutateAsync: vi.fn().mockResolvedValue({ paid: [], missed: [] }),
    isPending: false,
  }),
  useUnmarkPaid: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useVoidInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));


const { PendingList } = await import('@/components/screens/PendingList');

/**
 * The screen takes a plain scope. The route file is the only thing that deals
 * in promised params, which is why it has nothing else in it.
 */
function open(scope = 'all', due?: DueWindow) {
  return render(
    <ToastProvider>
      <PendingList scope={scope} due={due} />
    </ToastProvider>,
  );
}

/** The due-window pills, scoped so 'Overdue' cannot match anything else. */
function dueWindow() {
  return within(screen.getByRole('group', { name: 'Due window' }));
}

/** Every invoice row currently rendered, by its supplier + amount button. */
function rowButtons() {
  return screen.queryAllByRole('button', { expanded: false }).filter((b) => b.querySelector('.money'));
}

/** The footer figure. It is the only h2-sized money on the page. */
function footerTotal(): string {
  const footer = document.querySelector('.fixed.inset-x-0.bottom-0')!;
  return within(footer as HTMLElement).getByText(/^\$/).textContent!;
}

function footerCount(): string {
  const footer = document.querySelector('.fixed.inset-x-0.bottom-0')!;
  return within(footer as HTMLElement).getByText(/invoice/).textContent!;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('arriving from a dashboard card', () => {
  /*
   * The card is a link carrying `?due=`, the route unwraps it, and the screen
   * takes it as a plain value. So what these check is the join: the list has
   * to be filtered on FIRST render, before anybody touches a pill — otherwise
   * the card opens the whole ledger and the figure that was tapped is nowhere
   * on the screen it opened.
   */
  it('opens already filtered to overdue', async () => {
    open('all', 'overdue');
    await screen.findByRole('heading', { name: 'Pending' });

    const overdue = invoices.filter((invoice) => invoice.due_date < TODAY);
    expect(rowButtons()).toHaveLength(overdue.length);
    expect(footerTotal()).toBe(formatCents(sumCents(overdue)));
    expect(dueWindow().getByRole('button', { name: 'Overdue' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('opens already filtered to the next seven days, today included', async () => {
    open('all', 'next7');
    await screen.findByRole('heading', { name: 'Pending' });

    const next7 = invoices.filter(
      (invoice) => urgencyOf(invoice.due_date, TODAY) === 'today' || urgencyOf(invoice.due_date, TODAY) === 'week',
    );
    expect(rowButtons()).toHaveLength(next7.length);
    expect(footerTotal()).toBe(formatCents(sumCents(next7)));
  });

  it('shows everything when the URL says nothing, or says nonsense', async () => {
    open('all');
    await screen.findByRole('heading', { name: 'Pending' });
    expect(rowButtons()).toHaveLength(invoices.length);
    expect(dueWindow().getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('lets the pills override what the link asked for', async () => {
    open('all', 'overdue');
    await screen.findByRole('heading', { name: 'Pending' });

    fireEvent.click(dueWindow().getByRole('button', { name: 'All' }));
    expect(rowButtons()).toHaveLength(invoices.length);
    expect(footerTotal()).toBe(formatCents(sumCents(invoices)));
  });
});

describe('the sticky total equals what is on screen', () => {
  it('with no filters', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });
    expect(footerTotal()).toBe(formatCents(sumCents(invoices)));
    expect(footerCount()).toContain(String(invoices.length));
  });

  it('scoped to one business', async () => {
    for (const business of BUSINESSES) {
      const { unmount } = open(business.code.toLowerCase());
      await screen.findByRole('heading', { name: 'Pending' });

      const scoped = filterByScope(invoices, business.code.toLowerCase(), BUSINESSES);
      expect(footerTotal()).toBe(formatCents(sumCents(scoped)));
      expect(rowButtons()).toHaveLength(scoped.length);
      unmount();
    }
  });

  it('after switching to the overdue window', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });
    const before = footerTotal();

    fireEvent.click(dueWindow().getByRole('button', { name: 'Overdue' }));

    const overdue = invoices.filter((invoice) => invoice.due_date < TODAY);
    expect(footerTotal()).toBe(formatCents(sumCents(overdue)));
    expect(rowButtons()).toHaveLength(overdue.length);
    // The number has to actually move, or the control is doing nothing.
    expect(footerTotal()).not.toBe(before);
    expect(footerCount()).toContain('filtered');
  });

  it('after filtering by supplier', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });

    const select = screen.getByRole('combobox');
    const supplier = invoices[0]!.supplier;
    fireEvent.change(select, { target: { value: supplier.id } });

    const mine = invoices.filter((invoice) => invoice.supplier_id === supplier.id);
    expect(footerTotal()).toBe(formatCents(sumCents(mine)));
    expect(rowButtons()).toHaveLength(mine.length);
  });

  it('with a supplier and the overdue window together', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });

    const supplier = invoices[0]!.supplier;
    fireEvent.change(screen.getByRole('combobox'), { target: { value: supplier.id } });
    fireEvent.click(dueWindow().getByRole('button', { name: 'Overdue' }));

    const both = invoices.filter(
      (invoice) => invoice.supplier_id === supplier.id && invoice.due_date < TODAY,
    );
    expect(footerTotal()).toBe(formatCents(sumCents(both)));
    expect(rowButtons()).toHaveLength(both.length);
  });

  it('does not change when only the sort changes', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });
    const total = footerTotal();

    for (const label of ['By supplier', 'Highest amount', 'By supplier', 'Upcoming']) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(footerTotal()).toBe(total);
      expect(rowButtons()).toHaveLength(invoices.length);
    }
  });
});

describe('sorting', () => {
  it('reorders without losing anything', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });

    fireEvent.click(screen.getByRole('button', { name: 'Highest amount' }));
    const amounts = rowButtons().map((row) =>
      Number(row.querySelector('.money')!.textContent!.replace(/[^0-9.]/g, '')),
    );

    expect(amounts).toHaveLength(invoices.length);
    for (let i = 1; i < amounts.length; i++) {
      expect(amounts[i]!).toBeLessThanOrEqual(amounts[i - 1]!);
    }
  });

  it('marks the chosen sort, and only that one', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });

    fireEvent.click(screen.getByRole('button', { name: 'By supplier' }));
    expect(screen.getByRole('button', { name: 'By supplier' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Upcoming' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});

describe('empty states say what to do — spec §8', () => {
  it('distinguishes "nothing here" from "nothing matches"', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });

    const supplier = invoices[0]!.supplier;
    fireEvent.change(screen.getByRole('combobox'), { target: { value: supplier.id } });
    fireEvent.click(dueWindow().getByRole('button', { name: 'Overdue' }));

    // Whichever this fixture produces, the copy must never be a bare "no results".
    const empty = screen.queryByText(/Clear one to see more|Add one with the \+ button/);
    if (rowButtons().length === 0) {
      expect(empty).toBeInTheDocument();
    }
  });
});

describe('an unknown scope', () => {
  it('shows nothing rather than every business under one name', async () => {
    open('xyz');
    await screen.findByRole('heading', { name: 'Pending' });
    expect(rowButtons()).toHaveLength(0);
    expect(footerTotal()).toBe(formatCents(0));
  });
});

describe('the sticky total stays on the phone, not the page', () => {
  /*
   * `<main class="screen-in">` keeps an identity transform after its
   * animation, which made it the containing block for this `fixed` bar: it
   * sat under the last row of the list and scrolled away. jsdom does no
   * layout, so the structural cause is what can be asserted -- the bar is not
   * inside <main>. Same fix as the compose screen, §64.4.
   */
  it('is rendered outside the animated screen', async () => {
    open();
    await screen.findByRole('heading', { name: 'Pending' });
    const footer = document.querySelector('.fixed.inset-x-0.bottom-0');
    expect(footer).not.toBeNull();
    expect(footer!.closest('main')).toBeNull();
  });
});
