import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/components/ui/Toast';
import { BUSINESSES, FIXTURE_TODAY, PROFILES } from '../fixtures/invoices';
import { formatCents } from '@/lib/money';
import { addDays } from '@/lib/date';
import { DEFAULT_TERMS_DAYS } from '@/lib/constants';
import { lineTotalCents, parseQuantityToMilli } from '@/lib/quantity';
import type { Business, Customer, Product, SalesInvoiceLine, SalesInvoiceRow, SalesInvoiceAdjustment } from '@/lib/types';

/**
 * Deli composes an invoice, and prints it.
 *
 * ---------------------------------------------------------------------------
 * What these are actually guarding
 *
 * A number that goes on a piece of paper handed to a customer. Everywhere else
 * in this app a wrong figure is a wrong screen somebody can refresh; here it is
 * a document in somebody else's hands that disagrees with your copy.
 *
 * So: the running total is the sum of the lines rendered beside it, the payload
 * sent is exactly what was typed, the price is COPIED off the product rather
 * than linked to it, and the document prints itself rather than being rebuilt
 * into a second hidden copy that could drift.
 * ---------------------------------------------------------------------------
 */

const deli = BUSINESSES.find((b) => b.code === 'DDL')!;

const CUSTOMERS: Customer[] = [
  {
    id: 'c-1',
    name: 'Harris Farm Markets',
    contact_name: 'Jo',
    contact_phone: '02 9000 0000',
    contact_email: 'jo@example.com',
    notes: null,
    active: true,
  },
];

const PRODUCTS: Product[] = [
  { id: 'p-1', business_id: deli.id, name: 'Momo (pork)', unit: 'box', unit_price_cents: 2_500, active: true },
  { id: 'p-2', business_id: deli.id, name: 'Achar', unit: 'jar', unit_price_cents: 899, active: true },
];

const mocks = vi.hoisted(() => ({
  adjust: vi.fn(),
  unadjust: vi.fn(),
  create: vi.fn(),
  correct: vi.fn(),
  createCustomer: vi.fn(),
  /*
   * The businesses as a knob, because what is printed on an invoice now lives
   * on the business row and the interesting cases are the empty ones. Deli has
   * an address and no bank details in real life; three of the four have
   * neither. A fixed array can only ever render the filled-in case.
   */
  businesses: { current: [] as Business[] },
  /*
   * The customer list as a knob, because adding one has to change it.
   *
   * A fixed array would let the screen create a customer and then show a
   * picker that has never heard of them -- which is not what the real screen
   * does: `optimisticCustomer` puts the row in the cache the picker reads
   * before the write has left the phone. Pointing this at a mutable array is
   * how a test can stand over that.
   */
  customers: { current: [] as Customer[] },
  push: vi.fn(),
  detail: { current: null as unknown },
  /* Named, because "the price list was NOT touched" is an assertion. */
  updateProduct: vi.fn(),
  createProduct: vi.fn(),
  /*
   * Today, as a knob.
   *
   * `useSydneyToday` genuinely returns NULL on the first render -- the server
   * cannot know the phone's date, so it arrives one frame later. Mocking it to
   * a fixed date, as this file used to, makes the first render every real
   * phone performs the one state no test can reach. That is exactly where the
   * screen was throwing.
   */
  today: { current: null as string | null },
  /* A customer's earlier invoices, for a refund to point at. §64. */
  customerSales: { current: [] as unknown[] },
}));

vi.mock('@/lib/queries/session', () => ({
  useCurrentProfile: () => ({ data: PROFILES[0], isLoading: false, isError: false }),
  useProfiles: () => ({ data: PROFILES }),
  useTeam: () => ({ data: PROFILES }),
  useSignOut: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNotifyPreference: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateReminderTime: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/reference', () => ({
  useBusinesses: () => ({ data: mocks.businesses.current }),
  useSuppliers: () => ({ data: [] }),
  useCreateSupplier: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/customers', () => ({
  useCustomers: () => ({ data: mocks.customers.current }),
  useAllCustomers: () => ({ data: mocks.customers.current, isLoading: false, isError: false }),
  useCreateCustomer: () => ({
    mutate: mocks.createCustomer,
    mutateAsync: mocks.createCustomer,
    isPending: false,
  }),
  optimisticCustomer: (id: string, name: string) => ({
    id,
    name,
    contact_name: null,
    contact_phone: null,
    contact_email: null,
    notes: null,
    active: true,
  }),
  useUpdateCustomer: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/products', () => ({
  useProducts: () => ({ data: PRODUCTS, isLoading: false }),
  useAllProducts: () => ({ data: PRODUCTS, isLoading: false }),
  useCreateProduct: () => ({
    mutate: mocks.createProduct,
    mutateAsync: mocks.createProduct,
    isPending: false,
  }),
  useUpdateProduct: () => ({
    mutate: mocks.updateProduct,
    mutateAsync: mocks.updateProduct,
    isPending: false,
  }),
}));

vi.mock('@/lib/queries/sales', () => ({
  useCreateSalesInvoice: () => ({ mutateAsync: mocks.create, mutate: mocks.create, isPending: false }),
  useSalesInvoice: () => ({ data: mocks.detail.current, isLoading: false, isError: false }),
  useOutstandingSales: () => ({ data: [] }),
  useCustomerSales: () => ({ data: mocks.customerSales.current }),
  useMarkReceived: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUnmarkReceived: () => ({ mutateAsync: vi.fn(), isPending: false }),
  /* J5. The document screen carries the adjustment panel, so anything that
     renders it reaches both writes. §53. */
  useAddSalesAdjustment: () => ({ mutateAsync: mocks.adjust, isPending: false }),
  useVoidSalesAdjustment: () => ({ mutateAsync: mocks.unadjust, isPending: false }),
  /* §65: Correct, Void and the edit history. */
  useCorrectSalesInvoice: () => ({ mutateAsync: mocks.correct, mutate: mocks.correct, isPending: false }),
  useVoidSalesInvoice: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useSalesVersions: () => ({ data: [], isLoading: false }),
}));

vi.mock('@/lib/queries/detail', () => ({
  useRecentActivity: () => ({ data: [] }),
  useInvoice: () => ({ data: null, isLoading: false }),
  useInvoiceActivity: () => ({ data: [] }),
  useInvoiceNotes: () => ({ data: [] }),
  useAddNote: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/review', () => ({
  useAwaitingReview: () => ({ data: [], isLoading: false }),
  useReviewNotes: () => ({ data: {} }),
  useApproveInvoices: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useReassignSupplier: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/invoices', () => ({
  useUnpaidInvoices: () => ({ data: [], isLoading: false }),
  useCreateInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  findDuplicates: vi.fn(),
}));

