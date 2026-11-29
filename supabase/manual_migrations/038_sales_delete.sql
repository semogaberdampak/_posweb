-- Migrasi 038: HAPUS TRANSAKSI (arsip + hapus permanen) untuk membersihkan data uji.
--   * Fitur baru `sales_delete`: r = lihat daftar arsip & pratinjau, u = arsipkan/pulihkan,
--     d = hapus permanen. Bawaan HANYA superadmin; role lain bisa diberi lewat Pengguna & Role.
--   * Transaksi yang diarsipkan DIPINDAH dari tabel `sales`/`sale_items` ke `sales_archive`
--     (utuh, termasuk rincian barang) sehingga SEMUA laporan yang sudah ada otomatis tidak
--     menghitungnya. Stok dikembalikan bila transaksi belum void. Arsip bisa dipulihkan.
--   * Hapus permanen = arsip lalu arsipnya dibuang sekaligus (tidak bisa dipulihkan).
--   * Alasan wajib, akses cabang dicek, semua aksi tercatat di `audit_log`.
-- Aman diulang.

-- ---------- 0) alasan baru di riwayat stok ----------
alter table stock_movements drop constraint if exists stock_movements_reason_check;
alter table stock_movements add constraint stock_movements_reason_check
  check (reason in ('sale','void','receive','adjust','opname','initial','transfer_in','transfer_out','sale_archive','sale_restore'));

-- ---------- 1) fitur & hak bawaan ----------
insert into features(key, label) values ('sales_delete', 'Hapus transaksi')
on conflict (key) do nothing;

insert into role_permissions(role_id, feature_key, can_create, can_read, can_update, can_delete)
select r.id, 'sales_delete', false, true, true, true
  from roles r
 where r.name = 'superadmin'
   and not exists (select 1 from role_permissions rp
                    where rp.role_id = r.id and rp.feature_key = 'sales_delete');

-- ---------- 2) tabel arsip (baca/tulis hanya lewat RPC; RLS menyala tanpa policy) ----------
create table if not exists sales_archive (
  id              uuid primary key,
  invoice_no      text not null,
  branch_id       uuid not null,
  sale_created_at timestamptz not null,
  status          sale_status not null,
  total           numeric(14,0) not null,
  payment_method  payment_method not null,
  reason          text not null,
  payload         jsonb not null,          -- {"sale": {...}, "items": [...]} salinan utuh
  archived_by     uuid,
  archived_at     timestamptz not null default now()
);
alter table sales_archive enable row level security;
create index if not exists sales_archive_time on sales_archive (archived_at desc);

-- ---------- 3) inti: pindahkan satu transaksi (dipakai arsip, hapus permanen, bersihkan massal) ----------
create or replace function _sale_archive_one(p_sale uuid, p_reason text, p_keep boolean, p_action text)
returns void language plpgsql security definer set search_path = public as $$
declare s sales; r record; v_payload jsonb;
begin
  select * into s from sales where id = p_sale for update;
  if not found then raise exception 'transaksi tidak ditemukan'; end if;
  if not can_see_branch(s.branch_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from sales_archive where id = p_sale) then
    raise exception 'transaksi sudah ada di arsip';
  end if;

  v_payload := jsonb_build_object(
    'sale', to_jsonb(s),
    'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from sale_items i where i.sale_id = p_sale), '[]'::jsonb));

  -- kembalikan stok hanya bila transaksi masih selesai (transaksi void stoknya sudah kembali)
  if s.status = 'completed' then
    for r in select product_id, qty from sale_items where sale_id = p_sale order by product_id loop
      update stock set qty = qty + r.qty where branch_id = s.branch_id and product_id = r.product_id;
      if not found then raise exception 'stok produk tidak ditemukan; transaksi batal dihapus'; end if;
      insert into stock_movements(branch_id, product_id, qty_change, reason, ref_id, note, created_by)
      values (s.branch_id, r.product_id, r.qty, 'sale_archive', p_sale, p_reason, auth.uid());
    end loop;
  end if;

  if p_keep then
    insert into sales_archive(id, invoice_no, branch_id, sale_created_at, status, total, payment_method, reason, payload, archived_by)
    values (s.id, s.invoice_no, s.branch_id, s.created_at, s.status, s.total, s.payment_method, p_reason, v_payload, auth.uid());
  end if;

  delete from sale_items where sale_id = p_sale;
  delete from sales where id = p_sale;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), p_action, 'sales', p_sale::text,
          jsonb_build_object('invoice', s.invoice_no, 'branch', s.branch_id, 'total', s.total,
                             'status', s.status, 'reason', p_reason, 'archived', p_keep,
                             'stock_returned', s.status = 'completed'));
