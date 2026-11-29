-- Migrasi 032: REKAP PER KASIR.
-- Menjawab pertanyaan "siapa yang menerima uang ini?" — terutama cabang dengan lebih dari satu kasir.
--   * `sales_by_cashier(p_from, p_to, p_branch)`  -> ringkasan rentang tanggal (hak `sales_recap.r`).
--   * `closing_by_cashier(p_branch, p_date)`      -> ringkasan satu hari untuk halaman tutup kasir
--                                                    (hak `daily_close.r` atau `daily_close.c`).
-- Keduanya hanya membaca tabel `sales` (transaksi selesai; void dihitung terpisah), cakupan cabang
-- mengikuti `can_see_branch` / my_scope, dan TIDAK mengembalikan harga beli.
-- Angka dihitung ulang dari `sales` (bukan snapshot), sama seperti rekap & tutup kasir.
-- Aman diulang.

-- ---------- 1) rekap per kasir pada satu rentang tanggal ----------
create or replace function sales_by_cashier(p_from date, p_to date, p_branch uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz; v_to timestamptz; v_all boolean; v_my uuid; v_rows jsonb;
begin
  if not has_perm('sales_recap', 'r') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_from < date '2000-01-01' or p_to > date '2100-12-31' then
    raise exception 'parameter tidak valid';
  end if;
  if p_from > p_to then raise exception 'tanggal awal setelah tanggal akhir'; end if;
  if p_to - p_from > 365 then raise exception 'rentang maksimal 366 hari'; end if;

  select all_branches into v_all from my_scope();
  select branch_id into v_my from profiles where id = auth.uid();
  if p_branch is not null then
    if not can_see_branch(p_branch) then raise exception 'forbidden' using errcode = '42501'; end if;
  elsif not coalesce(v_all, false) then
    p_branch := v_my;
    if p_branch is null then raise exception 'forbidden' using errcode = '42501'; end if;
  end if;

  v_from := p_from::timestamp at time zone 'Asia/Jakarta';
  v_to   := (p_to + 1)::timestamp at time zone 'Asia/Jakarta';

  select coalesce(jsonb_agg(jsonb_build_object(
           'cashier_id', x.cashier_id,
           'cashier_name', coalesce(pr.full_name, '-'),
           'count', x.cnt,
           'gross', x.gross,
           'discount', x.disc,
           'total', x.total,
           'cash_total', x.cash_total,
           'void_count', x.void_count,
           'void_total', x.void_total
         ) order by x.total desc, coalesce(pr.full_name, '-')), '[]'::jsonb)
    into v_rows
    from (
      select s.cashier_id,
             count(*) filter (where s.status = 'completed') as cnt,
             coalesce(sum(s.subtotal) filter (where s.status = 'completed'), 0) as gross,
             coalesce(sum(s.discount_amount) filter (where s.status = 'completed'), 0) as disc,
             coalesce(sum(s.total) filter (where s.status = 'completed'), 0) as total,
             coalesce(sum(s.total) filter (where s.status = 'completed' and s.payment_method = 'cash'), 0) as cash_total,
             count(*) filter (where s.status = 'void') as void_count,
             coalesce(sum(s.total) filter (where s.status = 'void'), 0) as void_total
        from sales s
       where s.created_at >= v_from and s.created_at < v_to
         and (p_branch is null or s.branch_id = p_branch)
       group by s.cashier_id
    ) x
    left join profiles pr on pr.id = x.cashier_id;

  return v_rows;
end $$;

-- ---------- 2) rekap per kasir untuk satu hari (halaman tutup kasir) ----------
create or replace function closing_by_cashier(p_branch uuid default null, p_date date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_branch uuid; v_date date; v_from timestamptz; v_to timestamptz; v_rows jsonb;
begin
  if not (has_perm('daily_close', 'r') or has_perm('daily_close', 'c')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_date := coalesce(p_date, (now() at time zone 'Asia/Jakarta')::date);
  if v_date < date '2000-01-01' or v_date > (now() at time zone 'Asia/Jakarta')::date then
    raise exception 'tanggal tidak valid';
  end if;

  if p_branch is not null then
    if not can_see_branch(p_branch) then raise exception 'forbidden' using errcode = '42501'; end if;
    v_branch := p_branch;
  else
    select branch_id into v_branch from profiles where id = auth.uid();
    if v_branch is null then raise exception 'user tidak punya cabang'; end if;
  end if;

  v_from := v_date::timestamp at time zone 'Asia/Jakarta';
  v_to   := (v_date + 1)::timestamp at time zone 'Asia/Jakarta';

  select coalesce(jsonb_agg(jsonb_build_object(
           'cashier_id', x.cashier_id,
           'cashier_name', coalesce(pr.full_name, '-'),
           'count', x.cnt,
           'total', x.total,
           'cash_total', x.cash_total,
           'void_count', x.void_count,
           'void_total', x.void_total
         ) order by x.total desc, coalesce(pr.full_name, '-')), '[]'::jsonb)
    into v_rows
    from (
      select s.cashier_id,
             count(*) filter (where s.status = 'completed') as cnt,
             coalesce(sum(s.total) filter (where s.status = 'completed'), 0) as total,
             coalesce(sum(s.total) filter (where s.status = 'completed' and s.payment_method = 'cash'), 0) as cash_total,
             count(*) filter (where s.status = 'void') as void_count,
             coalesce(sum(s.total) filter (where s.status = 'void'), 0) as void_total
        from sales s
       where s.branch_id = v_branch and s.created_at >= v_from and s.created_at < v_to
       group by s.cashier_id
    ) x
    left join profiles pr on pr.id = x.cashier_id;

  return v_rows;
end $$;

revoke all on function sales_by_cashier(date, date, uuid) from public, anon;
revoke all on function closing_by_cashier(uuid, date) from public, anon;
grant execute on function sales_by_cashier(date, date, uuid) to authenticated;
grant execute on function closing_by_cashier(uuid, date) to authenticated;