vi.mock('@/lib/queries/payments', () => ({
  useMarkPaid: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUnmarkPaid: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useVoidInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/use-sydney-today', () => ({ useSydneyToday: () => mocks.today.current }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/sales/new',
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
}));

const { ComposeSalesInvoice, CorrectSalesInvoice } = await import(
  '@/components/screens/ComposeSalesInvoice'
);
const { SalesInvoiceDocument } = await import('@/components/screens/SalesInvoiceDocument');

function compose() {
  return render(
    <ToastProvider>
      <ComposeSalesInvoice />
    </ToastProvider>,
  );
}

function document_(id = 'si-1') {
  return render(
    <ToastProvider>
      <SalesInvoiceDocument id={id} />
    </ToastProvider>,
  );
}

/** The sticky footer figure. */
function runningTotal(): string {
  const footer = window.document.querySelector('.fixed.inset-x-0.bottom-0')!;
  return within(footer as HTMLElement).getByText(/^\$/).textContent!;
}

function fillLine(index: number, description: string, quantity: string, price: string) {
  fireEvent.change(screen.getByLabelText(`Description for line ${index}`), {
    target: { value: description },
  });
  fireEvent.change(screen.getByLabelText(`Quantity for line ${index}`), {
    target: { value: quantity },
  });
  fireEvent.change(screen.getByLabelText(`Price for line ${index}`), { target: { value: price } });
}

/*
 * The share stubs do not survive their own test.
 *
 * `Object.defineProperty(navigator, 'share', ...)` is not undone by
 * `vi.clearAllMocks`, so without this the "does not offer Share" test passes
 * or fails depending on whether it ran before or after the ones that install
 * a stub -- an order-dependent failure, which is the worst kind to diagnose
 * because it comes and goes with unrelated edits.
 */
afterEach(() => {
  for (const name of ['share', 'canShare'] as const) {
    if (name in window.navigator) {
      Reflect.deleteProperty(window.navigator, name);
    }
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.create.mockResolvedValue({ id: 'si-1', invoice_number: 'DDL-0001' });
  mocks.detail.current = null;
  mocks.customerSales.current = [];
  mocks.today.current = FIXTURE_TODAY;
  mocks.customers.current = [...CUSTOMERS];
  mocks.businesses.current = BUSINESSES;
  /* What the real mutation does: the row is in the list before the write
     lands, so the picker can point at it. */
  mocks.createCustomer.mockImplementation(async ({ id, name }: { id: string; name: string }) => {
    mocks.customers.current = [
      ...mocks.customers.current,
      {
        id,
        name,
        contact_name: null,
        contact_phone: null,
        contact_email: null,
        notes: null,
        active: true,
      },
    ];
  });
});

describe('the first render, before the date arrives', () => {
  /*
   * ==========================================================================
   * The bug that shipped, and the only test that could have caught it.
   *
   * `useSydneyToday` returns null on the first render by design. The screen
   * folded that into `|| ''` and handed the empty string to `addDays`, which
   * asserts 'YYYY-MM-DD' and throws -- so the compose screen died before
   * painting a pixel and the client saw "This screen didn't load", every time,
   * by every route in.
   *
   * It passed every assertion in this file because this file mocked the date
   * as always-present. A fixture that cannot produce the real first render is
   * a fixture that guarantees this class of bug.
   * ==========================================================================
   */
  it('renders rather than throwing', () => {
    mocks.today.current = null;
    expect(() => compose()).not.toThrow();
    expect(screen.getByRole('heading', { name: 'New invoice' })).toBeInTheDocument();
  });

  it('shows the product list and its steppers while the date is still unknown', () => {
    // The crash was in the due-date presets, above the list. Everything below
    // it was never reached.
    mocks.today.current = null;
    compose();
    expect(screen.getByRole('button', { name: 'One more Momo (pork)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Customer')).toBeInTheDocument();
  });

  it('leaves the date empty rather than inventing one', () => {
    mocks.today.current = null;
    compose();
    expect((screen.getByLabelText('Invoice date') as HTMLInputElement).value).toBe('');
  });

  it('fills it in once it arrives', () => {
    compose();
    expect((screen.getByLabelText('Invoice date') as HTMLInputElement).value).toBe(FIXTURE_TODAY);
  });
});

describe('adding a customer without leaving the invoice', () => {
  /*
   * ==========================================================================
   * Reported, and mine: *"no way to add a customer while composing"*.
   *
   * The old flat sheet has an inline field. This screen never got one, so a
   * new customer standing at the counter meant abandoning a half-built
   * invoice, going to Customers, and starting the lines again. Which is not a
   * missing feature so much as a dead end put in the middle of the one flow
   * this screen exists for.
   * ==========================================================================
   */
  it('offers it even when there are customers already', () => {
    // Not only on an empty list, which is the flat sheet's rule and the wrong
    // one here: the case reported had a customer list and needed one more.
    compose();
    expect(screen.getByRole('button', { name: '+ Add a new customer' })).toBeInTheDocument();
  });

  it('creates one and points the picker at it', async () => {
    compose();
    fireEvent.click(screen.getByRole('button', { name: '+ Add a new customer' }));
    fireEvent.change(screen.getByLabelText('New customer name'), {
      target: { value: 'Bourke St Bakery' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));

    await waitFor(() => expect(mocks.createCustomer).toHaveBeenCalled());
    const created = mocks.createCustomer.mock.calls[0]![0];
    expect(created.name).toBe('Bourke St Bakery');

    // The whole point: you carry on from here, already pointed at them.
    await waitFor(() =>
      expect((screen.getByLabelText('Customer') as HTMLSelectElement).value).toBe(created.id),
    );
  });

  it('saves the invoice against the customer it just made', async () => {
    compose();
    fireEvent.click(screen.getByRole('button', { name: '+ Add a new customer' }));
    fireEvent.change(screen.getByLabelText('New customer name'), {
      target: { value: 'Bourke St Bakery' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    await waitFor(() => expect(mocks.createCustomer).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].customer_id).toBe(
      mocks.createCustomer.mock.calls[0]![0].id,
    );
  });

  it('generates the id on the client, so a replayed write is the same customer', async () => {
    // Notes §1.5. Offline, this write is resumed from a cold start by key; an
    // id decided by the database would make the second attempt a second row.
    compose();
    fireEvent.click(screen.getByRole('button', { name: '+ Add a new customer' }));
    fireEvent.change(screen.getByLabelText('New customer name'), {
      target: { value: 'Bourke St Bakery' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));

    await waitFor(() => expect(mocks.createCustomer).toHaveBeenCalled());
    expect(mocks.createCustomer.mock.calls[0]![0].id).toEqual(expect.any(String));
  });

  it('will not send a blank name', () => {
    compose();
    fireEvent.click(screen.getByRole('button', { name: '+ Add a new customer' }));
    fireEvent.change(screen.getByLabelText('New customer name'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '+ Add' })).toBeDisabled();
  });
});

describe('the due date switch', () => {
  /*
   * ==========================================================================
   * Off by default, and the default is the feature.
   *
   * *"we don't want to issue due dates yet."* Deli invoices before it has
   * agreed terms with anybody, so a due date filled in for it would print a
   * deadline nobody set AND drive every overdue figure off a date that means
   * nothing. Recorded as an absence, not hidden (CATCH_UP_017).
   * ==========================================================================
   */
  it('starts off, with no due date field at all', () => {
    compose();
    expect(screen.getByRole('switch', { name: /due date/i })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.queryByLabelText('Due date')).not.toBeInTheDocument();
  });

  it('sends null for the due date while it is off', async () => {
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].due_date).toBeNull();
    // The invoice date is still sent. Only the deadline is unstated.
    expect(mocks.create.mock.calls[0]![0].invoice_date).toBe(FIXTURE_TODAY);
  });

  it('turning it on defaults to the usual terms, and sends that', async () => {
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    fireEvent.click(screen.getByRole('switch', { name: /due date/i }));

    const expected = addDays(FIXTURE_TODAY, DEFAULT_TERMS_DAYS);
    expect((screen.getByLabelText('Due date') as HTMLInputElement).value).toBe(expected);

    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].due_date).toBe(expected);
  });

  it('turning it back off drops the date rather than keeping it hidden', async () => {
    // The failure this guards against is a stored date the screen has stopped
    // showing: the document would print without it and every overdue figure
    // would still be driven by it.
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    fireEvent.click(screen.getByRole('switch', { name: /due date/i }));
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('switch', { name: /due date/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].due_date).toBeNull();
  });

  it('does not offer a second + on top of Save & print', () => {
    // A floating button offering to start another invoice, sitting on the
    // button that finishes this one. Reported with a photograph.
    compose();
    expect(screen.queryByRole('button', { name: 'Add invoice' })).not.toBeInTheDocument();
  });

  it('falls back to today when the date field is cleared, and still saves', async () => {
    /*
     * A date input hands back '' when it is emptied, and '' is what threw.
     * Now it is null, and null falls through to today -- an invoice always has
     * a date, so reverting to today beats both a dateless row and a dead
     * screen. Asserted because the guard in `save()` must never be the thing
     * somebody meets by clearing a field.
     */
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    fireEvent.change(screen.getByLabelText('Invoice date'), { target: { value: '' } });

    expect((screen.getByLabelText('Invoice date') as HTMLInputElement).value).toBe(FIXTURE_TODAY);

    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].invoice_date).toBe(FIXTURE_TODAY);
  });
});

