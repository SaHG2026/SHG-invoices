-- ===========================================================================
-- CATCH_UP_032 — a discount or refund issued WITH the invoice
--
-- Run this in the Supabase SQL editor. Safe to run more than once.
--
-- It changes no data. It replaces one function and shows a table at the end:
-- every row should say ok.
--
-- ORDER: run this BEFORE the deploy. The new compose screen sends discounts
-- and refunds to this function; until it is run, saving an invoice WITH one
-- is refused (nothing is written). An invoice with no discount works either
-- way, before or after.
--
-- ---------------------------------------------------------------------------
-- What it does
--
-- Asked for 2026-12-02: *"I cant find a way to apply discount. I think its
-- best to be able to see it visibly in the same page as you add products."*
--
-- J5 (CATCH_UP_023) put discounts and refunds on the ISSUED invoice's page,
-- beneath its total. That still works and is unchanged. This lets the compose
-- screen send them along with the lines, so the invoice is issued already
-- discounted and the paper printed a second later says so.
--
-- `create_sales_invoice` gains a third argument, `p_adjustments`, a JSON list
-- of `{ id, kind, amount_cents, reason }`. After the header and lines are
-- written, each one goes through **`add_sales_adjustment`** — the same
-- function the issued-invoice panel calls, so the same rules hold without
-- being written twice: manager or owner only, discount or refund, more than
-- nothing, a reason that is not blank, never more than is left on the
-- invoice, and a line in the activity log naming who.
--
-- **One transaction.** If any adjustment is refused — 40 typed as 400 — the
-- whole invoice is refused with it and the message comes back word for word.
-- An invoice issued at full price because its discount failed would print the
-- wrong total on paper handed to a customer.
--
-- Nothing new is stored and no table changes. A discount made here is an
-- ordinary row in `sales_invoice_adjustments`: it prints on the invoice with
-- its reason, reaches the PDF, the export and Receivables, and can be undone
-- from the invoice's page like any other.
--
-- ---------------------------------------------------------------------------
-- Why the old two-argument version is DROPPED, not left beside it
--
-- PostgREST picks a function by the names of the arguments it is sent. With
-- both `(p_invoice, p_lines)` and `(p_invoice, p_lines, p_adjustments default
-- '[]')` present, a call naming two arguments matches both and is refused as
-- ambiguous — which would break every invoice. One function, with the third
-- argument defaulted, answers both the old call and the new.
-- ===========================================================================


-- ===========================================================================
-- §1 — the function
--
-- Everything up to the adjustments loop is CATCH_UP_015 §4, unchanged.
-- ===========================================================================
drop function if exists create_sales_invoice(jsonb, jsonb);

create or replace function create_sales_invoice(
  p_invoice     jsonb,
  p_lines       jsonb default '[]'::jsonb,
  p_adjustments jsonb default '[]'::jsonb
)
returns sales_invoices
language plpgsql
security invoker                 -- RLS and auth.uid() both still apply
set search_path = public, pg_temp
as $fn$
declare
  v_id      uuid := (p_invoice ->> 'id')::uuid;
  v_line    jsonb;
  v_adj     jsonb;
  v_total   bigint := 0;
  v_pos     int := 0;
  v_row     sales_invoices;
  v_qty     bigint;
  v_price   bigint;
  v_line_total bigint;
