import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync, writeFileSync } from 'node:fs';
import { ToastProvider } from '@/components/ui/Toast';
import { BUSINESSES, PROFILES, SUPPLIERS, makeInvoices } from '../fixtures/invoices';
import { filterCustomers, orderCustomers } from '@/lib/derive/customer-match';
import { formatCents } from '@/lib/money';
import { summarise } from '@/lib/derive/select';
import type { Customer, SalesInvoiceRow } from '@/lib/types';

/**
 * Customers. ARCHITECTURE §17.
 *
 * The client's condition on this feature was one sentence: the number must not
 * affect owed or pending. The last describe block below is that condition,
 * written as a test — and it passes for a structural reason rather than a
 * careful one. A customer record has no amount on it, so there is no figure
 * for a total to pick up. If someone later adds a balance column to make a
 * customer page look more useful, these tests are what will notice.
 */

const CUSTOMERS: Customer[] = [
  {
    id: 'c-1',
    name: 'Harris Farm Markets',
    contact_name: 'Dan',
    contact_phone: '0400 111 222',
    contact_email: 'dan@example.com',
    notes: null,
    active: true,
  },
  {
    id: 'c-2',
    name: 'Alpine Grocers',
    contact_name: null,
    contact_phone: null,
    contact_email: null,
    notes: null,
    active: true,
  },
  {
    id: 'c-3',
    name: 'Closed Cafe',
    contact_name: null,
    contact_phone: null,
    contact_email: null,
    notes: 'Shut in June.',
    active: false,
  },
];

const invoices = makeInvoices(40);

/** Two invoices Deli Delights has sent to Harris Farm, one of them late. */
const SALES: SalesInvoiceRow[] = [
  {
    id: 'sv-1',
    business_id: 'b-ddl',
    customer_id: 'c-1',
    invoice_number: 'DD-1001',
    invoice_date: '2026-08-01',
    due_date: '2026-08-15',
    amount_cents: 120_000,
    status: 'outstanding',
    received_at: null,
    received_by: null,
    payment_ref: null,
    void_reason: null,
    voided_at: null, voided_by: null, replaced_by: null, revision: 1,
    created_by: 'p-mani',
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-01T00:00:00Z',
    note: null,
    customer: { id: 'c-1', name: 'Harris Farm Markets' },
    adjustments: [],
  },
  {
    id: 'sv-2',
    business_id: 'b-ddl',
    customer_id: 'c-1',
    invoice_number: 'DD-1002',
    invoice_date: '2026-08-20',
    due_date: '2026-09-30',
    amount_cents: 80_000,
    status: 'outstanding',
    received_at: null,
    received_by: null,
    payment_ref: null,
    void_reason: null,
    voided_at: null, voided_by: null, replaced_by: null, revision: 1,
    created_by: 'p-mani',
    created_at: '2026-08-20T00:00:00Z',
    updated_at: '2026-08-20T00:00:00Z',
    note: null,
    customer: { id: 'c-1', name: 'Harris Farm Markets' },
    adjustments: [],
  },
  {
    /* One already received, so "who ticked it off" has something to show.
       Added by Mani, received by Milan — deliberately two different people,
       because a fixture where they are the same cannot tell the two labels
       apart and would pass with either one wired to the wrong column. */
    id: 'sv-3',
    business_id: 'b-ddl',
    customer_id: 'c-1',
    invoice_number: 'DD-1003',
    invoice_date: '2026-07-02',
    due_date: '2026-07-16',
    amount_cents: 45_000,
    status: 'received',
    received_at: '2026-07-20T03:00:00Z',
    received_by: 'p-milan',
    payment_ref: null,
    void_reason: null,
    voided_at: null, voided_by: null, replaced_by: null, revision: 1,
    created_by: 'p-mani',
    created_at: '2026-07-02T00:00:00Z',
    updated_at: '2026-07-20T03:00:00Z',
    note: null,
    customer: { id: 'c-1', name: 'Harris Farm Markets' },
    adjustments: [],
  },
];