describe('the running total', () => {
  it('is the sum of the lines beside it', () => {
    compose();
    fillLine(1, 'Momo (pork)', '3', '25.00');
    expect(runningTotal()).toBe(formatCents(7_500));

    fireEvent.click(screen.getByRole('button', { name: '+ Add another line' }));
    fillLine(2, 'Achar', '2', '8.99');
    expect(runningTotal()).toBe(formatCents(7_500 + 1_798));
  });

  it('agrees with lineTotalCents on a fractional quantity', () => {
    compose();
    fillLine(1, 'Sausage', '1.5', '12.40');
    const expected = lineTotalCents(parseQuantityToMilli('1.5')!, 1_240)!;
    expect(runningTotal()).toBe(formatCents(expected));
  });

  it('ignores a half-typed line rather than counting it as nothing', () => {
    // A row somebody is still working on is not a line worth zero. Counting it
    // would make the total flicker downward as they type.
    compose();
    fillLine(1, 'Momo (pork)', '3', '25.00');
    fireEvent.click(screen.getByRole('button', { name: '+ Add another line' }));
    fireEvent.change(screen.getByLabelText('Description for line 2'), { target: { value: 'Ach' } });

    expect(runningTotal()).toBe(formatCents(7_500));
    // Split across text nodes by the plural, so read the footer itself.
    const footer = window.document.querySelector('.fixed.inset-x-0.bottom-0')!;
    expect(footer.textContent).toContain('1 line');
  });

  it('is zero, not NaN, before anything is typed', () => {
    compose();
    expect(runningTotal()).toBe(formatCents(0));
  });
});

