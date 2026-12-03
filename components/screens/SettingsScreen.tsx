'use client';

import Link from 'next/link';
import type { Route } from 'next';
import type { Business, Profile } from '@/lib/types';
import { useEffect, useId, useState } from 'react';
import { AppChrome } from '@/components/app/AppChrome';
import { PushSwitch } from '@/components/app/PushSwitch';
import { PasswordChange } from '@/components/app/PasswordChange';
import { ExportSection } from '@/components/app/ExportSection';
import { WipeSection } from '@/components/app/WipeSection';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useIsOnline, useQueuedWriteCount } from '@/lib/offline/pending';
import { useQueryClient } from '@tanstack/react-query';
import { PersonChip } from '@/components/ui/PersonChip';
import { useToast } from '@/components/ui/Toast';
import {
  useCurrentProfile,
  useSetUserRole,
  useSignOut,
  useChangeableRoles,
  useSetUserActive,
  useUpdateNotifyPreference,
  useUpdateReminderTime,
} from '@/lib/queries/session';
import { useBusinesses, useSetBusinessDocument } from '@/lib/queries/reference';
import { formatTime, isTimeStr } from '@/lib/date';
import { clearAllLockState, hasPin, pinAvailable } from '@/lib/pin';
import { isFullMember, isOwner, isStaff, STAFF_HOME, TIER_LABEL } from '@/lib/staff';
import { PIN_LENGTH, SALES_INVOICE_CODES } from '@/lib/constants';
import { buildLabel } from '@/lib/build-label';

/**
 * Settings.
 *
 * The menu needed somewhere to send Settings, and the three things that were
 * hiding behind a tap on the header chip — who you are, the design tokens,
 * signing out — were already a settings screen wearing a dropdown. Now they
 * have a page, and the notification preference finally has somewhere to live:
 * ARCHITECTURE §8.1 gave every person the right to change it and nothing in
 * the app has ever offered them the switch.
 *
 * The switch covers new invoices and nothing else. Being told when a bill is
 * PAID is Mani's alone, by the client's decision, and it is deliberately not a
 * preference on this screen — ARCHITECTURE §26. Everyone still sees every
 * payment in History and in the bell; this governs only what a phone
 * interrupts you for.
 *
 * The copy is one line per control on purpose. It read like an explanation of
 * itself, and a settings screen that argues its own case is one nobody
 * finishes reading.
 *
 * What is deliberately not here: anything about anybody else. `role` is not a
 * permission (§8.1), there is no admin, and the only row a person can update
 * is their own — enforced by an RLS policy and a column grant, not by which
 * controls this screen renders. The interface is never the enforcement layer.
 */
