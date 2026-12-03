import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/components/ui/Toast';
import { BUSINESSES, PROFILES, SUPPLIERS, makeInvoice, makeInvoices } from '../fixtures/invoices';
import { isFullMember, isOwner, runsTheBusinesses } from '@/lib/staff';
import type { Profile } from '@/lib/types';

/**
 * The tiers. CATCH_UP_019, ARCHITECTURE §44.1.
 *
 * ===========================================================================
 * What this file is standing over, and what it is NOT.
 *
 * It is not the boundary. `is_owner()` inside `mark_invoices_paid`,
 * `unmark_invoice_paid`, `mark_sales_received`, `unmark_sales_received` and
 * `set_user_role` is, and it refuses with 42501 whatever any of these
 * components decide to render. If every assertion below were deleted, a
 * manager still could not mark a bill paid; they would simply be shown four
 * buttons that fail, which is notes §6 — do not offer what cannot be done.
 *
 * So what is asserted here is the OFFERING, in one file rather than scattered
 * through the five screens that do it. `member` becoming `manager` means every
 * allowlist has to be visited on purpose (HANDOFF §2's trap, in the direction
 * an allowlist fails), and the cheapest way to know that happened is one place
 * that names all five roles and says what each one is shown.
 * ===========================================================================
 */

const MANI = PROFILES[0]!;
const MILAN = PROFILES[1]!;
const RABINDRA = PROFILES[3]!;

const VENUE: Profile = {
  id: 'p-gmp',
  display_name: 'GroceryMate Parramatta',
  initials: 'GP',
  accent: 'person-1',
  role: 'staff',
  notify_on_new_invoice: false,
  reminder_time: null,
  title: null,
  active: true,
  business_id: 'b-gmp',
};

describe('the allowlists, as pure functions', () => {
  /*
   * Every role named, in both directions, because an allowlist's failure is
   * silent exclusion. Three of these once read `role <> 'builder'` and would
   * have admitted the venue accounts the day they existed; written the other
   * way round, they exclude whatever tier is added next. Naming all five here
   * means adding a sixth breaks a test rather than a person's access.
   */
  it('says who is one of the four', () => {
    expect(isFullMember(MANI)).toBe(true);
    expect(isFullMember(MILAN)).toBe(true);
    expect(isFullMember(RABINDRA)).toBe(true);
    expect(isFullMember(VENUE)).toBe(false);
    expect(isFullMember(null)).toBe(false);
  });

  it('says who may move money between paid and unpaid', () => {
    expect(isOwner(MANI)).toBe(true);
    // §44.2: owner powers, invisible in every list. Both halves are real.
    expect(isOwner(RABINDRA)).toBe(true);
    expect(isOwner(MILAN)).toBe(false);
    expect(isOwner(VENUE)).toBe(false);
  });

  it('answers false while the profile is still loading', () => {
    // Not a formality: `useCurrentProfile` returns undefined for a frame, and
    // the owner's controls appearing and then vanishing is the one direction
    // that must not flicker.
    expect(isOwner(null)).toBe(false);
    expect(isOwner(undefined)).toBe(false);
  });

  it('keeps the builder and the shops out of the list of people', () => {
    expect(runsTheBusinesses(MANI)).toBe(true);
    expect(runsTheBusinesses(MILAN)).toBe(true);
    expect(runsTheBusinesses(RABINDRA)).toBe(false);
    expect(runsTheBusinesses(VENUE)).toBe(false);
  });
});

/* ------------------------------------------------------------------------ *
   The screens. One knob — who is signed in — and the six mocks, because
   anything rendering AppChrome reaches the bell and the drawer badge.
 * ------------------------------------------------------------------------ */

const invoices = makeInvoices(12);
const unpaidInvoice = makeInvoice({ id: 'i-1', status: 'unpaid', invoice_number: 'INV-1' });
const paidInvoice = makeInvoice({
  id: 'i-2',
  status: 'paid',
  invoice_number: 'INV-2',
  paid_by: MANI.id,
});

const mocks = vi.hoisted(() => ({
  setActive: vi.fn(),
  who: { current: null as unknown },
  /* Who is on the list. Switchable, so the SECOND owner can exist for
     one test -- the demote path is unreachable while there is only one. */
  team: { current: [] as unknown[] },
  invoice: { current: null as unknown },
  setRole: vi.fn(),
  setDocument: vi.fn(),
}));