describe('the product list', () => {
  /*
   * The body of the compose screen, and the thing that was reported broken.
   *
   * Quantity is the ONLY state a row has: a product with a quantity is on the
   * invoice, a product on zero is not. These tests are written against that
   * single fact deliberately, because the version before this one carried a
   * separate row-exists flag and a quantity that could disagree with it.
   */
  it('puts a product on the invoice with one tap, and takes it off again', () => {
    compose();
    expect(runningTotal()).toBe(formatCents(0));

    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    expect(runningTotal()).toBe(formatCents(2_500));
    expect((screen.getByLabelText('Quantity of Momo (pork)') as HTMLInputElement).value).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    expect(runningTotal()).toBe(formatCents(5_000));

    fireEvent.click(screen.getByRole('button', { name: 'Take Momo (pork) off this invoice' }));
    expect(runningTotal()).toBe(formatCents(0));
  });

  it('steps a fractional quantity without drifting', () => {
    // The reason lib/quantity.ts exists. Stepping the string would give
    // 2.5000000000000004 and a line that does not add up on paper.
    compose();
    fireEvent.change(screen.getByLabelText('Quantity of Momo (pork)'), {
      target: { value: '1.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));

    expect((screen.getByLabelText('Quantity of Momo (pork)') as HTMLInputElement).value).toBe(
      '2.5',
    );
    expect(runningTotal()).toBe(formatCents(lineTotalCents(2_500, 2_500)!));
  });

  it('will not go below nothing', () => {
    // A line sitting at zero would print as a row charging nothing, so
    // stepping down through zero takes the row off rather than parking it.
    compose();
    fireEvent.click(screen.getByRole('button', { name: 'One more Achar' }));
    fireEvent.click(screen.getByRole('button', { name: 'One less Achar' }));

    expect(runningTotal()).toBe(formatCents(0));
    expect((screen.getByLabelText('Quantity of Achar') as HTMLInputElement).value).toBe('0');
    expect(
      screen.queryByRole('button', { name: 'Take Achar off this invoice' }),
    ).not.toBeInTheDocument();
  });

  it('sends the copied price, not a reference to the product', async () => {
    /*
     * The whole design of the line table. A price looked up at print time
     * means an invoice already handed over reprints at next month's price —
     * a piece of paper that stops agreeing with your copy of it.
     */
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.change(screen.getByLabelText('Quantity of Momo (pork)'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    const input = mocks.create.mock.calls[0]![0];
    expect(input.lines).toHaveLength(1);
    expect(input.lines[0]).toMatchObject({
      product_id: 'p-1',
      description: 'Momo (pork)',
      unit: 'box',
      quantity_milli: 2_000,
      unit_price_cents: 2_500,
    });
  });

  it('charges the price typed on the line, and leaves the price list alone', async () => {
    /*
     * The pencil opens two prices that reach different distances. This one is
     * "on this invoice" and must not touch the list — a price list quietly
     * rewritten by somebody fixing one docket is the kind of thing nobody
     * notices for a month.
     */
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'One more Momo (pork)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Momo (pork)' }));
    fireEvent.change(screen.getByLabelText('Price of Momo (pork) on this invoice'), {
      target: { value: '20.00' },
    });

    expect(runningTotal()).toBe(formatCents(2_000));
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].lines[0].unit_price_cents).toBe(2_000);
    expect(mocks.updateProduct).not.toHaveBeenCalled();
  });

  it('carries a customer chosen before the screen opened', () => {
    // "New invoice for THIS customer" has to actually be for that customer.
    render(
      <ToastProvider>
        <ComposeSalesInvoice customerId="c-1" />
      </ToastProvider>,
    );
    expect((screen.getByLabelText('Customer') as HTMLSelectElement).value).toBe('c-1');
  });
});