end $$;
revoke all on function _sale_archive_one(uuid, text, boolean, text) from public, anon, authenticated;

-- ---------- 4) arsipkan / pulihkan / hapus permanen SATU transaksi ----------
create or replace function sales_archive(p_sale uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('sales_delete','u') then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_reason),'') = '' then raise exception 'alasan wajib diisi'; end if;
  if length(btrim(p_reason)) > 300 then raise exception 'alasan maksimal 300 huruf'; end if;
  perform _sale_archive_one(p_sale, btrim(p_reason), true, 'sale.archive');
end $$;
revoke all on function sales_archive(uuid, text) from public, anon;
grant execute on function sales_archive(uuid, text) to authenticated;

create or replace function sales_delete_permanent(p_sale uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('sales_delete','d') then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_reason),'') = '' then raise exception 'alasan wajib diisi'; end if;
  if length(btrim(p_reason)) > 300 then raise exception 'alasan maksimal 300 huruf'; end if;
  perform _sale_archive_one(p_sale, btrim(p_reason), false, 'sale.purge');
end $$;
revoke all on function sales_delete_permanent(uuid, text) from public, anon;
grant execute on function sales_delete_permanent(uuid, text) to authenticated;

create or replace function sales_restore(p_archive uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare a sales_archive; r record; v_code text;
begin
  if not has_perm('sales_delete','u') then raise exception 'forbidden' using errcode = '42501'; end if;

  select * into a from sales_archive where id = p_archive for update;
  if not found then raise exception 'arsip tidak ditemukan'; end if;
  if not can_see_branch(a.branch_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from sales where id = a.id) then raise exception 'transaksi sudah ada'; end if;

  insert into sales select * from jsonb_populate_record(null::sales, a.payload->'sale');
  insert into sale_items overriding system value
    select * from jsonb_populate_recordset(null::sale_items, a.payload->'items');

  if a.status = 'completed' then
    for r in select product_id, qty from sale_items where sale_id = a.id order by product_id loop
      update stock set qty = qty - r.qty
       where branch_id = a.branch_id and product_id = r.product_id and qty >= r.qty;
      if not found then
        select code into v_code from products where id = r.product_id;
        raise exception 'stok % tidak cukup untuk memulihkan transaksi (isi stok dulu)', coalesce(v_code, r.product_id::text);
      end if;
      insert into stock_movements(branch_id, product_id, qty_change, reason, ref_id, note, created_by)
      values (a.branch_id, r.product_id, -r.qty, 'sale_restore', a.id, a.reason, auth.uid());
    end loop;
  end if;

  -- nomor rincian barang yang dipulihkan bisa lebih besar dari urutan berjalan
  perform setval(pg_get_serial_sequence('sale_items','id'), (select coalesce(max(id), 1) from sale_items));

  delete from sales_archive where id = p_archive;
  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'sale.restore', 'sales', a.id::text,
          jsonb_build_object('invoice', a.invoice_no, 'branch', a.branch_id, 'total', a.total, 'reason', a.reason));
  return a.id;
end $$;
revoke all on function sales_restore(uuid) from public, anon;
grant execute on function sales_restore(uuid) to authenticated;

