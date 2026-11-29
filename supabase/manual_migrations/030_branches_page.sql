-- Migrasi 030: HALAMAN CABANG (tambah / ubah / nonaktifkan) lewat aplikasi.
--   * Fitur baru `branches` (r = buka halaman & lihat daftar, c = tambah, u = ubah/nonaktifkan).
--     Bawaan: hanya superadmin. Role lain bisa diberi lewat halaman Pengguna & Role.
--   * Tulis langsung ke tabel `branches` DICABUT (policy branches_w dihapus); semua perubahan
--     lewat RPC `branch_save`, tercatat di `audit_log` (aksi `branch.save`).
--   * Penjaga di server:
--       - kode kapital 2..30 huruf/angka/garis bawah/strip, unik;
--       - hanya satu cabang pusat; cabang pusat harus aktif;
--       - cabang yang masih punya stok > 0 tidak boleh dinonaktifkan (pindahkan stoknya dulu);
--       - tidak boleh menonaktifkan satu-satunya cabang pusat yang aktif.
-- Aman diulang.
-- CATATAN: cabang tidak dihapus (hanya is_active=false) supaya riwayat transaksi/stok tetap utuh.

-- ---------- 0) pastikan kolom singkatan ada ----------
-- (dibuat migrasi 016; baris ini membuat 030 tetap aman bila 016 belum dijalankan)
alter table branches add column if not exists short_name text
  check (short_name is null or length(short_name) between 1 and 12);

-- ---------- 1) fitur & hak bawaan ----------
insert into features(key, label) values ('branches', 'Cabang')
on conflict (key) do nothing;

insert into role_permissions(role_id, feature_key, can_create, can_read, can_update, can_delete)
select r.id, 'branches', true, true, true, false
  from roles r
 where r.name = 'superadmin'
   and not exists (select 1 from role_permissions rp
                    where rp.role_id = r.id and rp.feature_key = 'branches');

-- ---------- 2) baca tabel: tambah hak `branches.r` (aturan lama tetap) ----------
drop policy if exists branches_r on branches;
create policy branches_r on branches for select to authenticated
  using (has_perm('branches', 'r')
         or has_perm('pos', 'r')
         or has_perm('users', 'r')
         or has_perm('stock', 'r')
         or has_perm('sales_recap', 'r'));

-- ---------- 3) cabut tulis langsung (hanya lewat RPC) ----------
drop policy if exists branches_w on branches;
revoke insert, update, delete on table branches from anon, authenticated;

-- ---------- 4) daftar cabang + jumlah pegawai & stok ----------
create or replace function branch_list(p_include_inactive boolean default true)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_rows jsonb;
begin
  if not has_perm('branches', 'r') then raise exception 'forbidden' using errcode = '42501'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'code', x.code, 'name', x.name, 'short_name', x.short_name,
           'is_pusat', x.is_pusat, 'is_active', x.is_active,
           'staff', x.staff, 'stock_qty', x.stock_qty
         ) order by x.is_pusat desc, x.name), '[]'::jsonb)
    into v_rows
    from (
      select b.*,
             (select count(*) from profiles p where p.branch_id = b.id and p.is_active) as staff,
             (select coalesce(sum(s.qty), 0) from stock s where s.branch_id = b.id) as stock_qty
        from branches b
       where coalesce(p_include_inactive, true) or b.is_active
    ) x;

  return v_rows;
end $$;

-- ---------- 5) tambah / ubah satu cabang ----------
create or replace function branch_save(
  p_id          uuid,
  p_code        text,
  p_name        text,
  p_short_name  text    default null,
  p_is_pusat    boolean default false,
  p_is_active   boolean default true
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_id;
  v_code text; v_name text; v_short text;
  v_pusat boolean := coalesce(p_is_pusat, false);
  v_active boolean := coalesce(p_is_active, true);
  v_old branches;
begin
  v_code  := upper(btrim(coalesce(p_code, '')));
  v_name  := btrim(coalesce(p_name, ''));
  v_short := nullif(btrim(coalesce(p_short_name, '')), '');

  if p_id is null then
    if not has_perm('branches', 'c') then raise exception 'forbidden' using errcode = '42501'; end if;
  else
    if not has_perm('branches', 'u') then raise exception 'forbidden' using errcode = '42501'; end if;
    select * into v_old from branches where id = p_id;
    if not found then raise exception 'cabang tidak ditemukan'; end if;
  end if;

  if v_code !~ '^[A-Z0-9][A-Z0-9_-]{1,29}$' then
    raise exception 'kode cabang 2-30 karakter: huruf/angka/garis bawah/strip, tanpa spasi';
  end if;
  if length(v_name) < 2 or length(v_name) > 80 then
    raise exception 'nama cabang 2-80 karakter';
  end if;
  if v_short is not null and length(v_short) > 12 then
    raise exception 'singkatan maksimal 12 huruf';
  end if;
  if v_pusat and not v_active then
    raise exception 'cabang pusat harus aktif';
  end if;

  -- hanya satu cabang pusat
  if v_pusat then
    update branches set is_pusat = false
     where is_pusat and id is distinct from p_id;
  end if;

  -- cabang pusat yang dinonaktifkan harus menyisakan pusat aktif lain
  if p_id is not null and v_old.is_pusat and not v_active then
    if not exists (select 1 from branches
                    where id <> p_id and is_pusat and is_active) then
      raise exception 'harus ada satu cabang pusat yang aktif; pilih pusat lain dulu';
    end if;
  end if;

  -- cabang yang masih berstok tidak boleh dinonaktifkan (stok akan "hilang" dari layar kasir)
  if p_id is not null and v_old.is_active and not v_active then
    if exists (select 1 from stock where branch_id = p_id and qty > 0) then
      raise exception 'cabang masih punya stok (%). Pindahkan/dinolkan stoknya dulu sebelum dinonaktifkan',
        (select coalesce(sum(qty), 0) from stock where branch_id = p_id);
    end if;
  end if;

  if p_id is null then
    insert into branches(code, name, short_name, is_pusat, is_active)
    values (v_code, v_name, v_short, v_pusat, v_active)
    returning id into v_id;
  else
    update branches
       set code = v_code, name = v_name, short_name = v_short,
           is_pusat = v_pusat, is_active = v_active
     where id = p_id;
  end if;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'branch.save', 'branches', v_id::text,
          jsonb_build_object('code', v_code, 'name', v_name, 'pusat', v_pusat, 'active', v_active));

  return v_id;
end $$;

-- ---------- 6) izin fungsi ----------
revoke all on function branch_list(boolean) from public, anon;
revoke all on function branch_save(uuid, text, text, text, boolean, boolean) from public, anon;
grant execute on function branch_list(boolean) to authenticated;
grant execute on function branch_save(uuid, text, text, text, boolean, boolean) to authenticated;
