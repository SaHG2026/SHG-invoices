-- ===========================================================================
-- CATCH_UP_033 — void a Deli invoice, or correct it under the same number
--
-- Run BEFORE the deploy that carries it (ARCHITECTURE §65). Safe to run more
-- than once. It changes no existing invoice: it adds four columns (empty or
-- 1 for every row there today), narrows one unique index, and adds two
-- functions. The table it ends with should say ok on every row.
--
-- ---------------------------------------------------------------------------
-- What was asked
--
-- 2026-12-03, looking at a customer's "Owes us" figure: *"is it possible to
-- display the invoices that totalled to this, and be able to edit/delete
-- that?"* And for editing: *"void + new copy, but, it shouldn't be
-- cluttery. it replaces the old one and will show this new one whenever
-- looked up. But there should be a marker or an edit history button that
-- should allow us to see the edited version."*
--
-- So two things, and neither of them deletes anything (rule 5):
--
--  VOID — an invoice sent by mistake. Status 'void' with a reason, who and
--  when. It leaves "Owes us" and every total; the row stays for ever.
--
--  CORRECT — a wrong quantity, a wrong price. The old version is voided and
--  marked `replaced_by` the new one; the new one is issued under the SAME
--  invoice number with `revision` one higher. Looking up DDL-0004 finds the
--  current version; the earlier ones are kept, out of every list, reachable
--  from the current one's edit history. The customer's paper and the app
--  always agree about what DDL-0004 was at each point.
--
-- ---------------------------------------------------------------------------
-- Why the same number can be used twice
--
-- `sales_invoice_number_unique` refused any two rows sharing a number. It now
-- refuses any two that are not REPLACED: a replaced version steps out of the
-- index, so its replacement can take the number, and two live invoices can
-- still never claim the same one.
--
-- The order inside `correct_sales_invoice` depends on that: mark the old row
-- replaced first (out of the index), then insert the new one with its number.
-- `replaced_by` points at a row that does not exist yet at that moment, so
-- its foreign key is DEFERRABLE INITIALLY DEFERRED — checked at commit, when
-- it does.
-- ===========================================================================


-- ===========================================================================
-- §1 — the columns
-- ===========================================================================
alter table sales_invoices
  add column if not exists voided_at   timestamptz,
  add column if not exists voided_by   uuid references profiles(id),
  add column if not exists replaced_by uuid
    references sales_invoices(id) deferrable initially deferred,
  add column if not exists revision    integer not null default 1;

do $do$ begin
  alter table sales_invoices
    add constraint sales_revision_positive check (revision >= 1);
exception when duplicate_object then null;
end $do$;

-- Replaced means voided. A replaced version that still counted as owed would
-- be the same money twice in "Owes us".
do $do$ begin
  alter table sales_invoices
    add constraint sales_replaced_is_void check (replaced_by is null or status = 'void');
exception when duplicate_object then null;
end $do$;

-- One correction per version. Two replacements for one invoice would be two
-- "current" versions of DDL-0004.
create unique index if not exists sales_replaced_by_once
  on sales_invoices (replaced_by) where replaced_by is not null;


-- ===========================================================================
-- §2 — the number may be reused by its own replacement, and only that
-- ===========================================================================
drop index if exists sales_invoice_number_unique;
create unique index sales_invoice_number_unique
  on sales_invoices (business_id, invoice_number)
  where invoice_number is not null and replaced_by is null;