const mocks = vi.hoisted(() => ({
  voidSale: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/lib/queries/session', () => ({
  useCurrentProfile: () => ({ data: PROFILES[0], isLoading: false, isError: false }),
  useProfiles: () => ({ data: PROFILES }),
  useTeam: () => ({ data: PROFILES.filter((person) => person.role !== 'builder') }),
  useSignOut: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNotifyPreference: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateReminderTime: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/customers', () => ({
  useAllCustomers: () => ({ data: CUSTOMERS, isLoading: false }),
  useCustomers: () => ({ data: CUSTOMERS.filter((c) => c.active), isLoading: false }),
  useCreateCustomer: () => ({ mutateAsync: mocks.create, mutate: mocks.create, isPending: false }),
  useUpdateCustomer: () => ({ mutateAsync: mocks.update, mutate: mocks.update, isPending: false }),
  optimisticCustomer: (id: string, name: string) => ({
    id,
    name: name.trim(),
    contact_name: null,
    contact_phone: null,
    contact_email: null,
    notes: null,
    active: true,
  }),
}));

vi.mock('@/lib/queries/reference', () => ({
  useBusinesses: () => ({ data: BUSINESSES }),
  useSuppliers: () => ({ data: SUPPLIERS }),
  useCreateSupplier: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  // The real one, not a stub: it is the single definition of what a brand-new
  // supplier looks like, and a mock of it here would let the sheet and the
  // cache drift apart without a test noticing.
  optimisticSupplier: (id: string, name: string) => ({
    id,
    name: name.trim(),
    default_terms_days: null,
    contact_name: null,
    contact_phone: null,
    notes: null,
    active: true,
  }),

}));

vi.mock('@/lib/queries/invoices', () => ({
  useUnpaidInvoices: () => ({ data: invoices, isLoading: false }),
  useCreateInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  findDuplicates: vi.fn(),
}));

