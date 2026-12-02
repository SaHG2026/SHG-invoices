-- ===========================================================================
-- CATCH_UP_031 — nobody deletes a row except the wipe
--
-- Run this in the Supabase SQL editor. Safe to run more than once.
--
-- It deletes NOTHING and changes no data. It takes one permission away and
-- then shows a table. Read the table it returns at the end: every row should
-- say ok.
--
-- ORDER: any time. No deploy goes with it — the app never deletes a row
-- except a phone's own push subscription, which this keeps.
--
-- ---------------------------------------------------------------------------
-- Why
--
-- Rule 5 is "nothing is ever deleted", and the app keeps it: there is no
-- delete button anywhere, only void and deactivate. But the database did not
-- keep it. `member_all` on invoices, suppliers, notes, customers, sales
-- invoices, their lines and products is `for all`, and `for all` includes
-- DELETE — so an owner, manager or builder could delete rows with a request
-- crafted by hand, outside the app. ARCHITECTURE §33.1 accepted that; the
-- client has now asked for it closed (2026-12-02).
--
-- ---------------------------------------------------------------------------
-- How: a privilege, not a policy
--
-- The policies are left exactly as they are. Recreating seven `for all`
-- policies as three each is twenty-one chances to get one wrong on a live
-- database, and it would also have to be remembered by every policy written
-- after it. A missing privilege is checked BEFORE any policy is looked at, so
-- taking DELETE away from `authenticated` and `anon` refuses every delete from
-- the app's own roles, whatever any policy says.
--
-- TRUNCATE goes too. Supabase grants it by default, and TRUNCATE ignores row
-- level security entirely. Nothing in the app can send one today; there is no
-- reason to keep a permission whose only use is emptying a table.
--
-- ---------------------------------------------------------------------------
-- What still deletes, on purpose
--
-- 1. **The wipe.** `wipe_everything` is SECURITY DEFINER, so it runs as its
--    owner (the account that created it in this editor), which owns the
--    tables and is not touched here. Its four acts and the phrase are
--    unchanged. Row 4 below proves the owner still holds DELETE.
-- 2. **A phone's own push subscription.** Turning notifications off in
--    Settings deletes that phone's row (`lib/queries/push.ts`), and the
--    policy already limits it to your own. Kept.
-- 3. **Logos and photographs** live in Storage, not in these tables, and are
--    untouched — a picture is not a record (§30.2).
-- 4. **Anybody signed in to the Supabase dashboard.** That is the owner's
--    account and cannot be fenced from inside the database. Its protection is
--    the dashboard password.
--
-- ---------------------------------------------------------------------------
-- Tables added later
--
-- The loop covers every table and view in `public` today, by asking the
-- catalogue rather than from a hand-written list (a list is a table nothing
-- checks, the day it is forgotten). For tables created LATER, §2 changes the
-- default so they are born without DELETE too. A future table that genuinely
-- needs delete must grant it by name — an allowlist, like every role check
-- here.
-- ===========================================================================


-- ===========================================================================
-- §1 — take DELETE and TRUNCATE away from the app's roles
-- ===========================================================================
do $do$
declare
  r record;
begin
  for r in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p', 'v', 'm', 'f')   -- tables, partitions, views
  loop
    execute format('revoke truncate on table public.%I from anon, authenticated', r.relname);

    if r.relname <> 'push_subscriptions' then
      execute format('revoke delete on table public.%I from anon, authenticated', r.relname);
    end if;
  end loop;
end
$do$;

-- The one table that keeps it, restated so the file says so rather than
-- implying it by omission. Signed-in only; never anon.
grant  delete on table public.push_subscriptions to   authenticated;
revoke delete on table public.push_subscriptions from anon;


-- ===========================================================================
-- §2 — tables created later are born without it
--
-- Supabase's default is "grant all on every new table to anon and
-- authenticated". This removes DELETE and TRUNCATE from that default for
-- tables created by this account (the one that runs this editor) in `public`.
-- ===========================================================================
alter default privileges in schema public
  revoke delete, truncate on tables from anon, authenticated;


-- ===========================================================================
-- §3 — checks that RAISE (a notice would be invisible here — §59)
-- ===========================================================================
do $do$
declare
  v_leaks text;
  v_owner name;
begin
  -- Any table or view, other than push_subscriptions, an app role can delete from.
  select string_agg(c.relname || ' (' || g.role || ')', ', ' order by c.relname)
    into v_leaks
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) as g(role)
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and (   (has_table_privilege(g.role, c.oid, 'DELETE')
              and not (c.relname = 'push_subscriptions' and g.role = 'authenticated'))
          or has_table_privilege(g.role, c.oid, 'TRUNCATE'));

  if v_leaks is not null then
    raise exception 'still deletable by an app role: %', v_leaks;
  end if;

  -- The wipe must still be able to do its job.
  select pg_get_userbyid(p.proowner) into v_owner
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'wipe_everything';

  if v_owner is null then
    raise exception 'wipe_everything was not found';
  end if;

  if not has_table_privilege(v_owner, 'public.invoices', 'DELETE') then
    raise exception 'the wipe''s owner (%) can no longer delete invoices — the wipe would fail', v_owner;
  end if;
end
$do$;


-- ===========================================================================
-- §4 — what to read. Every row should say ok.
-- ===========================================================================
select n, what, result
from (
  select 1 as n,
         'tables an app role can still delete from' as what,
         coalesce((select string_agg(c.relname, ', ' order by c.relname)
                     from pg_class c
                     join pg_namespace ns on ns.oid = c.relnamespace
                    where ns.nspname = 'public'
                      and c.relkind in ('r', 'p', 'v', 'm', 'f')
                      and c.relname <> 'push_subscriptions'
                      and (   has_table_privilege('authenticated', c.oid, 'DELETE')
                           or has_table_privilege('anon', c.oid, 'DELETE'))),
                  'ok — none, checked '
                  || (select count(*)::text
                        from pg_class c
                        join pg_namespace ns on ns.oid = c.relnamespace
                       where ns.nspname = 'public'
                         and c.relkind in ('r', 'p', 'v', 'm', 'f'))
                  || ' tables and views') as result

  union all
  select 2, 'tables an app role can still truncate',
         coalesce((select string_agg(c.relname, ', ' order by c.relname)
                     from pg_class c
                     join pg_namespace ns on ns.oid = c.relnamespace
                    where ns.nspname = 'public'
                      and c.relkind in ('r', 'p')
                      and (   has_table_privilege('authenticated', c.oid, 'TRUNCATE')
                           or has_table_privilege('anon', c.oid, 'TRUNCATE'))),
                  'ok — none')

  union all
  select 3, 'a phone can still switch its own notifications off',
         case when has_table_privilege('authenticated', 'public.push_subscriptions', 'DELETE')
              then 'ok' else 'MISSING — turning push off in Settings will fail' end

  union all
  select 4, 'the wipe can still delete',
         case when has_table_privilege(
                     (select pg_get_userbyid(p.proowner) from pg_proc p
                        join pg_namespace ns on ns.oid = p.pronamespace
                       where ns.nspname = 'public' and p.proname = 'wipe_everything'),
                     'public.invoices', 'DELETE')
              then 'ok' else 'MISSING — the wipe would fail' end
) checks
order by n;