-- ---------- 5) daftar arsip (untuk memulihkan) ----------
create or replace function sales_archive_list(p_page int default 1, p_page_size int default 20, p_q text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_total int; v_rows jsonb;
begin
  if not has_perm('sales_delete','r') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_page < 1 or p_page_size not between 1 and 100 then raise exception 'parameter tidak valid'; end if;

  select count(*) into v_total from sales_archive a
   where can_see_branch(a.branch_id)
     and (coalesce(btrim(p_q),'') = '' or a.invoice_no ilike '%' || btrim(p_q) || '%');

  select coalesce(jsonb_agg(to_jsonb(x) order by x.archived_at desc, x.id desc), '[]'::jsonb) into v_rows from (
    select a.id, a.invoice_no, a.branch_id, coalesce(b.name, '-') as branch_name,
           a.sale_created_at, a.archived_at, coalesce(p.full_name, '-') as archived_by_name,
           a.status, a.total, a.payment_method, a.reason,
           jsonb_array_length(a.payload->'items') as items_count
      from sales_archive a
      left join branches b on b.id = a.branch_id
      left join profiles p on p.id = a.archived_by
     where can_see_branch(a.branch_id)
       and (coalesce(btrim(p_q),'') = '' or a.invoice_no ilike '%' || btrim(p_q) || '%')
     order by a.archived_at desc, a.id desc
     offset (p_page - 1) * p_page_size limit p_page_size) x;

  return jsonb_build_object('total_rows', v_total, 'page', p_page, 'page_size', p_page_size, 'rows', v_rows);
end $$;
revoke all on function sales_archive_list(int, int, text) from public, anon;
grant execute on function sales_archive_list(int, int, text) to authenticated;

-- ---------- 6) bersihkan data uji secara massal ----------
create or replace function sales_purge_preview(p_from date, p_to date, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_from timestamptz; v_to timestamptz; v_all boolean; v_my uuid;
        v_n int; v_total numeric; v_void int; v_closed int; v_first timestamptz; v_last timestamptz;
begin
  if not has_perm('sales_delete','d') then raise exception 'forbidden' using errcode = '42501'; end if;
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

  select count(*),
         coalesce(sum(s.total), 0),
         count(*) filter (where s.status = 'void'),
         min(s.created_at), max(s.created_at)
    into v_n, v_total, v_void, v_first, v_last
    from sales s
   where s.created_at >= v_from and s.created_at < v_to
     and (case when p_branch is null then can_see_branch(s.branch_id) else s.branch_id = p_branch end);

  select count(*) into v_closed from (
    select distinct s.branch_id, (s.created_at at time zone 'Asia/Jakarta')::date as hari
      from sales s
      join daily_closings c on c.branch_id = s.branch_id
                            and c.close_date = (s.created_at at time zone 'Asia/Jakarta')::date
     where s.created_at >= v_from and s.created_at < v_to
       and (case when p_branch is null then can_see_branch(s.branch_id) else s.branch_id = p_branch end)) d;

  return jsonb_build_object('count', v_n, 'total', v_total, 'void_count', v_void,
                            'closed_days', v_closed, 'first_at', v_first, 'last_at', v_last,
                            'max_rows', 5000);
end $$;
revoke all on function sales_purge_preview(date, date, uuid) from public, anon;
grant execute on function sales_purge_preview(date, date, uuid) to authenticated;

create or replace function sales_purge(p_from date, p_to date, p_branch uuid default null,
                                      p_reason text default null, p_keep_archive boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_from timestamptz; v_to timestamptz; v_all boolean; v_my uuid;
        v_n int; v_sum numeric := 0; r record; v_total numeric;
begin
  if not has_perm('sales_delete','d') then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_reason),'') = '' then raise exception 'alasan wajib diisi'; end if;
  if length(btrim(p_reason)) > 300 then raise exception 'alasan maksimal 300 huruf'; end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 365 then
    raise exception 'rentang tanggal tidak valid (maksimal 366 hari)';
  end if;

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

  perform pg_advisory_xact_lock(hashtextextended('sales_purge', 0));

  select count(*), coalesce(sum(s.total), 0) into v_n, v_total from sales s
   where s.created_at >= v_from and s.created_at < v_to
     and (case when p_branch is null then can_see_branch(s.branch_id) else s.branch_id = p_branch end);
  if v_n = 0 then raise exception 'tidak ada transaksi pada rentang itu'; end if;
  if v_n > 5000 then raise exception 'terlalu banyak transaksi (%), persempit rentang tanggal atau pilih satu cabang', v_n; end if;

  for r in select s.id from sales s
            where s.created_at >= v_from and s.created_at < v_to
              and (case when p_branch is null then can_see_branch(s.branch_id) else s.branch_id = p_branch end)
            order by s.created_at, s.id loop
    perform _sale_archive_one(r.id, btrim(p_reason), p_keep_archive,
                              case when p_keep_archive then 'sale.archive' else 'sale.purge' end);
  end loop;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'sale.purge_bulk', 'sales', coalesce(p_branch::text, 'all'),
          jsonb_build_object('from', p_from, 'to', p_to, 'rows', v_n, 'total', v_total,
                             'kept', p_keep_archive, 'reason', btrim(p_reason)));

  return jsonb_build_object('removed', v_n, 'total', v_total, 'archived', p_keep_archive);
end $$;
revoke all on function sales_purge(date, date, uuid, text, boolean) from public, anon;
grant execute on function sales_purge(date, date, uuid, text, boolean) to authenticated;