vi.mock('@/lib/queries/detail', () => ({
  useRecentActivity: () => ({ data: [] }),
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

/*
 * The customer screens now read receivables, so this mock is load-bearing:
 * without it the tree reaches a real query and there is no QueryClient in a
 * bare render. HANDOFF §5 — a file that mocks only what it thinks it needs.
 */
vi.mock('@/lib/queries/sales', () => ({
  useOutstandingSales: () => ({ data: SALES, isLoading: false }),
  useCustomerSales: (id: string) => ({
    data: SALES.filter((row) => row.customer_id === id),
    isLoading: false,
  }),
  useCreateSalesInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMarkReceived: () => ({
    mutateAsync: vi.fn().mockResolvedValue({ received: [], missed: [] }),
    isPending: false,
  }),
  useUnmarkReceived: () => ({ mutateAsync: vi.fn(), isPending: false }),
  /* §65: Correct, Void and the edit history. */
  useCorrectSalesInvoice: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useVoidSalesInvoice: () => ({ mutateAsync: mocks.voidSale, mutate: mocks.voidSale, isPending: false }),
  useSalesVersions: () => ({ data: [], isLoading: false }),
  /* The expandable row fetches its own lines, and only once opened. */
  useSalesInvoice: (id: string) => ({
    data: id === '' ? undefined : { invoice: SALES.find((row) => row.id === id), lines: [] },
    isLoading: false,
  }),
}));

vi.mock('next/navigation', () => ({ usePathname: () => '/customers' }));

const { CustomersList } = await import('@/components/screens/CustomersList');
const { CustomerDetail } = await import('@/components/screens/CustomerDetail');
/*
 * Imported HERE, beside the other screen, not inside the preview block.
 *
 * The last test in this file calls `vi.resetModules()`, so anything imported
 * after it comes from a fresh registry with its own Toast context object --
 * and a component holding a different context than the provider wrapping it
 * throws "useToast must be used inside <ToastProvider>". Same trap the
 * `doUnmock` test documents, arrived at from the other side.
 */
const { ReceivablesList } = await import('@/components/screens/ReceivablesList');

function openList() {
  return render(
    <ToastProvider>
      <CustomersList />
    </ToastProvider>,
  );
}

function openDetail(id: string) {
  return render(
    <ToastProvider>
      <CustomerDetail id={id} />
    </ToastProvider>,
  );
}

/** Open the "Owes us" card, which holds the outstanding invoices since §65. */
function openOwed() {
  fireEvent.click(screen.getByRole('button', { name: /Owes us/ }));
}

/**
 * Open the editor the way a finger has to.
 *
 * Two taps, not one, and the first is the point: the details panel is closed
 * on arrival, and "Edit details" now lives INSIDE it. It used to be a pill in
 * the header, above a panel it did not appear to belong to, which is what was
 * reported as "can't actually edit details for customers".
 */
function startEditing() {
  fireEvent.click(screen.getByRole('button', { name: /Details/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ ...CUSTOMERS[0], id: 'c-new', name: 'New Grocer' });
  mocks.update.mockImplementation(async (changes) => ({ ...CUSTOMERS[0], ...changes }));
});

describe('matching and ordering', () => {
  it('finds a customer by name, contact or phone', () => {
    expect(filterCustomers(CUSTOMERS, 'harris').map((c) => c.id)).toEqual(['c-1']);
    expect(filterCustomers(CUSTOMERS, 'dan').map((c) => c.id)).toEqual(['c-1']);
    expect(filterCustomers(CUSTOMERS, '0400').map((c) => c.id)).toEqual(['c-1']);
  });

  it('matches on every word, in any order', () => {
    expect(filterCustomers(CUSTOMERS, 'markets harris').map((c) => c.id)).toEqual(['c-1']);
    expect(filterCustomers(CUSTOMERS, 'harris alpine')).toEqual([]);
  });

  it('still finds a deactivated customer', () => {
    // Unlike the supplier type-ahead, which feeds a picker. This feeds an
    // admin list, where one deactivated by mistake has to stay findable.
    expect(filterCustomers(CUSTOMERS, 'closed').map((c) => c.id)).toEqual(['c-3']);
  });

  it('puts deactivated last — they are history, not choices', () => {
    expect(orderCustomers(CUSTOMERS).map((c) => c.id)).toEqual(['c-2', 'c-1', 'c-3']);
  });

  it('never sorts the query cache array in place', () => {
    const before = CUSTOMERS.map((c) => c.id);
    orderCustomers(CUSTOMERS);
    filterCustomers(CUSTOMERS, '');
    expect(CUSTOMERS.map((c) => c.id)).toEqual(before);
  });
});

describe('the customer list', () => {
  it('shows deactivated customers rather than hiding them', () => {
    openList();
    expect(screen.getByText('Closed Cafe')).toBeInTheDocument();
    expect(screen.getByText(/deactivated/)).toBeInTheDocument();
  });

  it('says whose customers these are without explaining itself', () => {
    // The preamble is gone at the client's request. What has to survive is the
    // screen still being identifiable at a glance.
    openList();
    expect(screen.getByRole('heading', { level: 1, name: 'Customers' })).toBeInTheDocument();
    expect(screen.getByText('Owed to us')).toBeInTheDocument();
  });

  it('adds a customer, and gives the name back if it fails', async () => {
    openList();
    const box = screen.getByLabelText('New customer name');

    fireEvent.change(box, { target: { value: 'New Grocer' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(box).toHaveValue('');

    mocks.create.mockRejectedValue(new Error('There is already a customer called X.'));
    fireEvent.change(box, { target: { value: 'Duplicate Co' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));

    // Losing what somebody typed is never acceptable.
    await waitFor(() => expect(box).toHaveValue('Duplicate Co'));
    expect(await screen.findByText(/already a customer/)).toBeInTheDocument();
  });

  /* The same check the Suppliers screen got, and the same reasoning.
     `lib/derive/near-match.ts` and `near-match.test.ts` have the comparing. */
  it('asks before adding something that looks like a customer already there', async () => {
    openList();
    fireEvent.change(screen.getByLabelText('New customer name'), {
      target: { value: 'Harris Farm Markets Pty Ltd' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));

    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Harris Farm Markets')).toBeInTheDocument();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('never blocks — the first button adds it anyway', async () => {
    openList();
    fireEvent.change(screen.getByLabelText('New customer name'), {
      target: { value: 'Harris Farm Markets Pty Ltd' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add it anyway' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
  });

  it('offers to add a customer from the +, not only an invoice', async () => {
    openList();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.getByRole('button', { name: 'New customer' })).toBeInTheDocument();
    // Deli sells as well as buys, so both ledgers are still one tap away.
    expect(sheet.getByRole('button', { name: 'Invoice from a supplier' })).toBeInTheDocument();
    expect(sheet.getByRole('button', { name: 'Invoice to a customer' })).toBeInTheDocument();
  });

  it('searches', () => {
    openList();
    fireEvent.change(screen.getByLabelText('Search customers'), { target: { value: 'alpine' } });
    expect(screen.getByText('Alpine Grocers')).toBeInTheDocument();
    expect(screen.queryByText('Harris Farm Markets')).not.toBeInTheDocument();
  });

  it('links each customer to its own page', () => {
    openList();
    expect(screen.getByText('Harris Farm Markets').closest('a')).toHaveAttribute(
      'href',
      '/customers/c-1',
    );
  });
});

describe('the customer page', () => {
  it('folds the contact details away, and says what is behind them', () => {
    /*
     * Asked for: *"hide the contact, phone and email within the details"*.
     * Three rows reading "—" was the top third of the page saying nothing and
     * pushing the money below the fold.
     *
     * The summary line is the other half of it. A collapsed panel with a
     * generic label is a panel nobody opens, because there is no way to tell
     * whether it holds anything.
     */
    openDetail('c-1');
    expect(screen.getByText(/0400 111 222/)).toBeInTheDocument();
    expect(screen.queryByText('dan@example.com')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    expect(screen.getByText('Dan')).toBeInTheDocument();
    expect(screen.getByText('dan@example.com')).toBeInTheDocument();
  });

  it('says so plainly when there are no contact details at all', () => {
    openDetail('c-2');
    expect(screen.getByText('No contact details yet')).toBeInTheDocument();
  });

  it('shows what has been received, under the details', () => {
    // *"underneath the details, add in the history of this particular
    // customer to see past payments received"*.
    openDetail('c-1');
    expect(screen.getByRole('button', { name: /History/ })).toBeInTheDocument();
  });

  it('shows what this customer owes, and how much of it is late', () => {
    openDetail('c-1');
    expect(screen.getByText('Owes us')).toBeInTheDocument();
    // 120,000 + 80,000, and the older one is past due.
    expect(screen.getByText(formatCents(200_000))).toBeInTheDocument();
    expect(screen.getByText(/past due/)).toBeInTheDocument();
  });

  it('opens an invoice into its bill, where recording it received lives', () => {
    /*
     * *"intuitively we tend to tap any invoices ... I would want it to expand
     * into its bill and show the details."* And the row's own Received button
     * is gone: *"not sure why there is received in there. Remove that."* It
     * was a one-tap way to write off money on whichever row you happened to be
     * looking at, sitting exactly where a chevron belongs.
     */
    openDetail('c-1');
    openOwed();
    expect(screen.getByText('#DD-1001')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Received' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));
    expect(screen.getByRole('button', { name: 'Mark received' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open/ })).toBeInTheDocument();
  });

  it('keeps every other invoice shut when one is opened', () => {
    // Two open bills at once is two tables of line items on a 375px phone,
    // and no way to tell which total belongs to which.
    openDetail('c-1');
    openOwed();
    fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));
    expect(screen.getAllByRole('button', { name: 'Mark received' })).toHaveLength(1);
  });

  it('saves an edit', async () => {
    openDetail('c-1');
    startEditing();
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '0400 999 888' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save customer' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update.mock.calls[0]![0]).toMatchObject({
      id: 'c-1',
      contact_phone: '0400 999 888',
    });
  });

  it('turns a blank field into null rather than an empty string', async () => {
    openDetail('c-1');
    startEditing();
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save customer' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update.mock.calls[0]![0].contact_name).toBeNull();
  });

  /*
   * The reported bug, as a test.
   *
   * *"Can't actually edit details for customers. There is a - icon, but it
   * does nothing."* The "-" was the em dash this page printed for an empty
   * value, and it sat exactly where a control belongs. Two facts stand over
   * it now: the em dash is gone, and the row it stood in opens the editor.
   */
  it('has no dead placeholder standing where a control belongs', () => {
    openDetail('c-2');
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('opens the editor from an empty row', () => {
    openDetail('c-2');
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    fireEvent.click(screen.getByRole('button', { name: /Phone/ }));
    expect(screen.getByLabelText('Phone')).toBeInTheDocument();
  });

  it('keeps Edit inside the panel it edits', () => {
    // The structural fact, asserted rather than assumed: with the panel shut
    // there is no way to start editing, so the two cannot drift apart again.
    openDetail('c-1');
    expect(screen.queryByRole('button', { name: 'Edit details' })).not.toBeInTheDocument();
  });

  it('deactivates rather than deleting', async () => {
    openDetail('c-1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove customer' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove customer' }),
    );

    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update.mock.calls[0]![0].active).toBe(false);
  });

  it('asks before removing, and writes nothing if you go back', () => {
    openDetail('c-1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove customer' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Go back' }),
    );
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('explains rather than showing an empty screen for an unknown customer', () => {
    openDetail('nope');
    expect(screen.getByText('No such customer')).toBeInTheDocument();
  });

  it('renders nothing broken — notes §6', () => {
    for (const id of ['c-1', 'c-2', 'c-3']) {
      const { container, unmount } = openDetail(id);
      const text = container.textContent ?? '';
      for (const token of ['undefined', 'NaN', '[object Object]', 'Invalid Date']) {
        expect(text, `"${token}" leaked into customer ${id}`).not.toContain(token);
      }
      unmount();
    }
  });
});

describe('the client’s condition: customers never move owed or pending', () => {
  /*
   * This used to assert that no dollar sign appeared anywhere on a customer
   * screen, which was the right test while a customer carried no money at all.
   * They now carry receivables, so the proxy is gone and the actual invariant
   * has to be asserted directly: money in and money out never meet.
   */
  it('keeps the two ledgers in separate arrays, with no row in both', () => {
    const payableIds = new Set(invoices.map((row) => row.id));
    for (const sale of SALES) {
      expect(payableIds.has(sale.id)).toBe(false);
    }
    // And the shapes differ, so one cannot be passed where the other is meant:
    // a sales invoice has no supplier and a supplier invoice has no customer.
    for (const sale of SALES) expect('supplier_id' in sale).toBe(false);
    for (const invoice of invoices) expect('customer_id' in invoice).toBe(false);
  });

  it('leaves every payable figure untouched by what customers owe', () => {
    // The dashboard's number, computed the only way it is ever computed.
    const before = summarise(invoices);
    expect(before.total_cents).toBe(
      invoices.reduce((sum, row) => sum + row.amount_cents, 0),
    );

    // There is no call that could add a receivable to it: summarise takes the
    // payables array, and SALES is not in it and cannot be put in it.
    expect(summarise(invoices)).toEqual(before);
  });

  it('labels the customer money as owed TO us, never as owing', () => {
    // The word is what stops somebody reading $200,000 on this screen as two
    // hundred thousand dollars the group has to find.
    openDetail('c-1');
    expect(screen.getByText('Owes us')).toBeInTheDocument();
    expect(screen.queryByText('Owing')).not.toBeInTheDocument();
    expect(screen.queryByText('Overdue')).not.toBeInTheDocument();
  });

  it('leaves a customer record with no field a total could pick up', () => {
    for (const customer of CUSTOMERS) {
      for (const value of Object.values(customer)) {
        expect(typeof value).not.toBe('number');
      }
      expect(Object.keys(customer)).not.toContain('amount_cents');
      expect(Object.keys(customer)).not.toContain('balance_cents');
    }
  });

  it('leaves the owed total exactly what the invoices alone say', () => {
    // The number on the dashboard, computed from the unpaid array and nothing
    // else. Customers existing does not change it, because they are not in it.
    const owed = summarise(invoices);
    expect(formatCents(owed.total_cents)).toBe(
      formatCents(invoices.reduce((sum, row) => sum + row.amount_cents, 0)),
    );
    expect(owed.invoice_count).toBe(invoices.length);
  });

  it('shows the same unpaid counts in the menu whether or not customers exist', async () => {
    const { NavDrawer } = await import('@/components/app/NavDrawer');
    const { unmount } = render(<NavDrawer onClose={() => {}} />);

    for (const business of BUSINESSES) {
      const expected = invoices.filter((row) => row.business_id === business.id).length;
      if (expected === 0) continue;
      const row = screen.getByText(business.name).closest('a')!;
      expect(within(row).getByText(String(expected)), business.name).toBeInTheDocument();
    }
    unmount();
  });
});

describe('before the migration has been run', () => {
  it('says the table is missing rather than "no customers yet"', async () => {
    vi.resetModules();
    vi.doMock('@/lib/queries/customers', () => ({
      useAllCustomers: () => ({ data: undefined, isLoading: false, isError: true }),
      useCustomers: () => ({ data: [], isLoading: false }),
      useCreateCustomer: () => ({ mutateAsync: vi.fn(), isPending: false }),
      useUpdateCustomer: () => ({ mutateAsync: vi.fn(), isPending: false }),
    }));

    // resetModules gives a fresh module registry, so the Toast context the
    // screen reads is a different object from the one imported at the top of
    // this file. Both have to come from the same reset registry.
    const { ToastProvider: FreshToast } = await import('@/components/ui/Toast');
    const { CustomersList: Broken } = await import('@/components/screens/CustomersList');
    render(
      <FreshToast>
        <Broken />
      </FreshToast>,
    );

    // An empty list and a missing table look identical from the component's
    // side, and only one of them is "no customers yet".
    expect(screen.getByText(/CATCH_UP_004\.sql/)).toBeInTheDocument();
    expect(screen.queryByText(/No customers yet/)).not.toBeInTheDocument();
    vi.doUnmock('@/lib/queries/customers');
  });
});

/* -------------------------------------------------------------------------- *
 * A way to look at the customer page and the receivables list.
 *
 * ARCHITECTURE §21.6. Both screens were rebuilt on a photograph of the old
 * ones with things circled on it, and both are dense: two collapsible panels,
 * a figure, a list of rows that open. That is exactly the shape where a
 * passing assertion and a usable screen come apart — §38.8 and §39.6 were both
 * found this way and neither was visible to a test.
 *
 * Skipped unless PREVIEW_OUT is set.
 * -------------------------------------------------------------------------- */
describe('who added it, and who ticked it off — Round G', () => {
  /*
   * ==========================================================================
   * *"Added by indicator needed on issued invoices too. and indicator of who
   * Marked it paid as well."*
   *
   * Spec §9 makes the attribution chip permanent and says it appears
   * everywhere the invoice appears afterwards. `InvoiceRow` has done that for
   * payables since Phase 2; the sales rows never got it. Both facts were on
   * the row all along (`created_by`, `received_by`) and were being written
   * correctly — nothing was ever showing them.
   * ==========================================================================
   */
  it('puts the author chip on the row, like the payables side', () => {
    openDetail('c-1');
    /*
     * By the person's NAME, not their initials. PersonChip renders a
     * photograph where there is one and initials where there is not, and Mani
     * has a photograph — so asserting on "MA" would pass or fail depending on
     * which people happen to have pictures, which is not what this is about.
     * The name is what both branches put in the accessibility tree.
     */
    openOwed();
    const row = screen.getByRole('button', { name: /#DD-1001/ });
    expect(within(row).getByAltText('Mani')).toBeInTheDocument();
  });

  it('names the author in the opened bill', () => {
    openDetail('c-1');
    openOwed();
    fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));
    expect(screen.getByText('Added by')).toBeInTheDocument();
    expect(screen.getAllByText('Mani').length).toBeGreaterThan(0);
  });

  it('names who recorded the money as received', () => {
    // The half he had to ask for twice. "Received" used to be a timestamp
    // with nobody's name on it.
    openDetail('c-1');
    // Settled, so it lives in History — which is collapsed by default.
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    fireEvent.click(screen.getByRole('button', { name: /#DD-1003/ }));
    const received = screen.getByText('Received').closest('div')!;
    expect(received.textContent).toContain('Milan');
  });
});

describe('preview', () => {
  const OUT = process.env.PREVIEW_OUT ?? '';
  const CSS = process.env.PREVIEW_CSS ?? '';

  it.skipIf(!OUT)('snapshot', async () => {
    const customer = render(
      <ToastProvider>
        <CustomerDetail id="c-1" />
      </ToastProvider>,
    );
    const shut = customer.container.innerHTML;

    // Both panels open, and an invoice opened into its bill — the state that
    // has three expandable things stacked on a 375px screen.
    fireEvent.click(screen.getByRole('button', { name: /Details/ }));
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    // §65: the outstanding invoices live inside the Owes us card now.
    openOwed();
    fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));
    const open = customer.container.innerHTML;
    // And the Void form, open under the invoice it would void.
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    const voiding = customer.container.innerHTML;
    customer.unmount();

    const list = render(
      <ToastProvider>
        <ReceivablesList />
      </ToastProvider>,
    );
    const receivables = list.container.innerHTML;
    list.unmount();

    const css = CSS ? readFileSync(CSS, 'utf8') : '';
    const page = (title: string, body: string) =>
      `<!doctype html><html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>${css}</style>
<style>body{background:var(--page);margin:0}</style>
</head><body>${body}</body></html>`;

    writeFileSync(OUT, page('Customer, shut', shut), 'utf8');
    writeFileSync(OUT.replace(/\.html$/, '-open.html'), page('Customer, open', open), 'utf8');
    writeFileSync(OUT.replace(/\.html$/, '-void.html'), page('Customer, voiding', voiding), 'utf8');
    writeFileSync(
      OUT.replace(/\.html$/, '-receivables.html'),
      page('Receivables', receivables),
      'utf8',
    );
  });
});

describe('the Owes us card opens into the invoices it adds up from — §65', () => {
  /*
   * Reported: *"I tend to press it instinctively. is it possible to display
   * the invoices that totalled to this, and be able to edit/delete that?"*
   * The figure was a dead end, its invoices further down under a heading of
   * their own. Now the figure is the control.
   */
  it('is closed on arrival, and opens to the invoices under the total', () => {
    openDetail('c-1');
    expect(screen.queryByText('#DD-1001')).not.toBeInTheDocument();
    // No second list of the same invoices further down the page.
    expect(screen.queryByRole('heading', { name: 'Outstanding' })).not.toBeInTheDocument();

    openOwed();
    expect(screen.getByRole('button', { name: /Owes us/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('#DD-1001')).toBeInTheDocument();
    expect(screen.getByText('#DD-1002')).toBeInTheDocument();
    // Rule 4: the rows under the figure are the ones that make it.
    expect(screen.getByText(formatCents(120_000))).toBeInTheDocument();
    expect(screen.getByText(formatCents(80_000))).toBeInTheDocument();
    expect(screen.getByText(formatCents(200_000))).toBeInTheDocument();
  });

  it('offers Correct and Void inside an outstanding invoice', () => {
    openDetail('c-1');
    openOwed();
    fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));

    // Correct is the compose screen pre-filled, keyed on the version.
    expect(screen.getByRole('link', { name: 'Correct' })).toHaveAttribute(
      'href',
      '/sales/new?correct=sv-1',
    );
    expect(screen.getByRole('button', { name: 'Void' })).toBeInTheDocument();
  });

  it('will not void without a reason, and sends the reason it was given', async () => {
    mocks.voidSale.mockResolvedValue({ id: 'sv-1', status: 'void' });
    openDetail('c-1');
    openOwed();
    fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));

    // Says what voiding is before it happens: nothing is deleted.
    expect(screen.getByText(/Nothing is deleted/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Void invoice' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Why it is being voided'), {
      target: { value: 'Sent twice' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Void invoice' }));

    await waitFor(() => expect(mocks.voidSale).toHaveBeenCalled());
    expect(mocks.voidSale.mock.calls[0]![0]).toEqual({ id: 'sv-1', reason: 'Sent twice' });
  });

  it('offers neither on a received invoice — money that moved is undone first', () => {
    openDetail('c-1');
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    fireEvent.click(screen.getByRole('button', { name: /#DD-1003/ }));
    expect(screen.queryByRole('link', { name: 'Correct' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void' })).not.toBeInTheDocument();
  });
});

describe('a corrected invoice is the current version, with its history one tap in — §65', () => {
  /*
   * *"it shouldn't be cluttery. it replaces the old one and will show this new
   * one whenever looked up. But there should be a marker or an edit history
   * button that should allow us to see the edited version."*
   */
  const replaced: SalesInvoiceRow = {
    ...SALES[0]!,
    id: 'sv-1-old',
    status: 'void',
    void_reason: 'Replaced by a corrected version',
    voided_at: '2026-09-02T00:00:00.000Z',
    voided_by: 'p-mani',
    replaced_by: 'sv-1',
    revision: 1,
  };

  function withCorrection(run: () => void) {
    const current = SALES[0]!;
    const before = { ...current };
    Object.assign(current, { revision: 2 });
    SALES.push(replaced);
    try {
      run();
    } finally {
      Object.assign(current, before);
      SALES.splice(SALES.indexOf(replaced), 1);
    }
  }

  it('marks the current version Edited, and keeps the old one out of every list', () => {
    withCorrection(() => {
      openDetail('c-1');
      openOwed();
      const row = screen.getByRole('button', { name: /#DD-1001/ });
      expect(within(row).getByText('Edited')).toBeInTheDocument();
      // One DD-1001 in Owes us; the replaced version is not in History either.
      expect(screen.getAllByText('#DD-1001')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: /History/ }));
      expect(screen.getAllByText('#DD-1001')).toHaveLength(1);
    });
  });

  it('offers the edit history inside it', () => {
    withCorrection(() => {
      openDetail('c-1');
      openOwed();
      fireEvent.click(screen.getByRole('button', { name: /#DD-1001/ }));
      expect(
        screen.getByRole('button', { name: /Edit history · 1 earlier version/ }),
      ).toBeInTheDocument();
    });
  });
});

describe('History counts money received, not money voided — §65', () => {
  const voided: SalesInvoiceRow = {
    ...SALES[0]!,
    id: 'sv-void',
    invoice_number: 'DD-1009',
    amount_cents: 99_000,
    status: 'void',
    void_reason: 'Sent twice',
  };

  it('lists a voided invoice but does not add it to what was received', () => {
    SALES.push(voided);
    try {
      openDetail('c-1');
      // DD-1003 for $450.00 is the only money that came in.
      expect(screen.getByRole('button', { name: /History/ })).toHaveTextContent(
        `${formatCents(45_000)} received · 1 invoice`,
      );
      fireEvent.click(screen.getByRole('button', { name: /History/ }));
      expect(screen.getByText('#DD-1009')).toBeInTheDocument();
    } finally {
      SALES.splice(SALES.indexOf(voided), 1);
    }
  });
});