vi.mock('@/lib/queries/session', () => ({
  useCurrentProfile: () => ({ data: mocks.who.current, isLoading: false, isError: false }),
  useProfiles: () => ({ data: PROFILES }),
  useTeam: () => ({ data: mocks.team.current }),
  useChangeableRoles: () => ({ data: mocks.team.current }),
  useSignOut: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNotifyPreference: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateReminderTime: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSetUserRole: () => ({ mutateAsync: mocks.setRole, isPending: false }),
  /* §54. The role list carries suspension now, so anything that renders
     it reaches this too. */
  useSetUserActive: () => ({ mutateAsync: mocks.setActive, isPending: false }),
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
  /* Settings edits what goes on an issued invoice, so anything that renders
     it reaches this. CATCH_UP_020. */
  useSetBusinessDocument: () => ({ mutateAsync: mocks.setDocument, isPending: false }),
}));

vi.mock('@/lib/queries/detail', () => ({
  useRecentActivity: () => ({ data: [] }),
  useInvoice: () => ({ data: mocks.invoice.current, isLoading: false }),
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

vi.mock('@/lib/queries/payments', () => ({
  useMarkPaid: () => ({
    mutateAsync: vi.fn().mockResolvedValue({ paid: [], missed: [] }),
    isPending: false,
  }),
  useUnmarkPaid: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useVoidInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/queries/push', () => ({
  usePushSupport: () => ({ data: 'unsupported', isLoading: false }),
  useEnablePush: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDisablePush: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

/*
 * The eighth mock, and it appeared the day J4 landed.
 *
 * `WipeSection` is owner-only and this file renders Settings AS an owner, so
 * every test here reaches `useWipeEverything` -- which calls `useMutation`,
 * which wants a real QueryClient the mock below does not provide. Nine tests
 * that had nothing to do with the wipe failed with "No QueryClient set".
 *
 * HANDOFF 5's lesson arriving from the other direction: a file that mocks
 * only what it thinks it needs breaks when the screen grows a hook. The screen
 * is the mock list.
 */
vi.mock('@/lib/queries/wipe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/queries/wipe')>();
  return { ...actual, useWipeEverything: () => ({ mutateAsync: vi.fn(), isPending: false }) };
});

/* Settings reaches for the client itself, to flush paused writes before it
   offers to sign out. There is none in a bare render. */
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return { ...actual, useQueryClient: () => ({ resumePausedMutations: vi.fn() }) };
});

vi.mock('next/navigation', () => ({ usePathname: () => '/settings' }));

const { WeekView } = await import('@/components/screens/WeekView');
const { InvoiceDetail } = await import('@/components/screens/InvoiceDetail');
const { SettingsScreen } = await import('@/components/screens/SettingsScreen');

function week() {
  return render(
    <ToastProvider>
      <WeekView scope="all" />
    </ToastProvider>,
  );
}

function detail() {
  return render(
    <ToastProvider>
      <InvoiceDetail id="i-1" />
    </ToastProvider>,
  );
}

function settings() {
  return render(
    <ToastProvider>
      <SettingsScreen />
    </ToastProvider>,
  );
}

/** Every tick on the week, however deep in a payment run it sits. */
function ticks(): HTMLElement[] {
  return screen.queryAllByRole('button', { name: /^Mark .+ paid$/ });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  mocks.who.current = MANI;
  mocks.team.current = PROFILES.filter((person) => person.role !== 'builder');
  mocks.invoice.current = unpaidInvoice;
  mocks.setDocument.mockResolvedValue(BUSINESSES[3]);
  mocks.setRole.mockImplementation(async ({ id, role }: { id: string; role: string }) => ({
    ...PROFILES.find((person) => person.id === id)!,
    role,
  }));
});

describe('the week, as an owner and as a manager', () => {
  it('offers the tick to the owner', () => {
    week();
    expect(ticks().length).toBeGreaterThan(0);
  });

  it('offers it to nobody else', () => {
    // Absent, not disabled. A greyed tick on every row of the list somebody
    // opens most often is a screen apologising forty times.
    mocks.who.current = MILAN;
    week();
    expect(ticks()).toHaveLength(0);
  });

  it('still shows a manager what is owed, and to whom', () => {
    // The point of the tier is that a manager sees everything and settles
    // nothing. A screen that hid the money as well would be a different app.
    mocks.who.current = MILAN;
    week();
    expect(screen.getAllByRole('button', { name: /\$/ }).length).toBeGreaterThan(0);
  });
});

describe('one invoice, opened', () => {
  it('offers Mark paid to the owner', () => {
    detail();
    expect(screen.getByRole('button', { name: 'Mark paid' })).toBeInTheDocument();
  });

  it('does not offer it to a manager', () => {
    mocks.who.current = MILAN;
    detail();
    expect(screen.queryByRole('button', { name: 'Mark paid' })).not.toBeInTheDocument();
  });

  it('still offers Void to a manager', () => {
    /*
     * The one line of this phase worth reading twice.
     *
     * Voiding takes a bill out of every total, with a reason, and leaves it in
     * history struck through — it is correcting a mistake, which is a
     * manager's job. Marking paid asserts that money left the account, which
     * is the owner's. They look similar and they are not the same act.
     */
    mocks.who.current = MILAN;
    detail();
    expect(screen.getByRole('button', { name: 'Void' })).toBeInTheDocument();
  });

  it('does not offer a manager the way back from paid', () => {
    mocks.who.current = MILAN;
    mocks.invoice.current = paidInvoice;
    detail();
    expect(
      screen.queryByRole('button', { name: 'Put back to unpaid' }),
    ).not.toBeInTheDocument();
  });

  it('offers the owner the way back from paid', () => {
    mocks.invoice.current = paidInvoice;
    detail();
    expect(screen.getByRole('button', { name: 'Put back to unpaid' })).toBeInTheDocument();
  });
});

describe('who can do what', () => {
  function roleList() {
    return screen.getByText('Hierarchy').closest('section')!;
  }

  it('is not shown to a manager at all', () => {
    // Every button on it would come back 42501: `set_user_role` refuses a
    // non-owner before it looks at anything else.
    mocks.who.current = MILAN;
    settings();
    expect(screen.queryByText('Hierarchy')).not.toBeInTheDocument();
  });

  it('keeps who does what behind the (i), shut until tapped', () => {
    // Rabindra's ask, 2026-12-03: "Hierarchy", no explanation on the page.
    settings();
    const list = within(roleList());
    const info = list.getByRole('button', { name: 'Who does what' });
    expect(info).toHaveAttribute('aria-expanded', 'false');
    expect(list.queryByText(/Logs invoices, nothing more/)).not.toBeInTheDocument();

    fireEvent.click(info);
    expect(info).toHaveAttribute('aria-expanded', 'true');
    expect(list.getByText(/marking bills paid/)).toBeInTheDocument();
    expect(list.getByText(/Cannot mark anything paid/)).toBeInTheDocument();
    expect(list.getByText(/Logs invoices, nothing more/)).toBeInTheDocument();

    fireEvent.click(info);
    expect(list.queryByText(/Logs invoices, nothing more/)).not.toBeInTheDocument();
  });

  it('lists the people who run the businesses, and nobody else', () => {
    settings();
    const list = within(roleList());
    expect(list.getByText(/Milan/)).toBeInTheDocument();
    // §44.2: hidden from lists, honest about actions. `useTeam()` is the
    // allowlist, so the list and the function that refuses a builder row
    // agree by construction rather than by both remembering an exception.
    expect(list.queryByText(/Rabindra/)).not.toBeInTheDocument();
  });

  it('promotes somebody, after asking', () => {
    /*
     * The row's control says "Change" and names the person it belongs to, so
     * five identical labels can still be told apart -- by a screen reader, by
     * a test, and by anybody who has tabbed onto one.
     *
     * The DESTINATION is named in the dialog, not on the button. It used to be
     * on the button ("Make owner"), which is spec §8's rule; what made that
     * read as promote-only is that the demote label appears only once there
     * are two owners, and there has only ever been one.
     */
    settings();
    /* Change opens the choice; the tier is the second tap. Two tiers had one
       destination and a button could name it; three cannot. §52. */
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(
      within(screen.getByRole('group', { name: /Role for Milan/ })).getByRole('button', {
        name: 'Owner',
      }),
    );

    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/mark bills paid/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Owner' }));

    return waitFor(() => {
      expect(mocks.setRole).toHaveBeenCalledWith({ id: MILAN.id, role: 'owner' });
    });
  });

  it('writes nothing if you go back', () => {
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(
      within(screen.getByRole('group', { name: /Role for Milan/ })).getByRole('button', {
        name: 'Owner',
      }),
    );
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Go back' }));
    expect(mocks.setRole).not.toHaveBeenCalled();
  });

  it('offers the three tiers, and does not offer the one already held', () => {
    /*
     * A button whose entire job is to write the value that is already there
     * is notes §6 twice over: it does nothing, and it looks like it does.
     */
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    const choices = within(screen.getByRole('group', { name: /Role for Milan/ }));

    expect(choices.getAllByRole('button')).toHaveLength(3);
    expect(choices.getByRole('button', { name: 'Manager' })).toBeDisabled();
    expect(choices.getByRole('button', { name: 'Owner' })).toBeEnabled();
    expect(choices.getByRole('button', { name: 'Assistant' })).toBeEnabled();
  });

  it('demotes a manager to assistant, and says what that costs', () => {
    /*
     * The tier this round exists for. Asked for as "demote to staff"; `staff`
     * is a venue and this is a person, so it is its own value (§52).
     */
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(
      within(screen.getByRole('group', { name: /Role for Milan/ })).getByRole('button', {
        name: 'Assistant',
      }),
    );

    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/cannot review, edit or void/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Assistant' }));

    return waitFor(() => {
      expect(mocks.setRole).toHaveBeenCalledWith({ id: MILAN.id, role: 'assistant' });
    });
  });

  it('lists an assistant, so a demotion is not one-way', () => {
    /*
     * `useTeam()` means "people who run the businesses" and an assistant does
     * not — so the role screen reads its own list. Built on `useTeam` this row
     * would vanish the moment it was demoted, and the way back would be
     * Supabase.
     */
    mocks.team.current = [MANI, { ...MILAN, role: 'assistant' as const }];
    settings();
    const list = within(roleList());
    expect(list.getByText('Assistant')).toBeInTheDocument();
    expect(list.getByRole('button', { name: /Change Milan/ })).toBeInTheDocument();
  });

  it('demotes through the same button, once there is somebody to demote', () => {
    /*
     * The reason the control stopped naming its destination.
     *
     * "Make manager" only ever appears when there are TWO owners, and there
     * has only ever been one -- so every row on the real screen said "Make
     * owner", and a list where every button promotes reads as a list that can
     * only promote. One button called Change, and the dialog says which way.
     */
    const secondOwner = { ...MILAN, role: 'owner' as const };
    mocks.team.current = [MANI, secondOwner];
    settings();

    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(
      within(screen.getByRole('group', { name: /Role for Milan/ })).getByRole('button', {
        name: 'Manager',
      }),
    );
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/cannot mark anything paid/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Manager' }));

    return waitFor(() => {
      expect(mocks.setRole).toHaveBeenCalledWith({ id: MILAN.id, role: 'manager' });
    });
  });

  it('suspends somebody, after asking, and says what survives', () => {
    /*
     * §54. `profiles.active` has existed since migration 005 and every
     * permission function already tests it, so this one flag shuts somebody
     * out of everything at once.
     */
    mocks.setActive.mockResolvedValue({ ...MILAN, active: false });
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Suspend this account' }));

    const dialog = within(screen.getByRole('alertdialog'));
    /* Rule 5 said out loud, because "suspend" sounds like it might remove
       things and the whole point is that it does not. */
    expect(dialog.getByText(/Everything they entered stays/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Suspend' }));

    return waitFor(() => {
      expect(mocks.setActive).toHaveBeenCalledWith({ id: MILAN.id, active: false });
    });
  });

  it('lets somebody back in without a dialog', () => {
    /*
     * Deliberately not symmetrical. One direction takes access away, the
     * other restores what somebody already had — and a dialog in front of the
     * harmless direction is one people learn to tap through, which is what
     * stops the other one working.
     */
    mocks.team.current = [MANI, { ...MILAN, active: false }];
    mocks.setActive.mockResolvedValue({ ...MILAN, active: true });
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Let them back in' }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    return waitFor(() => {
      expect(mocks.setActive).toHaveBeenCalledWith({ id: MILAN.id, active: true });
    });
  });

  it('says on the row that somebody is suspended', () => {
    // Said rather than greyed out: a dimmed row reads as "loading" or "you
    // cannot touch this", and this row is the one place it can be lifted.
    mocks.team.current = [MANI, { ...MILAN, active: false }];
    settings();
    expect(within(roleList()).getByText(/suspended/)).toBeInTheDocument();
  });

  it('offers nothing to suspend on your own row', () => {
    /*
     * `set_user_active` refuses it, so offering it is notes §6 at its
     * plainest: a control whose only effect is locking yourself out of the app
     * you are holding, recoverable only by somebody else.
     */
    mocks.team.current = [MANI, { ...MILAN, role: 'owner' as const }];
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Mani/ }));
    expect(screen.queryByRole('button', { name: 'Suspend this account' })).not.toBeInTheDocument();
  });

  it('shows the database\u2019s sentence when it refuses', () => {
    // "That is the only owner." Every refusal in `set_user_active` is written
    // to be read by a person.
    mocks.setActive.mockRejectedValue(
      new Error('That is the only owner. Make somebody else the owner first.'),
    );
    settings();
    fireEvent.click(within(roleList()).getByRole('button', { name: /Change Milan/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Suspend this account' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Suspend' }),
    );

    return screen.findByText(/only owner/).then((node) => {
      expect(node).toBeInTheDocument();
    });
  });

  it('will not offer to demote the only owner', () => {
    /*
     * Stated before the tap, unlike the other four refusals in
     * `set_user_role`. Those are conditions on rows that are not on this list
     * — a builder, a shop — so there is no button to leave out. This one is a
     * condition on a row that IS here, and a Change button on the only owner
     * is a button whose entire job is to fail.
     */
    settings();
    const list = within(roleList());
    expect(list.queryByRole('button', { name: /Change Mani/ })).not.toBeInTheDocument();
    expect(list.getByText('The only owner')).toBeInTheDocument();
    /* And the rows that CAN change still have one, so the assertion above is
       about the last owner rather than about the button having disappeared. */
    expect(list.getByRole('button', { name: /Change Milan/ })).toBeInTheDocument();
  });
});