begin
  -- Already there: a replayed write. Hand back what exists and change nothing.
  -- Its adjustments were written in the same transaction as it, so they are
  -- there too — a replay cannot apply a discount twice.
  select * into v_row from sales_invoices where id = v_id;
  if found then
    return v_row;
  end if;

  if jsonb_typeof(coalesce(p_adjustments, '[]'::jsonb)) <> 'array' then
    raise exception 'Discounts and refunds have to be sent as a list.'
      using errcode = '22023';
  end if;

  -- The lines first, so the header can be inserted with a total that is
  -- already true rather than updated into truth a moment later.
  for v_line in select * from jsonb_array_elements(p_lines)
  loop
    v_qty   := (v_line ->> 'quantity_milli')::bigint;
    v_price := (v_line ->> 'unit_price_cents')::bigint;

    -- The twin of `lineTotalCents`. `numeric` is exact decimal, and `round`
    -- goes half away from zero, which matches Math.round on the positive
    -- values either side is ever given.
    v_line_total := round(v_qty::numeric * v_price / 1000);
    v_total := v_total + v_line_total;
  end loop;

  insert into sales_invoices (
    id, business_id, customer_id, invoice_number,
    invoice_date, due_date, amount_cents, note, created_by
  )
  values (
    v_id,
    (p_invoice ->> 'business_id')::uuid,
    (p_invoice ->> 'customer_id')::uuid,
    nullif(trim(coalesce(p_invoice ->> 'invoice_number', '')), ''),
    (p_invoice ->> 'invoice_date')::date,
    (p_invoice ->> 'due_date')::date,
    -- Lines win. No lines, and the app's amount is used.
    case when jsonb_array_length(p_lines) > 0
         then v_total
         else (p_invoice ->> 'amount_cents')::bigint end,
    nullif(trim(coalesce(p_invoice ->> 'note', '')), ''),
    (p_invoice ->> 'created_by')::uuid
  )
  returning * into v_row;

  for v_line in select * from jsonb_array_elements(p_lines)
  loop
    v_qty   := (v_line ->> 'quantity_milli')::bigint;
    v_price := (v_line ->> 'unit_price_cents')::bigint;

    insert into sales_invoice_lines (
      sales_invoice_id, position, product_id,
      description, unit, quantity_milli, unit_price_cents, line_total_cents
    )
    values (
      v_row.id,
      v_pos,
      nullif(v_line ->> 'product_id', '')::uuid,
      v_line ->> 'description',
      nullif(trim(coalesce(v_line ->> 'unit', '')), ''),
      v_qty,
      v_price,
      round(v_qty::numeric * v_price / 1000)
    );
    v_pos := v_pos + 1;
  end loop;

  -- ---- New: discounts and refunds issued with it ---------------------------
  -- Through `add_sales_adjustment`, never a direct insert: that function holds
  -- every rule an adjustment has (and the table has no write policy at all,
  -- so a direct insert here would be refused anyway). It sees the invoice
  -- just written because it runs in this same transaction.
  for v_adj in select * from jsonb_array_elements(coalesce(p_adjustments, '[]'::jsonb))
  loop
    perform add_sales_adjustment(
      (v_adj ->> 'id')::uuid,
      v_row.id,
      v_adj ->> 'kind',
      (v_adj ->> 'amount_cents')::integer,
      v_adj ->> 'reason'
    );
  end loop;

  return v_row;
end;
$fn$;

revoke all     on function create_sales_invoice(jsonb, jsonb, jsonb) from public, anon;
grant  execute on function create_sales_invoice(jsonb, jsonb, jsonb) to   authenticated;


-- ===========================================================================
-- §2 — checks that RAISE (a notice would be invisible here — §59)
-- ===========================================================================
do $do$
declare
  v_versions int;
begin
  select count(*) into v_versions
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'create_sales_invoice';

  if v_versions <> 1 then
    raise exception 'expected exactly one create_sales_invoice, found % — two would make every invoice ambiguous', v_versions;
  end if;

  if not exists (
    select 1 from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = 'create_sales_invoice'
       and pg_get_function_identity_arguments(p.oid)
           = 'p_invoice jsonb, p_lines jsonb, p_adjustments jsonb'
  ) then
    raise exception 'create_sales_invoice does not take p_adjustments';
  end if;

  if not exists (
    select 1 from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = 'add_sales_adjustment'
  ) then
    raise exception 'add_sales_adjustment is missing — CATCH_UP_023 has not been applied';
  end if;
end
$do$;


-- ===========================================================================
-- §3 — what to read. Every row should say ok.
-- ===========================================================================
select n, what, result
from (
  select 1 as n,
         'one create_sales_invoice, taking discounts and refunds' as what,
         case when (select count(*) from pg_proc p
                      join pg_namespace ns on ns.oid = p.pronamespace
                     where ns.nspname = 'public'
                       and p.proname = 'create_sales_invoice'
                       and pg_get_function_identity_arguments(p.oid)
                           = 'p_invoice jsonb, p_lines jsonb, p_adjustments jsonb') = 1
                   and (select count(*) from pg_proc p
                          join pg_namespace ns on ns.oid = p.pronamespace
                         where ns.nspname = 'public'
                           and p.proname = 'create_sales_invoice') = 1
              then 'ok' else 'MISSING' end as result

  union all
  select 2, 'it still applies RLS as the person signed in',
         case when (select not p.prosecdef from pg_proc p
                      join pg_namespace ns on ns.oid = p.pronamespace
                     where ns.nspname = 'public' and p.proname = 'create_sales_invoice')
              then 'ok' else 'MISSING — it must be SECURITY INVOKER' end

  union all
  select 3, 'signed-in people can call it',
         case when has_function_privilege('authenticated',
                     'public.create_sales_invoice(jsonb, jsonb, jsonb)', 'EXECUTE')
              then 'ok' else 'MISSING' end

  union all
  select 4, 'the anonymous key cannot',
         case when not has_function_privilege('anon',
                     'public.create_sales_invoice(jsonb, jsonb, jsonb)', 'EXECUTE')
              then 'ok' else 'MISSING' end
) checks
order by n;