describe('saving', () => {
  it('refuses without a customer, and writes nothing', async () => {
    compose();
    fillLine(1, 'Momo', '1', '25.00');
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/who this invoice is for/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('refuses with no complete line, and writes nothing', async () => {
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/at least one line/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('lets the database number it', async () => {
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fillLine(1, 'Momo', '1', '25.00');
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    // Null, so `set_sales_invoice_number` stamps DDL-0001 race-free. A number
    // invented here is a number two people composing at once could both pick.
    expect(mocks.create.mock.calls[0]![0].invoice_number).toBeNull();
  });

  it('goes to the document once it has one', async () => {
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    fillLine(1, 'Momo', '1', '25.00');
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.push.mock.calls[0]![0]).toMatch(/\/sales\/.+\/print$/);
  });
});

describe('the printed document', () => {
  const LINES: SalesInvoiceLine[] = [
    {
      id: 'l-1',
      sales_invoice_id: 'si-1',
      position: 0,
      product_id: 'p-1',
      description: 'Momo (pork)',
      unit: 'box',
      quantity_milli: 3_000,
      unit_price_cents: 2_500,
      line_total_cents: 7_500,
    },
    {
      id: 'l-2',
      sales_invoice_id: 'si-1',
      position: 1,
      product_id: 'p-2',
      description: 'Achar',
      unit: 'jar',
      quantity_milli: 1_500,
      unit_price_cents: 899,
      line_total_cents: 1_349,
    },
  ];

  const INVOICE: SalesInvoiceRow = {
    id: 'si-1',
    business_id: deli.id,
    customer_id: 'c-1',
    invoice_number: 'DDL-0001',
    invoice_date: '2026-09-05',
    due_date: '2026-09-19',
    amount_cents: 8_849,
    status: 'outstanding',
    received_at: null,
    received_by: null,
    payment_ref: null,
    void_reason: null,
    voided_at: null, voided_by: null, replaced_by: null, revision: 1,
    note: null,
    created_by: PROFILES[0]!.id,
    created_at: '2026-09-05T00:00:00Z',
    updated_at: '2026-09-05T00:00:00Z',
    customer: { id: 'c-1', name: 'Harris Farm Markets' },
    adjustments: [],
  };

  beforeEach(() => {
    mocks.detail.current = { invoice: INVOICE, lines: LINES };
  });

  function adjustment(over: Partial<SalesInvoiceAdjustment> = {}): SalesInvoiceAdjustment {
    return {
      id: 'adj-1',
      sales_invoice_id: 'si-1',
      kind: 'discount',
      amount_cents: 4_000,
      reason: 'short delivery',
      created_by: PROFILES[1]!.id,
      created_at: '2026-09-01T02:00:00.000Z',
      voided_at: null,
      voided_by: null,
      void_reason: null,
      ...over,
    };
  }

  it('offers no + on a screen that is one document', () => {
    /*
     * Reported from a phone: it sat on top of the TOTAL DUE figure.
     *
     * Covering the total was the visible half. The other half is worse --
     * `/sales/[id]` does not match `sellsAsWell`, so the button opened the
     * SUPPLIER invoice sheet. A `+` on one of Deli's own issued invoices was
     * offering to log a bill from a supplier: §17's two ledgers crossed.
     *
     * jsdom does no layout so it can never see the overlap; the absent
     * control is the structural fact underneath it, and that it CAN see.
     */
    document_();
    expect(screen.queryByRole('button', { name: 'Add invoice' })).not.toBeInTheDocument();
  });

  it('prints more than one adjustment, each with its own reason', () => {
    /*
     * Asked directly: "could we add more than one discount or refund". There
     * is no limit but the invoice total -- `add_sales_adjustment` refuses only
     * what would take it below nothing -- and each is its own row, so each
     * carries its own reason onto the paper.
     */
    mocks.detail.current = {
      invoice: {
        ...INVOICE,
        adjustments: [
          adjustment(),
          adjustment({
            id: 'adj-2',
            kind: 'refund',
            amount_cents: 1_250,
            reason: 'two jars broken in transit',
          }),
        ],
      },
      lines: LINES,
    };
    document_();

    /* Scoped to the <article>, which is the printable document. Each reason
       also appears in the panel beneath it -- that panel is the machinery for
       changing them and is deliberately outside the paper (§53). */
    const paper = within(globalThis.document.querySelector('article')!);
    expect(paper.getByText(/short delivery/)).toBeInTheDocument();
    expect(paper.getByText(/two jars broken in transit/)).toBeInTheDocument();
    expect(paper.getByText('−$40.00')).toBeInTheDocument();
    expect(paper.getByText('−$12.50')).toBeInTheDocument();
    expect(paper.getByText('Total due')).toBeInTheDocument();
  });

  it('says only Total when nothing has come off', () => {
    // A "less $0.00" row on every invoice Deli has ever issued would be a
    // feature announcing itself on documents that do not use it.
    document_();
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.queryByText('Total due')).not.toBeInTheDocument();
    expect(screen.queryByText('Invoiced')).not.toBeInTheDocument();
  });

  it('keeps a voided adjustment off the paper', () => {
    // An invoice quoting a discount that was taken back is worse than one
    // that never mentioned it.
    mocks.detail.current = {
      invoice: {
        ...INVOICE,
        adjustments: [
          adjustment({ voided_at: '2026-09-02T00:00:00.000Z', voided_by: PROFILES[0]!.id }),
        ],
      },
      lines: LINES,
    };
    document_();

    const paper = within(globalThis.document.querySelector('article')!);
    expect(paper.queryByText(/short delivery/)).not.toBeInTheDocument();
    expect(paper.queryByText('Total due')).not.toBeInTheDocument();
  });

  it('shows every line, in the order the database stored them', () => {
    document_();
    const rows = window.document.querySelectorAll('.print-sheet tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Momo (pork)');
    expect(rows[1]!.textContent).toContain('Achar');
  });

  it('shows a quantity as a quantity, not padded like money', () => {
    document_();
    // "1.5 jar", never "1.500". Money always shows two places; a quantity
    // shows what it is, or it claims a precision the docket did not.
    expect(screen.getByText('1.5 jar')).toBeInTheDocument();
    expect(screen.getByText('3 box')).toBeInTheDocument();
  });

  it('totals what the lines add up to', () => {
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    expect(sheet.getByText(formatCents(7_500 + 1_349))).toBeInTheDocument();
    expect(INVOICE.amount_cents).toBe(7_500 + 1_349);
  });

  it('carries the number, both dates and who it is for', () => {
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    expect(sheet.getByText('DDL-0001')).toBeInTheDocument();
    expect(sheet.getByText('Harris Farm Markets')).toBeInTheDocument();
    expect(sheet.getByText(/5 Sep 2026/)).toBeInTheDocument();
    expect(sheet.getByText(/19 Sep 2026/)).toBeInTheDocument();
  });

  it('is one document, not a screen copy and a print copy', () => {
    // Two copies of one invoice in a file drift, and the one that drifts is
    // the one nobody looks at on screen. There is exactly one .print-sheet.
    document_();
    expect(window.document.querySelectorAll('.print-sheet')).toHaveLength(1);
  });

  /* ---------------------------------------------------------------- *
     Download, Share, Print. J3, ARCHITECTURE §48.2.
   * ---------------------------------------------------------------- */

  it('always offers Download, and always offers Print', () => {
    // Download is the stated main goal and the fallback everywhere Share is
    // missing -- desktop browsers, older iOS. Print is unchanged.
    document_();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
  });

  it('does not offer Share on a browser that cannot take a file', () => {
    /*
     * `navigator.share` exists on browsers that cannot accept files, and
     * `canShare` exists separately from both. A button offered on the
     * strength of the first two throws when it is pressed, which is notes §6
     * in its most annoying form -- so the question asked is the only one that
     * answers it, `canShare({ files })`, and the button is ABSENT rather than
     * disabled.
     */
    document_();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('offers Share where the phone can take one, and says what it does', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(window.navigator, 'canShare', {
      value: () => true,
      configurable: true,
    });

    document_();
    const button = await screen.findByRole('button', { name: 'Share' });
    // The client asked for a Mail button that opens Gmail with the invoice
    // attached. A web page cannot attach a file to a mail client -- `mailto:`
    // carries a subject and a body and nothing else. This is the thing that
    // does what he described, so the screen says so in his terms.
    expect(screen.getByText(/pick Gmail/)).toBeInTheDocument();

    fireEvent.click(button);
    await waitFor(() => expect(share).toHaveBeenCalled());

    const shared = share.mock.calls[0]![0];
    expect(shared.files).toHaveLength(1);
    expect(shared.files[0].name).toBe('DDL-0001.pdf');
    expect(shared.files[0].type).toBe('application/pdf');

    /* The message goes with it. Gmail puts `text` in the body. §48.6. */
    expect(shared.text).toContain('Dear customer,');
    expect(shared.text).toContain('delivery.');
  });

  it('shows the message before it goes, rather than after', () => {
    /*
     * A message written by the app and sent under Deli's name is one they
     * should have read once. It opens in Gmail with a cursor in it, so it is a
     * starting point rather than a send -- but finding that out in the share
     * sheet is finding out too late.
     *
     * Only where Share exists, because nothing else carries it.
     */
    Object.defineProperty(window.navigator, 'share', { value: vi.fn(), configurable: true });
    Object.defineProperty(window.navigator, 'canShare', { value: () => true, configurable: true });

    document_();
    expect(screen.getByText(/Dear customer,/)).toBeInTheDocument();
    expect(screen.getByText(/change it in Gmail/)).toBeInTheDocument();
  });

  it('does not show a message on a browser that cannot send one', () => {
    document_();
    expect(screen.queryByText(/Dear customer,/)).not.toBeInTheDocument();
  });

  it('says nothing at all when somebody backs out of the share sheet', async () => {
    /*
     * `AbortError` is what a share sheet returns when somebody opens it and
     * changes their mind, which is an ordinary thing to do. A toast saying
     * "couldn't share that" every time would teach them to ignore the one
     * that means it.
     */
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    Object.defineProperty(window.navigator, 'share', {
      value: vi.fn().mockRejectedValue(abort),
      configurable: true,
    });
    Object.defineProperty(window.navigator, 'canShare', {
      value: () => true,
      configurable: true,
    });

    document_();
    fireEvent.click(await screen.findByRole('button', { name: 'Share' }));

    await waitFor(() => expect(window.navigator.share).toHaveBeenCalled());
    expect(screen.queryByText(/Couldn/)).not.toBeInTheDocument();
  });

  it('warns when a character could not survive the PDF font', async () => {
    /*
     * The limitation stated out loud rather than hidden. The standard-14
     * fonts are drawn through WinAnsiEncoding, so Devanagari becomes question
     * marks -- and a customer receiving a document with their name spelled in
     * punctuation is worse than being told beforehand. Print is unaffected,
     * and the message says so, because that is the way out.
     */
    mocks.customers.current = [{ ...CUSTOMERS[0]!, name: 'नमस्ते Grocers' }];
    mocks.detail.current = {
      invoice: { ...INVOICE, customer: { id: 'c-1', name: 'नमस्ते Grocers' } },
      lines: LINES,
    };

    document_();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    await waitFor(() =>
      expect(screen.getByText(/aren.t in the PDF.s font/)).toBeInTheDocument(),
    );
  });

  it('marks the chrome as chrome so the stylesheet can take it away', () => {
    document_();
    const printButton = screen.getByRole('button', { name: 'Print' });
    expect(printButton.closest('.no-print')).not.toBeNull();
  });

  it('marks the app header too', () => {
    /*
     * Found in a browser and not by any assertion, because the rule only
     * exists on paper: the print stylesheet first targeted
     * `header[data-app-header]`, which matches nothing here, so the hamburger
     * and the icons printed across the top of every invoice.
     *
     * The class is on the element now rather than a selector guessing at it,
     * and this is what stops that quietly coming back.
     */
    document_();
    const header = window.document.querySelector('header');
    expect(header).not.toBeNull();
    expect(header!.className).toContain('no-print');
  });

  it('says so rather than printing an empty table for an invoice with no lines', () => {
    mocks.detail.current = { invoice: INVOICE, lines: [] };
    document_();
    expect(screen.getByText('Recorded without a breakdown')).toBeInTheDocument();
    expect(
      within(window.document.querySelector('.print-sheet') as HTMLElement).getAllByText(
        formatCents(INVOICE.amount_cents),
      ).length,
    ).toBeGreaterThan(0);
  });

  /* ---------------------------------------------------------------- *
     What J2 put on the paper. CATCH_UP_020, ARCHITECTURE §47.
   * ---------------------------------------------------------------- */

  it('prints who sent it, exactly as it was typed', () => {
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    // One node holding all three lines, not three nodes: the column is free
    // text and `white-space: pre-line` is what renders it. Split into
    // paragraphs here, this test would pass while the document printed the
    // address as one run-on line.
    expect(sheet.getByText(/12 Marsden St/)).toHaveTextContent(
      /12 Marsden St.*9000 1234.*orders@delidelights/s,
    );
  });

  it('prints how to pay', () => {
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    expect(sheet.getByText('Payment')).toBeInTheDocument();
    expect(sheet.getByText(/BSB 062-000/)).toBeInTheDocument();
  });

  it('leaves no empty heading behind when a business has set neither', () => {
    /*
     * CATCH_UP_017's rule, applied to two more blocks: a heading with nothing
     * under it reads as something that failed to load. Every business except
     * Deli is in exactly this state today, and will be until somebody types
     * something, so it is the state the feature ships in.
     */
    mocks.detail.current = {
      invoice: { ...INVOICE, business_id: 'b-gmh' },
      lines: LINES,
    };
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    expect(sheet.queryByText('Payment')).not.toBeInTheDocument();
    expect(sheet.queryByText(/12 Marsden St/)).not.toBeInTheDocument();
    // The document still renders. An absent block is not an absent invoice.
    expect(sheet.getByText('DDL-0001')).toBeInTheDocument();
  });

  it('prints the contact block with no bank details under it', () => {
    /*
     * ==================================================================
     * The state the app is actually in, and the one nothing rendered.
     *
     * The client has Deli's address and does not have their bank details:
     * *"I won't add the banking details, cause I don't have it."* So the live
     * document has one block set and the other null -- and the two tests
     * either side of this one cover both-set and neither-set, which is the
     * §39.8 failure exactly: a fixture that cannot produce a real state
     * guarantees bugs in it. The compose screen threw on every open for a
     * whole round for this reason.
     *
     * Nothing clever is asserted. The point is that this arrangement renders
     * at all, and that the Payment heading does not survive its own contents
     * being absent.
     * ==================================================================
     */
    mocks.businesses.current = BUSINESSES.map((entry) =>
      entry.code === 'DDL' ? { ...entry, bank_details: null } : entry,
    );
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);

    expect(sheet.getByText(/12 Marsden St/)).toBeInTheDocument();
    expect(sheet.queryByText('Payment')).not.toBeInTheDocument();
    // The pen still has somewhere to go: the signature block is not behind
    // the payment block, and somebody still signs for the delivery.
    expect(sheet.getAllByText('Signature').length).toBeGreaterThan(0);
  });

  it('leaves one line to put a pen on, beside the payment block', () => {
    /*
     * *"Only one signature line is plenty, parallel to the payment option."*
     * The screen and the PDF have to agree about this or they have started to
     * drift, which is the thing §48.1 is holding at bay -- so both are
     * asserted, here and in pdf.test.ts.
     */
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    expect(sheet.getByText('Signature')).toBeInTheDocument();
    expect(sheet.queryByText('Received by')).not.toBeInTheDocument();

    // One row, not two stacked sections.
    const signature = sheet.getByText('Signature').closest('section');
    expect(within(signature as HTMLElement).getByText('Payment')).toBeInTheDocument();
  });

  it('does not repeat the customer’s own details back at them', () => {
    document_();
    const sheet = within(window.document.querySelector('.print-sheet') as HTMLElement);
    expect(sheet.getByText('Harris Farm Markets')).toBeInTheDocument();
    expect(sheet.queryByText('jo@example.com')).not.toBeInTheDocument();
  });

  it('marks the ruled blocks so the print stylesheet can keep their lines', () => {
    /*
     * The structural half of a fact only paper can show. A browser drops
     * borders it decides are decoration, and on the signature block the line
     * IS the feature -- dropped, there is nothing there at all. jsdom does no
     * layout and cannot see that, so what is asserted is the hook the
     * stylesheet needs, and the browser check is the other half (HANDOFF §5).
     */
    document_();
    const sheet = window.document.querySelector('.print-sheet') as HTMLElement;
    // One block now, not two: payment and the signature line share a row.
    expect(sheet.querySelectorAll('.print-rule').length).toBe(1);
  });

  it('reads the details live, so a reprint is never out of date', () => {
    /*
     * §47.1, and the one decision in J2 worth knowing about. ARCHITECTURE
     * §44.3 planned to freeze these onto each invoice the way a line price is
     * frozen. A price is a term that was agreed; a bank account is a routing
     * instruction, and a frozen one would hand somebody an unpaid invoice
     * naming an account that has closed.
     *
     * The structural proof is that nothing on the invoice carries them: if a
     * snapshot is ever added, this test is what will say so.
     */
    expect(Object.keys(INVOICE)).not.toContain('issuer');
    expect(Object.keys(INVOICE)).not.toContain('bank_details');
  });

  it('renders nothing broken — notes §6', () => {
    const { container } = document_();
    const text = container.textContent ?? '';
    for (const token of ['undefined', 'NaN', '[object Object]', 'Invalid Date']) {
      expect(text).not.toContain(token);
    }
  });
});

describe('a discount or refund, on the page where the lines are', () => {
  /*
   * §64. Reported: "I cant find a way to apply discount." It existed only on
   * the issued invoice's page. These stand over the version on the compose
   * screen: the footer moves with it, and what is SENT is exactly what the
   * cards showed -- the printed invoice is built from what was sent.
   */
  function withMomoAndAchar() {
    compose();
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'c-1' } });
    // Two Momo at $25.00 and one Achar at $8.99: $58.99.
    fireEvent.click(screen.getByLabelText('One more Momo (pork)'));
    fireEvent.click(screen.getByLabelText('One more Momo (pork)'));
    fireEvent.click(screen.getByLabelText('One more Achar'));
  }

  function save() {
    fireEvent.click(screen.getByRole('button', { name: 'Save & print' }));
  }

  it('is offered under the lines, and adds nothing until asked', () => {
    withMomoAndAchar();
    expect(screen.getByRole('heading', { name: 'Discount or refund' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Discount' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Refund or credit' })).toBeInTheDocument();
    expect(runningTotal()).toBe(formatCents(5_899));
  });

  it('takes a percentage off the whole bill, and the footer follows', async () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Discount' }));
    fireEvent.change(screen.getByLabelText('Discount 1 percentage'), { target: { value: '10' } });

    // 10% of $58.99 is $5.899, which rounds to $5.90.
    expect(screen.getByText('−$5.90')).toBeInTheDocument();
    expect(runningTotal()).toBe(formatCents(5_309));

    save();
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    const sent = mocks.create.mock.calls[0]![0];
    expect(sent.adjustments).toEqual([
      expect.objectContaining({ kind: 'discount', amount_cents: 590, reason: '10% off the whole bill' }),
    ]);
    // Generated here, so a replayed write is the same row.
    expect(sent.adjustments[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('takes dollars off only the line ticked, and names it', async () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Discount' }));
    fireEvent.click(screen.getByRole('button', { name: '$ off' }));
    fireEvent.change(screen.getByLabelText('Discount 1 amount'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Selected items' }));

    // Nothing ticked yet, so it says what it needs rather than guessing.
    expect(screen.getByText('Tick the items this discount is for.')).toBeInTheDocument();
    expect(runningTotal()).toBe(formatCents(5_899));

    fireEvent.click(screen.getByLabelText('Discount 1 on Achar'));
    expect(runningTotal()).toBe(formatCents(5_699));

    save();
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].adjustments).toEqual([
      expect.objectContaining({ kind: 'discount', amount_cents: 200, reason: 'on Achar' }),
    ]);
  });

  it('does not carry a figure from % to $, which would change what is given away', () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Discount' }));
    fireEvent.change(screen.getByLabelText('Discount 1 percentage'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '$ off' }));
    expect(screen.getByLabelText('Discount 1 amount')).toHaveValue('');
  });

  it('takes a refund off, described as typed', async () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Refund or credit' }));
    fireEvent.change(screen.getByLabelText('What refund 1 is for'), {
      target: { value: 'Credit for a short delivery' },
    });
    fireEvent.change(screen.getByLabelText('Amount of refund 1'), { target: { value: '8.99' } });
    expect(runningTotal()).toBe(formatCents(5_000));

    save();
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].adjustments).toEqual([
      expect.objectContaining({
        kind: 'refund',
        amount_cents: 899,
        reason: 'Credit for a short delivery',
      }),
    ]);
  });

  it("offers the customer's recent invoice numbers to refund against", () => {
    mocks.customerSales.current = [
      { invoice_number: 'DDL-0011', invoice_date: '2026-11-01', status: 'unpaid' },
      { invoice_number: 'DDL-0012', invoice_date: '2026-11-20', status: 'paid' },
      { invoice_number: 'DDL-0009', invoice_date: '2026-10-01', status: 'void' },
    ];
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Refund or credit' }));

    const chips = screen.getAllByRole('button', { name: /^For DDL-/ }).map((chip) => chip.textContent);
    // Newest first, and never a voided one.
    expect(chips).toEqual(['For DDL-0012', 'For DDL-0011']);

    fireEvent.click(screen.getByRole('button', { name: 'For DDL-0012' }));
    expect(screen.getByLabelText('What refund 1 is for')).toHaveValue('Refund for DDL-0012');
  });

  it('refuses to save with an unfinished card, and writes nothing', async () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Discount' }));
    save();

    expect(await screen.findByRole('alert')).toHaveTextContent(/Or remove it if it isn’t needed/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('refuses to take off more than the invoice, and writes nothing', async () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Refund or credit' }));
    fireEvent.change(screen.getByLabelText('What refund 1 is for'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Amount of refund 1'), { target: { value: '100' } });

    // The footer never shows a minus total.
    expect(runningTotal()).toBe(formatCents(0));

    save();
    expect(await screen.findByRole('alert')).toHaveTextContent(/more than the invoice/);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('sends no adjustments at all when there are none', async () => {
    withMomoAndAchar();
    fireEvent.click(screen.getByRole('button', { name: '+ Discount' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    save();

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0]![0].adjustments).toEqual([]);
  });
});

describe('the running total stays on the phone, not the page', () => {
  /*
   * `<main class="screen-in">` keeps an identity transform after its
   * animation, which makes it the containing block for anything `fixed`
   * inside it -- so a bar written inside the screen was pinned to the bottom
   * of the PAGE, 1,100px below the fold on a five-product invoice. jsdom does
   * no layout, so the visual fact cannot be asserted here; the structural
   * one can, and it is the cause: the bar must not be inside <main>. §64.
   */
  it('is rendered outside the animated screen', () => {
    compose();
    const footer = window.document.querySelector('.fixed.inset-x-0.bottom-0');
    expect(footer).not.toBeNull();
    expect(footer!.closest('main')).toBeNull();
    expect(within(footer as HTMLElement).getByRole('button', { name: 'Save & print' })).toBeInTheDocument();
  });
});

describe('correcting an issued invoice — §65', () => {
  /*
   * *"void + new copy, but, it shouldn't be cluttery. it replaces the old one
   * and will show this new one whenever looked up."* The compose screen,
   * pre-filled from the version being corrected; saving sends a correction
   * keyed on that version, and the database keeps the number.
   */
  const ORIGINAL: SalesInvoiceRow = {
    id: 'si-old',
    business_id: deli.id,
    customer_id: 'c-1',
    invoice_number: 'DDL-0004',
    invoice_date: '2026-09-07',
    due_date: null,
    amount_cents: 8_849,
    status: 'outstanding',
    received_at: null,
    received_by: null,
    payment_ref: null,
    void_reason: null,
    voided_at: null, voided_by: null, replaced_by: null, revision: 1,
    note: 'Back dock',
    created_by: PROFILES[0]!.id,
    created_at: '2026-09-07T00:00:00Z',
    updated_at: '2026-09-07T00:00:00Z',
    customer: { id: 'c-1', name: 'Harris Farm Markets' },
    adjustments: [
      {
        id: 'adj-1', sales_invoice_id: 'si-old', kind: 'discount', amount_cents: 750,
        reason: '10% off Momo (pork)', created_by: PROFILES[0]!.id,
        created_at: '2026-09-07T00:00:00Z', voided_at: null, voided_by: null, void_reason: null,
      },
    ],
  };
  const LINES: SalesInvoiceLine[] = [
    { id: 'l-1', sales_invoice_id: 'si-old', position: 0, product_id: 'p-1', description: 'Momo (pork)',
      unit: 'box', quantity_milli: 3_000, unit_price_cents: 2_500, line_total_cents: 7_500 },
    // A product since removed from the price list: must not vanish.
    { id: 'l-2', sales_invoice_id: 'si-old', position: 1, product_id: 'p-gone', description: 'Chutney',
      unit: 'jar', quantity_milli: 1_500, unit_price_cents: 899, line_total_cents: 1_349 },
  ];

  function correct() {
    return render(
      <ToastProvider>
        <CorrectSalesInvoice id="si-old" />
      </ToastProvider>,
    );
  }

  beforeEach(() => {
    mocks.detail.current = { invoice: ORIGINAL, lines: LINES };
    mocks.correct.mockResolvedValue({ id: 'si-new', invoice_number: 'DDL-0004' });
  });

  it('says what it is doing, and does not offer another customer', () => {
    correct();
    expect(screen.getByRole('heading', { name: 'Correct #DDL-0004' })).toBeInTheDocument();
    expect(screen.getByText(/replaces it under the same number/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Customer')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add a new customer' })).not.toBeInTheDocument();
  });

  it('starts from the original: its lines, its note, its discount', () => {
    correct();
    // The product line is back on its product, at the original quantity.
    expect(screen.getByLabelText('Quantity of Momo (pork)')).toHaveValue('3');
    // The line whose product is gone comes back as an Other line, not lost.
    expect(screen.getByLabelText('Description for line 1')).toHaveValue('Chutney');
    expect(screen.getByLabelText('Price for line 1')).toHaveValue('8.99');
    expect(screen.getByDisplayValue('Back dock')).toBeInTheDocument();
    // The discount, carried at its amount with its reason, and removable.
    expect(screen.getByText(/From the original · discount/)).toBeInTheDocument();
    expect(screen.getByLabelText('What refund 1 is for')).toHaveValue('10% off Momo (pork)');
    // $88.49 less $7.50.
    expect(runningTotal()).toBe(formatCents(8_099));
  });

  it('saves a correction of that version, carrying the discount as a discount', async () => {
    correct();
    fireEvent.change(screen.getByLabelText('Quantity of Momo (pork)'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));

    await waitFor(() => expect(mocks.correct).toHaveBeenCalled());
    expect(mocks.create).not.toHaveBeenCalled();
    const sent = mocks.correct.mock.calls[0]![0];
    expect(sent.replacesId).toBe('si-old');
    expect(sent.customer_id).toBe('c-1');
    expect(sent.invoice_date).toBe('2026-09-07');
    expect(sent.lines).toEqual([
      expect.objectContaining({ product_id: 'p-1', quantity_milli: 2_000, unit_price_cents: 2_500 }),
      expect.objectContaining({ product_id: null, description: 'Chutney', quantity_milli: 1_500 }),
    ]);
    expect(sent.adjustments).toEqual([
      expect.objectContaining({ kind: 'discount', amount_cents: 750, reason: '10% off Momo (pork)' }),
    ]);
    // A NEW id for the new version: the old one is what it replaces.
    expect(sent.id).not.toBe('si-old');
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/sales/${sent.id}/print`));
  });

  it('refuses a version that has already been replaced', () => {
    mocks.detail.current = {
      invoice: { ...ORIGINAL, status: 'void', replaced_by: 'si-new', void_reason: 'Replaced' },
      lines: LINES,
    };
    correct();
    expect(screen.getByText(/already been corrected/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save correction' })).not.toBeInTheDocument();
  });

  it('refuses a received one: the owner undoes that first', () => {
    mocks.detail.current = {
      invoice: { ...ORIGINAL, status: 'received', received_at: '2026-09-08T00:00:00Z', received_by: 'x' },
      lines: LINES,
    };
    correct();
    expect(screen.getByText(/Undo that first|undo that first/)).toBeInTheDocument();
  });
});

describe('the paper says which version it is — §65', () => {
  const BASE: SalesInvoiceRow = {
    id: 'si-1', business_id: deli.id, customer_id: 'c-1', invoice_number: 'DDL-0004',
    invoice_date: '2026-09-07', due_date: null, amount_cents: 2_500, status: 'outstanding',
    received_at: null, received_by: null, payment_ref: null, void_reason: null,
    voided_at: null, voided_by: null, replaced_by: null, revision: 1, note: null,
    created_by: PROFILES[0]!.id, created_at: '2026-09-07T00:00:00Z', updated_at: '2026-09-07T00:00:00Z',
    customer: { id: 'c-1', name: 'Harris Farm Markets' }, adjustments: [],
  };

  it('marks a corrected invoice as revised', () => {
    mocks.detail.current = { invoice: { ...BASE, revision: 2 }, lines: [] };
    document_();
    expect(screen.getByText('Revised · version 2')).toBeInTheDocument();
  });

  it('stamps a replaced version VOID and points at the current one', () => {
    mocks.detail.current = {
      invoice: { ...BASE, status: 'void', void_reason: 'Replaced by a corrected version', replaced_by: 'si-2' },
      lines: [],
    };
    document_();
    expect(screen.getByText('Void')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the current one' })).toHaveAttribute(
      'href',
      '/sales/si-2/print',
    );
  });
});