describe('what is printed on an invoice', () => {
  function documentSection() {
    return screen.getByText('Banking details').closest('section')!;
  }

  it('is not offered to a manager', () => {
    // `set_business_document` refuses a non-owner with 42501, so a form here
    // would be a form that cannot save. Notes §6.
    mocks.who.current = MILAN;
    settings();
    expect(screen.queryByText('Banking details')).not.toBeInTheDocument();
  });

  it('says in one line whose invoices these details go on', () => {
    // Rabindra's ask, 2026-12-03, naming the business that issues them.
    settings();
    expect(
      within(documentSection()).getByText(
        'Your banking details that will appear on Deli Delights invoices.',
      ),
    ).toBeInTheDocument();
  });

  it('asks only about the businesses that issue invoices', () => {
    /*
     * All four businesses come back from `useBusinesses`, and three of them
     * only ever RECEIVE bills. Offering to set bank details on GroceryMate
     * Hurstville would be offering something with nowhere to appear.
     */
    settings();
    const section = within(documentSection());
    expect(section.getByLabelText('Bank details for Deli Delights')).toBeInTheDocument();
    expect(
      section.queryByLabelText('Bank details for GroceryMate Hurstville'),
    ).not.toBeInTheDocument();
  });

  it('starts from what is stored', () => {
    settings();
    const section = within(documentSection());
    expect(section.getByLabelText('Bank details for Deli Delights')).toHaveValue(
      BUSINESSES[3]!.bank_details,
    );
  });

  it('will not save until something has changed', () => {
    // A button that is always pressable is a button you press hopefully.
    settings();
    expect(within(documentSection()).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('saves both blocks together', async () => {
    settings();
    const section = within(documentSection());
    fireEvent.change(section.getByLabelText('Contact block for Deli Delights'), {
      target: { value: '1 New Road\nParramatta' },
    });
    fireEvent.click(section.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.setDocument).toHaveBeenCalled());
    expect(mocks.setDocument.mock.calls[0]![0]).toMatchObject({
      id: BUSINESSES[3]!.id,
      contactBlock: '1 New Road\nParramatta',
      // Unchanged, and sent anyway: the function writes both columns, so
      // sending only the edited one would blank the other.
      bankDetails: BUSINESSES[3]!.bank_details,
    });
  });

  it('says what the database said when it refuses', async () => {
    mocks.setDocument.mockRejectedValue(
      new Error('Only the owner can change what is printed on an invoice.'),
    );
    settings();
    const section = within(documentSection());
    fireEvent.change(section.getByLabelText('Contact block for Deli Delights'), {
      target: { value: 'x' },
    });
    fireEvent.click(section.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.getByText(/Only the owner can change what is printed/)).toBeInTheDocument(),
    );
  });
});