-- ===========================================================================
-- §3 — void one
--
-- Manager and above, like issuing one. Outstanding only: a received invoice
-- records money that moved, and taking it back is the owner's "Undo
-- received" first (CATCH_UP_019 §5) — voiding it here would be a manager
-- un-receiving money by another door.
--
-- Already void is returned unchanged, so a replay off the offline queue is a
-- no-op rather than an error.
-- ===========================================================================
create or replace function void_sales_invoice(p_id uuid, p_reason text)
returns sales_invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_row    sales_invoices;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not is_manager_or_above() then
    raise exception 'Only a manager or the owner can void an invoice.'
      using errcode = '42501';
  end if;

  if v_reason = '' then
    raise exception 'Say why it is being voided.' using errcode = '22023';
  end if;

  select * into v_row from sales_invoices where id = p_id for update;
  if not found then
    raise exception 'No such invoice.' using errcode = '22023';
  end if;

  if v_row.status = 'void' then
    return v_row;
  end if;

  if v_row.status = 'received' then
    raise exception 'It has been marked received. Undo that first, then void it.'
      using errcode = '22023';
  end if;

  update sales_invoices
     set status      = 'void',
         void_reason = v_reason,
         voided_at   = now(),
         voided_by   = auth.uid(),
         updated_at  = now()
   where id = p_id
  returning * into v_row;

  insert into activity_log (entity_type, entity_id, action, actor_id, detail)
  values ('sales_invoice', p_id, 'voided', auth.uid(),
          jsonb_build_object('invoice_number', v_row.invoice_number, 'reason', v_reason));

  return v_row;
end;
$fn$;

revoke all     on function void_sales_invoice(uuid, text) from public, anon;
grant  execute on function void_sales_invoice(uuid, text) to   authenticated;


-- ===========================================================================
-- §4 — correct one: the old version replaced, the new one under its number
--
-- One transaction. The new version goes through `create_sales_invoice`
-- (CATCH_UP_032), so its total is summed from its lines by the database and
-- its discounts go through `add_sales_adjustment` with every rule they have.
--
-- Forced from the OLD row, whatever the app sends: the business, the
-- customer and the number. A correction is the same invoice made right; a
-- different customer is a different invoice (void this one, issue that).
-- Forced from the session: `created_by`, so the new version is attributed to
-- whoever corrected it — the original author stays on the original.
--
-- Idempotent on the new id: if it already exists the write is a replay and
-- it is returned unchanged.
-- ===========================================================================
create or replace function correct_sales_invoice(
  p_old_id      uuid,
  p_invoice     jsonb,
  p_lines       jsonb,
  p_adjustments jsonb default '[]'::jsonb
)
returns sales_invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_new_id uuid := (p_invoice ->> 'id')::uuid;
  v_old    sales_invoices;
  v_new    sales_invoices;
