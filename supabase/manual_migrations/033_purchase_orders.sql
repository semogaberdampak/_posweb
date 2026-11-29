-- Migrasi 033: PURCHASE ORDER (pesanan pembelian) sederhana.
--   * Fitur `purchasing` sudah ada (bawaan: pengadaan c/r/u, superadmin semua).
--   * Supplier untuk sementara berupa TEKS BEBAS (daftar supplier menyusul setelah datanya tersedia).
--   * Alur: draft -> diterima (stok cabang tujuan BERTAMBAH) atau dibatalkan.
--   * Penerimaan memakai `adjust_stock` yang sudah ada (tercatat di stock_movements + audit),
--     jadi butuh juga hak `stock.u` (role pengadaan sudah punya).
--   * Harga beli pada PO hanya catatan pesanan: `product_costs` TIDAK diubah (keputusan pemilik).
--   * PO tidak dihapus; yang batal berstatus 'cancelled'. Semua tulis lewat RPC.
-- Aman diulang.

-- ---------- 1) tabel ----------
create sequence if not exists po_seq;

create table if not exists purchase_orders (
  id          uuid primary key default gen_random_uuid(),
  po_no       text unique not null,
  branch_id   uuid not null references branches(id),
  supplier    text check (supplier is null or length(supplier) <= 120),
  order_date  date not null default (now() at time zone 'Asia/Jakarta')::date,
  note        text check (note is null or length(note) <= 500),
  status      text not null default 'draft' check (status in ('draft', 'received', 'cancelled')),
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  received_by uuid references auth.users(id),
  received_at timestamptz
);

create table if not exists purchase_order_items (
  id         bigint generated always as identity primary key,
  po_id      uuid not null references purchase_orders(id) on delete cascade,
  product_id uuid not null references products(id),
  code       text not null,     -- snapshot kode/nama saat PO dibuat
  name       text not null,
  qty        integer not null check (qty > 0),
  cost       numeric(12,0) check (cost is null or cost >= 0)   -- harga pesanan (tidak mengubah harga beli produk)
);
create index if not exists po_items_po on purchase_order_items (po_id);
create index if not exists po_branch_date on purchase_orders (branch_id, order_date desc);

alter table purchase_orders enable row level security;
alter table purchase_order_items enable row level security;

drop policy if exists po_r on purchase_orders;
create policy po_r on purchase_orders for select to authenticated
  using (has_perm('purchasing', 'r') and can_see_branch(branch_id));

drop policy if exists po_items_r on purchase_order_items;
create policy po_items_r on purchase_order_items for select to authenticated
  using (exists (select 1 from purchase_orders po where po.id = purchase_order_items.po_id));

revoke all on table purchase_orders, purchase_order_items from public, anon, authenticated;
grant select on table purchase_orders, purchase_order_items to authenticated;

-- ---------- 2) daftar PO ----------
create or replace function po_list(p_status text default null, p_limit int default 200)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_limit int := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_rows jsonb;
begin
  if not has_perm('purchasing', 'r') then raise exception 'forbidden' using errcode = '42501'; end if;
  if v_status is not null and v_status not in ('draft', 'received', 'cancelled') then
    raise exception 'status tidak valid';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'po_no', x.po_no, 'order_date', x.order_date,
           'branch_id', x.branch_id, 'branch_name', x.branch_name,
           'supplier', x.supplier, 'note', x.note, 'status', x.status,
           'item_count', x.item_count, 'total_qty', x.total_qty, 'total_cost', x.total_cost,
           'created_at', x.created_at, 'received_at', x.received_at,
           'created_by_name', x.created_by_name, 'received_by_name', x.received_by_name
         ) order by x.order_date desc, x.po_no desc), '[]'::jsonb)
    into v_rows
    from (
      select po.*, b.name as branch_name,
             coalesce(pc.full_name, '-') as created_by_name,
             coalesce(pr.full_name, '-') as received_by_name,
             (select count(*) from purchase_order_items i where i.po_id = po.id) as item_count,
             (select coalesce(sum(i.qty), 0) from purchase_order_items i where i.po_id = po.id) as total_qty,
             (select coalesce(sum(i.qty * coalesce(i.cost, 0)), 0) from purchase_order_items i where i.po_id = po.id) as total_cost
        from purchase_orders po
        join branches b on b.id = po.branch_id
        left join profiles pc on pc.id = po.created_by
        left join profiles pr on pr.id = po.received_by
       where (v_status is null or po.status = v_status)
         and can_see_branch(po.branch_id)
       order by po.order_date desc, po.po_no desc
       limit v_limit
    ) x;

  return v_rows;