export function SettingsScreen() {
  const toast = useToast();
  const { data: profile } = useCurrentProfile();
  const signOut = useSignOut();
  const updateNotify = useUpdateNotifyPreference();
  const updateReminder = useUpdateReminderTime();

  // What is still waiting to send, and whether it could. Both are live, so the
  // sign-out question below answers itself when the signal comes back.
  const queued = useQueuedWriteCount();
  const online = useIsOnline();
  const queryClient = useQueryClient();

  // Storage cannot be read during render without breaking hydration.
  const [lock, setLock] = useState<{ supported: boolean; set: boolean } | null>(null);

  useEffect(() => {
    if (!profile) return;
    setLock({ supported: pinAvailable(), set: pinAvailable() && hasPin(profile.id) });
  }, [profile]);

  /*
   * Where "back" goes. A venue account has never seen the dashboard and
   * cannot — `VenueGate` sends it to its own screen and `is_member()` would
   * refuse the data anyway — so a back link pointing at `/` would bounce off a
   * redirect and land somewhere it did not name.
   */
  const backHref = isStaff(profile) ? STAFF_HOME : ('/' as Route);

  /*
   * Declared ABOVE the early return, and that is not tidiness.
   *
   * It used to sit two hundred lines below `if (!profile) return ...`, so on a
   * render where the profile had not arrived this hook was never called, and
   * on the next one it was. React counts hooks: going from fewer to more
   * between renders is "Rendered more hooks than during the previous render",
   * and it throws.
   *
   * It never fired in practice because `useCurrentProfile` is usually already
   * cached by the time Settings mounts — the drawer and the header both read
   * it. Landing on /settings cold, or refreshing while on it, is the path that
   * would have crashed.
   *
   * Found by the linter that ran on this codebase for the first time during
   * the Next 16 upgrade (§55.5). Nothing about the upgrade caused it.
   */
  const [askingSignOut, setAskingSignOut] = useState(false);

  if (!profile) {
    return (
      <AppChrome back={{ href: '/' as Route, label: 'Invoices' }}>
        <h1 className="text-h1 text-ink">Settings</h1>
        <p className="mt-2 text-sm text-muted">Loading…</p>
      </AppChrome>
    );
  }

  /**
   * The daily reminder, set to a time or turned off.
   *
   * Null is off, and the field is the switch — there is no separate checkbox,
   * because a time and an enabled flag are two values describing three states
   * when two are real, and they can disagree.
   *
   * An empty `<input type="time">` reports `''`, which is exactly the "off"
   * the column wants, so the two agree without a translation step. Anything
   * else that is not a real 'HH:MM' is refused rather than sent — a browser
   * that produced '8:5' would otherwise store a time nothing can read back.
   */
  async function setReminder(raw: string) {
    if (!profile) return;
    const value = raw === '' ? null : raw;
    if (value !== null && !isTimeStr(value)) return;

    try {
      await updateReminder.mutateAsync({ id: profile.id, time: value });
      toast.show(
        value === null
          ? 'Daily reminder off.'
          : `Reminder set for ${formatTime(value)}, every day.`,
      );
    } catch {
      toast.show('Couldn’t save that. It stays as it was.', 'problem');
    }
  }

  async function toggleNotify(notify: boolean) {
    if (!profile) return;
    try {
      await updateNotify.mutateAsync({ id: profile.id, notify });
      toast.show(notify ? 'You’ll be told about new invoices.' : 'Notifications off.');
    } catch {
      // The switch snaps back on its own — it renders from the query, and the
      // query was never changed. Saying why matters more than saying it failed.
      toast.show('Couldn’t save that. It stays as it was.', 'problem');
    }
  }


  /**
   * Never sign out quietly over the top of unsent work.
   *
   * With nothing queued this is the plain sign-out it always was. With
   * something queued it asks first, because the alternative is an invoice
   * disappearing after the app promised to send it — which is the one thing
   * this app is built never to do.
   *
   * Resuming first, when there is signal: the queue usually drains in the time
   * it takes to read the question, and a question that answers itself is
   * better than one somebody has to think about.
   */
  function pressedSignOut() {
    if (queued === 0) {
      signOut.mutate();
      return;
    }
    if (online) void queryClient.resumePausedMutations();
    setAskingSignOut(true);
  }

  /**
   * Clearing the lock, then a full navigation rather than a router push.
   *
   * The gate reads storage once, in an effect keyed on the profile, so
   * changing what is in storage underneath it changes nothing until the tree
   * remounts. And `clearAllLockState` rather than `clearPin`: the PIN and the
   * "already unlocked" flag are two halves of one fact, and the last time they
   * had two owners, signing back in walked straight past the lock.
   */
  function changePin() {
    clearAllLockState();
    window.location.href = '/';
  }

  return (
    <AppChrome back={{ href: backHref, label: 'Invoices' }}>
      <h1 className="text-h1 mb-4 text-ink">Settings</h1>

      <section className="mb-4 flex items-center gap-3 rounded-sm border border-edge bg-card p-4">
        <PersonChip profile={profile} size="lg" />
        <span className="min-w-0">
          <span className="block truncate text-base text-ink">{profile.display_name}</span>
          <span className="block truncate text-xs text-muted">
            {/*
              A venue is a shop, not a person with a job title. Saying
              "Sagarmatha Holdings" to whoever is on shift at Parramatta names
              the wrong thing entirely — the useful fact is which login this
              phone is signed in as, because it is shared.
            */}
            {isStaff(profile)
              ? 'Shop login · shared'
              : /*
                 * The title, not the role.
                 *
                 * `role` said "owner" for two of the four and nothing for the
                 * other two, which is a permission leaking into a place that
                 * wanted a job. `profiles.title` is the fact being asked for
                 * (CATCH_UP_016 §4), and it falls back to the company name
                 * alone rather than to a role — a person with no title yet
                 * should read as unremarkable, not as less senior.
                 */
                `Sagarmatha Holdings${profile.title ? ` · ${profile.title}` : ''}`}
          </span>
        </span>
      </section>

      {/*
        Not shown to a venue. CATCH_UP_010 §6 turned both push audiences into
        allowlists of `member` and `owner`, so a shop switching this on would
        change a flag that no view reads and no notification would ever arrive.
        Notes §6: the interface should not offer what it cannot do.
      */}
      {isStaff(profile) ? null : (
      <section className="mb-4 rounded-sm border border-edge bg-card p-4">
        <p className="mb-2 text-xs uppercase tracking-widest text-muted">Notifications</p>

        <label className="flex items-start gap-3 text-sm text-ink">
          <input
            type="checkbox"
            checked={profile.notify_on_new_invoice}
            disabled={updateNotify.isPending}
            onChange={(event) => void toggleNotify(event.target.checked)}
            className="mt-0.5 size-4 shrink-0"
          />
          <span>Notify me when a new invoice is added</span>
        </label>

        {/*
          The reminder. Asked for after real use: "an option to send the
          managements an alert at a time of their choosing, as a reminder to
          check today's invoices."

          Under the per-invoice switch and above the per-device one, which is
          the order the three of them read: whether I am told about other
          people's work, when I am reminded about my own, and which of my
          phones rings. All three are one person's own settings.

          It sends every day whether or not anything happened — a reminder that
          appears only when there is news is an alert, and "nothing logged
          today" is how you find out a shop forgot.
        */}
        <div className="mt-4 border-t border-hairline pt-4">
          <label
            className="mb-1 block text-sm text-ink"
            htmlFor="reminder-time"
          >
            Remind me to check the day’s invoices
          </label>
          <div className="flex items-center gap-2">
            <input
              id="reminder-time"
              type="time"
              value={profile.reminder_time ?? ''}
              disabled={updateReminder.isPending}
              onChange={(event) => void setReminder(event.target.value)}
              className="figure-date touch rounded-sm border border-hairline bg-card px-3 text-base text-ink outline-none focus:border-action disabled:opacity-50"
            />
            {profile.reminder_time ? (
              <button
                type="button"
                onClick={() => void setReminder('')}
                disabled={updateReminder.isPending}
                className="touch rounded-full border border-hairline px-3 text-sm text-muted disabled:opacity-50"
              >
                Turn off
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted">
            {profile.reminder_time
              ? `Every day at ${formatTime(profile.reminder_time)}, Sydney time.`
              : 'Off. Set a time and you’ll get one notification a day.'}
          </p>
        </div>

        <PushSwitch profileId={profile.id} />
      </section>
      )}

      {/*
        Who can do what. CATCH_UP_019 §6, and owner-only.

        A manager is not shown this at all rather than shown it greyed out.
        Every button on it would come back 42501 — `set_user_role` refuses a
        non-owner before it looks at anything else — and notes §6 is that the
        interface should not offer what it cannot do.

        The builder is not in `useTeam()` and so is not on this list, which is
        §44.2 exactly: hidden from lists, honest about actions. He also cannot
        be changed FROM here even if a row for him were somehow rendered — the
        function refuses a builder row, because an owner able to demote the
        builder can lock the builder out of the app he maintains.
      */}
      {isOwner(profile) ? <RoleSection me={profile} /> : null}

      {/*
        What is printed on an invoice. CATCH_UP_020, §47.

        Owner-only, like the list above it and for the same reason:
        `set_business_document` refuses anybody else with 42501, so offering a
        manager a form that cannot save is notes §6 failing.
      */}
      {isOwner(profile) ? <InvoiceDocumentSection /> : null}

      {/*
        Export. J4, ARCHITECTURE §49.

        Shown to a manager as well as an owner, and that is deliberate. Every
        row in these files is a row they can already read on a screen; the file
        is the same information in a format a spreadsheet can open, so making
        it owner-only would be a permission invented by the interface rather
        than one the database holds — which is the thing lib/staff.ts exists to
        stop.

        Not shown to a shop. A venue reads its own invoices through
        `staff_invoices` and nothing else, so this would produce three files,
        two of them empty and one of them short, with no explanation on the
        screen for why.
      */}
      {isFullMember(profile) ? <ExportSection /> : null}

      {/*
        Only shown to whoever maintains the app, who is the only person who can
        change a picture — the three of them are users, not editors. A row
        that opens a screen where every button is missing is worse than no row
        — notes §6, the interface should not offer what it cannot do.
      */}
      {profile.role === 'builder' ? (
        <section className="mb-4 rounded-sm border border-edge bg-card p-4">
          <p className="mb-2 text-xs uppercase tracking-widest text-muted">Pictures</p>
          <Link href={'/brand' as Route} className="touch flex items-center text-base text-action">
            Logos and photographs
          </Link>
        </section>
      ) : null}

      <section className="mb-4 rounded-sm border border-edge bg-card p-4">
        <p className="mb-2 text-xs uppercase tracking-widest text-muted">This device</p>

        {lock === null ? (
          <p className="text-sm text-muted">Checking…</p>
        ) : !lock.supported ? (
          <p className="text-sm text-muted">
            No PIN on this address — it needs https. Your sign-in still applies.
          </p>
        ) : (
          <>
            <p className="text-sm text-ink">
              {lock.set ? `${PIN_LENGTH}-digit PIN set.` : 'No PIN on this device.'}
            </p>
            <button
              type="button"
              onClick={changePin}
              className="touch mt-2 flex items-center text-sm text-action"
            >
              {lock.set ? 'Change PIN' : 'Set a PIN'}
            </button>
          </>
        )}
      </section>

      {/* mb-4 like every other card: without it, Clear all records sat
          flush against this one (found 2026-12-03). */}
      <section className="mb-4 rounded-sm border border-edge bg-card p-4">
        <p className="mb-1 text-xs uppercase tracking-widest text-muted">Account</p>

        <PasswordChange />

        {/*
          The token specimen is a builder's page. It was reachable by everyone
          when everyone was one of four people who would never tap it; a shop
          phone is a different audience, and a screen full of colour swatches
          is noise on it.
        */}
        {profile.role === 'builder' ? (
          <Link href={'/specimen' as Route} className="touch flex items-center text-sm text-action">
            Design tokens
          </Link>
        ) : null}
        <button
          type="button"
          onClick={pressedSignOut}
          disabled={signOut.isPending}
          className="touch flex w-full items-center text-left text-sm text-action disabled:opacity-40"
        >
          {signOut.isPending ? 'Signing out…' : 'Sign out'}
        </button>
        <p className="mt-1 text-xs text-muted">Signing out clears the PIN on this device.</p>
      </section>

      {/*
        Signing out clears this device, including anything still waiting to
        send. That is the right thing to do and the wrong thing to do quietly:
        somebody was told their invoice would go when the signal came back.

        So the count is put in front of them, and it is live — if the wifi
        returns while the question is on screen the queue drains, the count
        reaches zero, and this closes itself rather than making somebody answer
        a question that has stopped being true.
      */}
      <ConfirmDialog
        open={askingSignOut && queued > 0}
        title={
          queued === 1
            ? 'One invoice hasn’t sent yet'
            : `${queued} things haven’t sent yet`
        }
        points={[
          online
            ? 'You have signal, so this should clear by itself in a moment. Waiting is the safe option.'
            : 'This phone has no signal. Nothing can be sent until it comes back.',
          'Signing out clears this device, and anything still waiting is lost.',
        ]}
        question="Sign out anyway?"
        confirmLabel="Sign out anyway"
        cancelLabel="Wait"
        onConfirm={() => {
          setAskingSignOut(false);
          signOut.mutate();
        }}
        onCancel={() => setAskingSignOut(false)}
      />

      {/*
        And the one thing that undoes all of it. J4, ARCHITECTURE §49.5.

        Owner only, like the role list and the invoice document above it, and
        for the same reason: `wipe_everything` refuses anybody else with 42501,
        so offering a manager four steps ending in a refusal is notes §6
        failing at the worst possible moment.

        Last on the page but for the build stamp, deliberately. Nobody comes to
        Settings to clear the records, and a control that empties the database
        should not be passed on the way to the notification switch.
      */}
      {isOwner(profile) ? <WipeSection /> : null}

      {/*
        Which build this phone is running.
        
        Added after a deploy silently did not reach the live URL, and two
        rounds were spent on "it still says the old thing" before anybody
        checked. Nothing on any screen said which version it was; the answer
        came from fetching the stylesheet and comparing a border radius.
        
        Deliberately the last thing on the page and deliberately dull. Nobody
        needs it until somebody asks "did that go out", and then it is the
        whole answer. "Version 122 · 1a2b3c4": a number to say, then the
        commit to check (§68).
      */}
      <p className="mt-6 text-center text-xs text-muted">
        {buildLabel(process.env.NEXT_PUBLIC_BUILD_NUMBER, process.env.NEXT_PUBLIC_BUILD_STAMP)}
      </p>
    </AppChrome>
  );
}


type Tier = 'owner' | 'manager' | 'assistant';

/**
 * In order of what somebody may do, most to least.
 *
 * Not alphabetical, and not the order the database happens to return: a row of
 * pills is read left to right, and a list of permissions that does not descend
 * is one somebody has to think about to compare.
 */
const TIERS: readonly Tier[] = ['owner', 'manager', 'assistant'];

/** Who does what, behind the (i) on Hierarchy. In the order of `TIERS`. */
const HIERARCHY: readonly [Tier, string][] = [
  ['owner', 'Everything, including marking bills paid, recording money received and changing this list.'],
  ['manager', 'Reviews, edits and voids invoices, and looks after suppliers, customers and products. Cannot mark anything paid.'],
  ['assistant', 'Logs invoices, nothing more.'],
];

/**
 * The tier a row is showing.
 *
 * `useChangeableRoles` already refuses a builder and a shop login, so nothing
 * outside these three can reach this list -- but the fallback is `manager`
 * rather than a crash, because a settings screen that throws on an unexpected
 * role is a settings screen nobody can use to FIX the unexpected role.
 */
function tierOf(person: Profile): Tier {
  return person.role === 'owner' || person.role === 'assistant' ? person.role : 'manager';
}

/** "an owner", "a manager". One place, so the toast and the title agree. */
function article(tier: Tier): string {
  return tier === 'owner' || tier === 'assistant' ? 'an' : 'a';
}

/**
 * What changes, in the words of the thing being lost or gained.
 *
 * Written per destination rather than as a diff between two tiers. A diff
 * would be more precise and much harder to read at the moment somebody is
 * deciding -- and the destination is the fact that matters: what will this
 * person be able to do tomorrow.
 */
function consequences(to: Tier, isMe: boolean): React.ReactNode[] {
  if (to === 'owner') {
    return [
      <>They will be able to mark bills paid and record money received.</>,
      <>They will be able to change this list, including your own place on it.</>,
    ];
  }
  if (to === 'manager') {
    return [
      <>
        They can review, edit and void invoices, and manage suppliers, customers and products.
      </>,
      <>
        They cannot mark anything paid.
        {isMe ? ' That includes you, from the moment you tap this.' : ''}
      </>,
    ];
  }
  return [
    <>They can add invoices for every business, and see what has been paid.</>,
    <>
      They cannot review, edit or void anything, and cannot touch suppliers, customers,
      products or Deli’s invoices.
      {isMe ? ' That includes you, from the moment you tap this.' : ''}
    </>,
  ];
}

/**
 * Promote and demote, the only screen that can.
 *
 * ---------------------------------------------------------------------------
 * Three tiers on the list, not five.
 *
 * `useChangeableRoles()` is the allowlist of rows `set_user_role` will accept
 * — owner, manager and assistant — so the builder and both shop logins are
 * absent, which is what the database refuses to change anyway. The list and
 * the function agree by construction rather than by both remembering the same
 * two exceptions.
 *
 * It is deliberately NOT `useTeam()`, which this used before the fourth tier
 * existed. That list means "people who run the businesses", and an assistant
 * does not — but a demoted person who fell off this list would have no way
 * back except Supabase, so the two questions got two predicates. §52.
 *
 * The last owner is the one refusal this screen states BEFORE tapping. The
 * others are conditions on rows that are not here; this one is a condition on
 * a row that is, and "Make manager" on the only owner is a button whose entire
 * job is to fail.
 * ---------------------------------------------------------------------------
 */
function RoleSection({ me }: { me: Profile }) {
  const toast = useToast();
  const { data: team = [] } = useChangeableRoles();
  const setRole = useSetUserRole();

  /* Which row is showing its choices. One at a time: three sets of pills open
     at once is a list nobody can read. */
  const [open, setOpen] = useState<string | null>(null);
  const [changing, setChanging] = useState<{ person: Profile; to: Tier } | null>(null);
  const [suspending, setSuspending] = useState<Profile | null>(null);
  const setActive = useSetUserActive();
  const [explaining, setExplaining] = useState(false);
  const explainedId = useId();

  const owners = team.filter((person) => person.role === 'owner');

  /**
   * Letting somebody back in needs no confirmation, and suspending does.
   *
   * The two are not symmetrical: one takes access away and the other restores
   * what somebody already had. A dialog in front of the harmless direction is
   * a dialog people learn to tap through, which is what makes the one in front
   * of the other direction stop working.
   */
  async function reinstate(person: Profile) {
    try {
      await setActive.mutateAsync({ id: person.id, active: true });
      setOpen(null);
      toast.show(`${person.display_name} can sign in again.`);
    } catch (error) {
      toast.show(error instanceof Error ? error.message : 'Couldn’t do that.', 'problem');
    }
  }

  async function apply() {
    if (!changing) return;
    const { person, to } = changing;
    try {
      await setRole.mutateAsync({ id: person.id, role: to });
      setChanging(null);
      setOpen(null);
      toast.show(`${person.display_name} is now ${article(to)} ${TIER_LABEL[to].toLowerCase()}.`);
    } catch (error) {
      /*
       * The database's own sentence, not one of ours.
       *
       * Every refusal in `set_user_role` is written to be read by a person --
       * "That is the only owner. Make somebody else the owner first." A house
       * message here would replace specific reasons with one vague one, and
       * the specific reason is the whole value.
       */
      setChanging(null);
      toast.show(error instanceof Error ? error.message : 'Couldn\u2019t change that.', 'problem');
    }
  }

  return (
    <section className="mb-4 rounded-sm border border-edge bg-card p-4">
      {/*
        "Hierarchy", with who does what behind an (i), at Rabindra's ask
        (2026-12-03). The explanation was a paragraph read every visit by the
        one person who already knows it. Shut by default, and the button says
        whether it is open (aria-expanded).
      */}
      <div className="mb-1 flex items-center justify-between">
        <p className="text-xs uppercase tracking-widest text-muted">Hierarchy</p>
        <button
          type="button"
          onClick={() => setExplaining((shown) => !shown)}
          aria-expanded={explaining}
          aria-controls={explainedId}
          aria-label="Who does what"
          /* A 44px target around a 24px mark, pulled into the heading's line
             so the row is no taller than the heading. */
          className="touch -my-3 -mr-3 flex items-center justify-center text-action"
        >
          <span
            aria-hidden
            className="flex h-6 w-6 items-center justify-center rounded-full border border-current text-xs font-medium"
          >
            i
          </span>
        </button>
      </div>

      {explaining ? (
        <dl id={explainedId} className="mb-3 mt-2 rounded-sm bg-action-bg px-3 py-2 text-sm">
          {HIERARCHY.map(([tier, does]) => (
            <div key={tier} className="py-1">
              <dt className="inline font-medium text-ink">{TIER_LABEL[tier]}: </dt>
              <dd className="inline text-ink">{does}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      <ul>
        {team.map((person) => {
          const tier = tierOf(person);
          /* The refusal stated in advance. Demoting the only owner leaves
             nobody who can promote anybody, and no way back except a
             hand-written statement. */
          const lastOwner = tier === 'owner' && owners.length <= 1;
          const showing = open === person.id;

          return (
            <li key={person.id} className="border-b border-hairline py-2 last:border-b-0">
              <div className="flex items-center gap-3">
                <PersonChip profile={person} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">
                    {person.display_name}
                    {person.id === me.id ? ' \u00b7 you' : ''}
                  </span>
                  <span className="block text-xs text-muted">
                    {TIER_LABEL[tier]}
                    {/*
                      Said on the row rather than by greying it out. A dimmed
                      row reads as "loading" or "you cannot touch this", and
                      this row is the ONE place a suspension can be lifted —
                      it has to look reachable.
                    */}
                    {person.active ? '' : ' · suspended'}
                  </span>
                </span>

                {lastOwner ? (
                  <span className="shrink-0 text-xs text-muted">The only owner</span>
                ) : (
                  <button
                    type="button"
                    disabled={setRole.isPending}
                    onClick={() => setOpen(showing ? null : person.id)}
                    aria-expanded={showing}
                    /*
                     * Named for the row, not just for itself. Every one of
                     * these says "Change", so the visible label cannot tell
                     * two of them apart -- for a screen reader, for a test, or
                     * for anybody who has tabbed onto one.
                     */
                    aria-label={`Change ${person.display_name}\u2019s role`}
                    className="touch shrink-0 rounded-full border border-hairline bg-card px-3 text-sm text-action disabled:opacity-40"
                  >
                    Change
                  </button>
                )}
              </div>

              {/*
                The tiers, under the row they belong to.

                Not a modal. §46.1's lesson was that a control which edits a
                panel belongs inside the panel it edits -- and the thing being
                changed here is the line one row above these pills. A dialog
                would take the name off the screen at the moment somebody is
                deciding about that person.

                There were two tiers and one destination, so a button could
                name it. There are three now, so it cannot: "Change" opens the
                choice and the confirmation states the consequence.
              */}
              {showing ? (
                <>
                <div
                  className="mt-2 flex flex-wrap gap-2 pl-11"
                  role="group"
                  aria-label={`Role for ${person.display_name}`}
                >
                  {TIERS.map((option) => {
                    const current = option === tier;
                    return (
                      <button
                        key={option}
                        type="button"
                        /* The tier somebody already holds is shown and not
                           offered. A button whose entire job is to write the
                           value that is already there is notes §6 twice over:
                           it does nothing, and it looks like it does. */
                        disabled={current || setRole.isPending}
                        aria-current={current}
                        onClick={() => setChanging({ person, to: option })}
                        className={`touch rounded-full border px-3 text-sm ${
                          current
                            ? 'border-action bg-action text-action-text'
                            : 'border-hairline bg-card text-ink'
                        } disabled:opacity-100`}
                      >
                        {TIER_LABEL[option]}
                      </button>
                    );
                  })}
                </div>

                {/*
                  Suspension, under the tiers and separated from them.

                  A different question from the ones above it — those are
                  "what may this person do", this is "may they get in at all"
                  — and §54's function keeps them apart for the same reason.
                  Sharing the row of pills would make it look like a fourth
                  tier, which is exactly what it is not.

                  Absent on your own row, because `set_user_active` refuses it:
                  a control whose only effect is locking yourself out of the
                  app you are holding is notes §6 at its plainest.
                */}
                {person.id === me.id ? null : (
                  <div className="mt-2 pl-11">
                    <button
                      type="button"
                      disabled={setActive.isPending}
                      onClick={() => {
                        if (person.active) setSuspending(person);
                        else void reinstate(person);
                      }}
                      className="touch text-sm text-action disabled:opacity-40"
                    >
                      {person.active ? 'Suspend this account' : 'Let them back in'}
                    </button>
                  </div>
                )}
                </>
              ) : null}
            </li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={suspending !== null}
        title={suspending ? `Suspend ${suspending.display_name}?` : ''}
        points={
          suspending
            ? [
                <>They will be signed out and cannot get back in until you let them.</>,
                <>
                  Everything they entered stays exactly as it is, with their name on it. Nothing
                  is deleted.
                </>,
              ]
            : []
        }
        question="Shut them out for now?"
        confirmLabel="Suspend"
        onConfirm={async () => {
          const person = suspending;
          setSuspending(null);
          if (!person) return;
          try {
            await setActive.mutateAsync({ id: person.id, active: false });
            setOpen(null);
            toast.show(`${person.display_name} is suspended.`);
          } catch (error) {
            /* The database's own sentence — "That is the only owner." */
            toast.show(error instanceof Error ? error.message : 'Couldn’t do that.', 'problem');
          }
        }}
        onCancel={() => setSuspending(null)}
      />

      <ConfirmDialog
        open={changing !== null}
        title={
          changing
            ? `Make ${changing.person.display_name} ${article(changing.to)} ${TIER_LABEL[
                changing.to
              ].toLowerCase()}?`
            : ''
        }
        points={changing ? consequences(changing.to, changing.person.id === me.id) : []}
        question="Change what they can do?"
        confirmLabel={changing ? TIER_LABEL[changing.to] : ''}
        onConfirm={() => void apply()}
        onCancel={() => setChanging(null)}
      />
    </section>
  );
}


/**
 * The contact block and the bank details that go on an issued invoice.
 *
 * ---------------------------------------------------------------------------
 * Only the businesses that issue invoices, which today is Deli alone.
 *
 * `useBusinesses()` returns all four, and a settings screen offering to set
 * bank details on GroceryMate Hurstville would be offering something with
 * nowhere to appear: nothing in this app prints an invoice FROM a grocery, it
 * only logs the bills they receive. So this filters to the businesses that
 * have a sales-invoice document at all.
 *
 * Filtered by `SALES_INVOICE_CODES` rather than hard-coded to 'DDL' in a
 * condition, so the day a second business starts issuing, the constant is the
 * one thing that changes and this screen is already right.
 * ---------------------------------------------------------------------------
 *
 * Two textareas and no field structure, which is CATCH_UP_020's decision: an
 * address is not the same shape in two countries and a bank line is not the
 * same shape in two banks, so a form of named fields would decide both on
 * Deli's behalf and get one of them wrong. What is typed is what is printed.
 */
function InvoiceDocumentSection() {
  const { data: businesses = [] } = useBusinesses();
  const issuers = businesses.filter((entry) =>
    (SALES_INVOICE_CODES as readonly string[]).includes(entry.code),
  );

  if (issuers.length === 0) return null;

  return (
    <section className="mb-4 rounded-sm border border-edge bg-card p-4">
      {/* Renamed from "On your invoices" and cut to one line, at Rabindra's
          ask (2026-12-03). The business is named, so it is clear whose
          invoices these are. */}
      <p className="mb-1 text-xs uppercase tracking-widest text-muted">Banking details</p>
      <p className="mb-3 text-sm text-muted">
        {issuers.length === 1 && issuers[0]
          ? `Your banking details that will appear on ${issuers[0].name} invoices.`
          : 'Your banking details that will appear on your invoices.'}
      </p>
      {issuers.map((business) => (
        <IssuerForm
          key={business.id}
          business={business}
          /* Named only when there is more than one, because a heading over the
             single form somebody came here to fill in is a label repeating
             what the screen already said. */
          showName={issuers.length > 1}
        />
      ))}
    </section>
  );
}

function IssuerForm({ business, showName }: { business: Business; showName: boolean }) {
  const toast = useToast();
  const save = useSetBusinessDocument();

  /*
   * Seeded from the row and NOT re-synced to it.
   *
   * A `useEffect` putting the server value back into these boxes would wipe
   * what somebody was halfway through typing the moment any refetch landed --
   * the "the list was refreshing while you typed" failure. The row only
   * changes here, by this form, so there is nothing to re-sync from.
   */
  const [contact, setContact] = useState(business.contact_block ?? '');
  const [bank, setBank] = useState(business.bank_details ?? '');

  const dirty =
    contact !== (business.contact_block ?? '') || bank !== (business.bank_details ?? '');

  const box =
    'w-full rounded-sm border border-hairline bg-card px-3 py-2 text-base text-ink outline-none focus:border-action';

  return (
    <form
      className="border-t border-hairline pt-3 first:border-t-0 first:pt-0"
      onSubmit={async (event) => {
        event.preventDefault();
        try {
          await save.mutateAsync({
            id: business.id,
            contactBlock: contact,
            bankDetails: bank,
          });
          toast.show(`Saved. It will show on ${business.name} invoices.`);
        } catch (error) {
          /* The database's own sentence. `set_business_document` refuses a
             non-owner in words a person can read, and a house message here
             would replace a specific reason with a vague one. */
          toast.show(
            error instanceof Error ? error.message : 'Couldn’t save that.',
            'problem',
          );
        }
      }}
    >
      {showName ? <p className="mb-2 text-sm text-ink">{business.name}</p> : null}

      <label className="mb-3 block">
        <span className="mb-1 block text-xs uppercase tracking-widest text-muted">
          Contact block
        </span>
        <textarea
          aria-label={`Contact block for ${business.name}`}
          value={contact}
          onChange={(event) => setContact(event.target.value)}
          rows={3}
          placeholder={'Address\nPhone\nEmail'}
          className={box}
        />
      </label>

      <label className="mb-3 block">
        <span className="mb-1 block text-xs uppercase tracking-widest text-muted">
          Bank details
        </span>
        <textarea
          aria-label={`Bank details for ${business.name}`}
          value={bank}
          onChange={(event) => setBank(event.target.value)}
          rows={3}
          placeholder={'Account name\nBSB\nAccount number'}
          className={box}
        />
      </label>

      {/* Disabled until something has actually changed, so the button is a
          statement about the form rather than a thing to press hopefully. */}
      <button
        type="submit"
        disabled={!dirty || save.isPending}
        className="touch w-full rounded-full bg-action px-4 text-base font-medium text-action-text disabled:opacity-40"
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
}