begin
  if not is_manager_or_above() then
    raise exception 'Only a manager or the owner can correct an invoice.'
      using errcode = '42501';
  end if;

  select * into v_new from sales_invoices where id = v_new_id;
  if found then
    return v_new;
  end if;

  if jsonb_typeof(coalesce(p_lines, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    raise exception 'A corrected invoice needs at least one line.' using errcode = '22023';
  end if;

  select * into v_old from sales_invoices where id = p_old_id for update;
  if not found then
    raise exception 'No such invoice.' using errcode = '22023';
  end if;

  if v_old.replaced_by is not null then
    raise exception 'This version has already been corrected. Open the current one.'
      using errcode = '22023';
  end if;
  if v_old.status = 'received' then
    raise exception 'It has been marked received. Undo that first, then correct it.'
      using errcode = '22023';
  end if;
  if v_old.status = 'void' then
    raise exception 'It is voided. Issue a new invoice instead.' using errcode = '22023';
  end if;

  -- Out of the number index first, so the new version can take the number.
  update sales_invoices
     set status      = 'void',
         void_reason = 'Replaced by a corrected version',
         voided_at   = now(),
         voided_by   = auth.uid(),
         replaced_by = v_new_id,
         updated_at  = now()
   where id = p_old_id;

  perform create_sales_invoice(
    p_invoice || jsonb_build_object(
      'business_id',    v_old.business_id,
      'customer_id',    v_old.customer_id,
      'invoice_number', v_old.invoice_number,
      'created_by',     auth.uid()
    ),
    p_lines,
    coalesce(p_adjustments, '[]'::jsonb)
  );

  update sales_invoices
     set revision = v_old.revision + 1
   where id = v_new_id
  returning * into v_new;

  insert into activity_log (entity_type, entity_id, action, actor_id, detail)
  values ('sales_invoice', v_new_id, 'corrected', auth.uid(),
          jsonb_build_object(
            'invoice_number', v_old.invoice_number,
            'replaces', p_old_id,
            'was_cents', v_old.amount_cents,
            'now_cents', v_new.amount_cents,
            'revision', v_new.revision));

  return v_new;
end;
$fn$;

revoke all     on function correct_sales_invoice(uuid, jsonb, jsonb, jsonb) from public, anon;
grant  execute on function correct_sales_invoice(uuid, jsonb, jsonb, jsonb) to   authenticated;

-- PostgREST caches the schema; tell it about the new columns and functions
-- now rather than whenever it next notices.
notify pgrst, 'reload schema';


-- ===========================================================================
-- §5 — checks that RAISE (a notice was invisible in the SQL editor — §59)
-- ===========================================================================
do $do$
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'sales_invoices'
         and column_name in ('voided_at', 'voided_by', 'replaced_by', 'revision')) <> 4 then
    raise exception 'sales_invoices is missing one of the four new columns';
  end if;

  if not exists (select 1 from pg_indexes
                  where indexname = 'sales_invoice_number_unique'
                    and indexdef like '%replaced_by IS NULL%') then
    raise exception 'sales_invoice_number_unique does not exclude replaced versions';
  end if;

  if (select count(*) from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
       where ns.nspname = 'public'
         and p.proname in ('void_sales_invoice', 'correct_sales_invoice')
         and p.prosecdef) <> 2 then
    raise exception 'void_sales_invoice and correct_sales_invoice must both exist, SECURITY DEFINER';
  end if;
end
$do$;


-- ===========================================================================
-- §6 — what to read. Every row should say ok.
-- ===========================================================================
select n, what, result
from (
  select 1 as n, 'four new columns on sales_invoices' as what,
         case when (select count(*) from information_schema.columns
                     where table_schema = 'public' and table_name = 'sales_invoices'
                       and column_name in ('voided_at', 'voided_by', 'replaced_by', 'revision')) = 4
              then 'ok' else 'MISSING' end as result
  union all
  select 2, 'a number can be reused only by its own replacement',
         case when exists (select 1 from pg_indexes
                            where indexname = 'sales_invoice_number_unique'
                              and indexdef like '%replaced_by IS NULL%')
              then 'ok' else 'MISSING' end
  union all
  select 3, 'void_sales_invoice and correct_sales_invoice',
         case when (select count(*) from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
                     where ns.nspname = 'public'
                       and p.proname in ('void_sales_invoice', 'correct_sales_invoice')
                       and p.prosecdef) = 2
              then 'ok' else 'MISSING' end
  union all
  select 4, 'the anonymous key cannot call either',
         case when not has_function_privilege('anon', 'public.void_sales_invoice(uuid, text)', 'EXECUTE')
                   and not has_function_privilege('anon',
                         'public.correct_sales_invoice(uuid, jsonb, jsonb, jsonb)', 'EXECUTE')
              then 'ok' else 'MISSING' end
  union all
  -- Every row a correction did not make is still revision 1 and unreplaced.
  -- On the first run that is every row; says how many it looked at (§62).
  select 5, 'invoices no correction touched are unchanged',
         case when not exists (select 1 from sales_invoices s
                                where (s.revision <> 1 or s.replaced_by is not null)
                                  and not exists (select 1 from activity_log a
                                                   where a.action = 'corrected'
                                                     and (a.entity_id = s.id
                                                          or a.detail ->> 'replaces' = s.id::text)))
              then 'ok — checked ' || (select count(*)::text from sales_invoices) || ' invoices'
              else 'MISSING' end
) checks
order by n;