end $$;

-- ---------- 3) rincian satu PO ----------
create or replace function po_get(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_po purchase_orders; v_items jsonb;
begin
  if not has_perm('purchasing', 'r') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_po from purchase_orders where id = p_id;
  if not found then raise exception 'PO tidak ditemukan'; end if;
  if not can_see_branch(v_po.branch_id) then raise exception 'forbidden' using errcode = '42501'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', i.product_id, 'code', i.code, 'name', i.name, 'qty', i.qty, 'cost', i.cost
         ) order by i.id), '[]'::jsonb)
    into v_items from purchase_order_items i where i.po_id = p_id;

  return jsonb_build_object(
    'id', v_po.id, 'po_no', v_po.po_no, 'branch_id', v_po.branch_id,
    'branch_name', (select name from branches where id = v_po.branch_id),
    'supplier', v_po.supplier, 'order_date', v_po.order_date, 'note', v_po.note,
    'status', v_po.status, 'created_at', v_po.created_at, 'received_at', v_po.received_at,
    'items', v_items);
end $$;

-- ---------- 4) simpan draft / ubah draft ----------
create or replace function po_save(
  p_id         uuid,
  p_branch     uuid,
  p_supplier   text,
  p_order_date date,
  p_note       text,
  p_items      jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_id; v_po purchase_orders;
  v_supplier text := nullif(btrim(coalesce(p_supplier, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_date date := coalesce(p_order_date, (now() at time zone 'Asia/Jakarta')::date);
  v_no text; r record; v_code text; v_name text;
begin
  if p_id is null then
    if not has_perm('purchasing', 'c') then raise exception 'forbidden' using errcode = '42501'; end if;
  else
    if not has_perm('purchasing', 'u') then raise exception 'forbidden' using errcode = '42501'; end if;
    select * into v_po from purchase_orders where id = p_id;
    if not found then raise exception 'PO tidak ditemukan'; end if;
    if v_po.status <> 'draft' then raise exception 'hanya PO berstatus draft yang bisa diubah'; end if;
  end if;

  if p_branch is null then raise exception 'cabang tujuan wajib dipilih'; end if;
  if not can_see_branch(p_branch) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from branches where id = p_branch and is_active) then
    raise exception 'cabang tujuan tidak aktif';
  end if;
  if v_supplier is not null and length(v_supplier) > 120 then raise exception 'nama supplier maksimal 120 karakter'; end if;
  if v_note is not null and length(v_note) > 500 then raise exception 'catatan maksimal 500 karakter'; end if;
  if v_date < date '2000-01-01' or v_date > date '2100-12-31' then raise exception 'tanggal tidak valid'; end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'PO harus berisi 1-200 barang';
  end if;
  if exists (
    select 1 from (
      select (x->>'product_id')::uuid as pid from jsonb_array_elements(p_items) x
    ) y group by y.pid having count(*) > 1
  ) then raise exception 'ada barang yang tercantum lebih dari sekali'; end if;

  if p_id is null then
    v_no := 'PO-' || to_char(now() at time zone 'Asia/Jakarta', 'YYMMDD')
            || '-' || lpad(nextval('po_seq')::text, 4, '0');
    insert into purchase_orders(po_no, branch_id, supplier, order_date, note, created_by)
    values (v_no, p_branch, v_supplier, v_date, v_note, auth.uid())
    returning id into v_id;
  else
    update purchase_orders
       set branch_id = p_branch, supplier = v_supplier, order_date = v_date, note = v_note
     where id = v_id;
    delete from purchase_order_items where po_id = v_id;
  end if;

  for r in
    select (x->>'product_id')::uuid as pid,
           (x->>'qty')::int as qty,
           nullif(x->>'cost', '')::numeric as cost
      from jsonb_array_elements(p_items) x
  loop
    if r.pid is null then raise exception 'barang tidak valid'; end if;
    if r.qty is null or r.qty < 1 or r.qty > 100000 then raise exception 'jumlah barang tidak valid'; end if;
    if r.cost is not null and (r.cost < 0 or r.cost > 1000000000) then raise exception 'harga pesanan tidak valid'; end if;

    select code, name into v_code, v_name from products where id = r.pid;
    if not found then raise exception 'barang tidak ditemukan'; end if;

    insert into purchase_order_items(po_id, product_id, code, name, qty, cost)
    values (v_id, r.pid, v_code, v_name, r.qty, r.cost);
  end loop;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'purchase.save', 'purchase_orders', v_id::text,
          jsonb_build_object('po_no', (select po_no from purchase_orders where id = v_id), 'branch', p_branch,
                             'items', jsonb_array_length(p_items)));

  return v_id;
end $$;

-- ---------- 5) terima PO: stok cabang tujuan bertambah ----------
create or replace function po_receive(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_po purchase_orders; r record; v_qty int := 0;
begin
  if not has_perm('purchasing', 'u') then raise exception 'forbidden' using errcode = '42501'; end if;

  select * into v_po from purchase_orders where id = p_id for update;
  if not found then raise exception 'PO tidak ditemukan'; end if;
  if not can_see_branch(v_po.branch_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if v_po.status <> 'draft' then raise exception 'PO ini sudah %', case v_po.status when 'received' then 'diterima' else 'dibatalkan' end; end if;

  for r in select product_id, qty from purchase_order_items where po_id = p_id order by product_id loop
    -- reason 'receive' (sama seperti barang masuk biasa); nomor PO tercatat di audit purchase.receive
    perform adjust_stock(v_po.branch_id, r.product_id, r.qty, 'receive');
    v_qty := v_qty + r.qty;
  end loop;

  update purchase_orders
     set status = 'received', received_by = auth.uid(), received_at = now()
   where id = p_id;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'purchase.receive', 'purchase_orders', p_id::text,
          jsonb_build_object('po_no', v_po.po_no, 'branch', v_po.branch_id, 'total_qty', v_qty));

  return po_get(p_id);
end $$;

-- ---------- 6) batalkan draft ----------
create or replace function po_cancel(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare v_po purchase_orders;
begin
  if not has_perm('purchasing', 'u') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_po from purchase_orders where id = p_id for update;
  if not found then raise exception 'PO tidak ditemukan'; end if;
  if not can_see_branch(v_po.branch_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if v_po.status <> 'draft' then raise exception 'hanya PO draft yang bisa dibatalkan'; end if;

  update purchase_orders set status = 'cancelled' where id = p_id;
  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'purchase.cancel', 'purchase_orders', p_id::text, jsonb_build_object('po_no', v_po.po_no));
end $$;

revoke all on function po_list(text, int) from public, anon;
revoke all on function po_get(uuid) from public, anon;
revoke all on function po_save(uuid, uuid, text, date, text, jsonb) from public, anon;
revoke all on function po_receive(uuid) from public, anon;
revoke all on function po_cancel(uuid) from public, anon;
grant execute on function po_list(text, int) to authenticated;
grant execute on function po_get(uuid) to authenticated;
grant execute on function po_save(uuid, uuid, text, date, text, jsonb) to authenticated;
grant execute on function po_receive(uuid) to authenticated;
grant execute on function po_cancel(uuid) to authenticated;
