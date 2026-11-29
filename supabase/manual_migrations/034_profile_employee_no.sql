-- Migrasi 034: NOMOR ID KARYAWAN per akun (dipakai struk sebagai "Kasir").
-- Keputusan pemilik: yang tercetak di baris Kasir adalah ID karyawan; nama kasir hanya ikut
-- bila dicentang di Format Nota (tab Pengaturan). ID disimpan di akun karena satu cabang bisa
-- punya lebih dari satu kasir. Aman diulang.

-- ---------- 1) kolom ----------
alter table profiles add column if not exists employee_no text;
comment on column profiles.employee_no is 'Nomor ID karyawan yang dicetak pada struk (huruf/angka/titik/strip/garis bawah/garis miring, maks. 40).';

-- ---------- 2) daftar user menyertakan ID karyawan ----------
-- Tipe kembalian tabel berubah, jadi fungsi lama harus dibuang dulu (bukan create or replace).
drop function if exists list_users();
create function list_users()
returns table(id uuid, email text, full_name text, branch_id uuid, role_id uuid, is_active boolean, employee_no text)
language sql stable security definer set search_path = public as $$
  select p.id, u.email::text, p.full_name, p.branch_id, p.role_id, p.is_active, p.employee_no
  from profiles p join auth.users u on u.id = p.id
  where has_perm('users','r') order by p.full_name;
$$;
revoke all on function list_users() from public, anon;
grant execute on function list_users() to authenticated;

-- ---------- 3) isi / kosongkan ID karyawan (hanya pemegang hak ubah pengguna) ----------
create or replace function set_user_employee_no(p_user uuid, p_no text)
returns void language plpgsql security definer set search_path = public as $$
declare v_no text;
begin
  if not has_perm('users','u') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'user tidak ditemukan'; end if;

  v_no := nullif(upper(btrim(coalesce(p_no, ''))), '');
  if v_no is not null and v_no !~ '^[A-Z0-9._/-]{1,40}$' then
    raise exception 'ID karyawan 1-40 karakter: huruf, angka, titik, strip, garis bawah, atau garis miring';
  end if;

  update profiles set employee_no = v_no where id = p_user;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'user.employee_no', 'profiles', p_user::text, jsonb_build_object('employee_no', v_no));
end $$;
revoke all on function set_user_employee_no(uuid, text) from public, anon;
grant execute on function set_user_employee_no(uuid, text) to authenticated;

-- ---------- 4) cetak ulang struk: ID karyawan ikut dikirim ----------
-- sale_detail versi 026 sudah menyertakan branch_id (dipakai memilih format cabang).
create or replace function sale_detail(p_sale uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s sales;
begin
  if not has_perm('sales_recap','r') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into s from sales where id = p_sale;
  if not found or not can_see_branch(s.branch_id) then raise exception 'transaksi tidak ditemukan'; end if;
  return jsonb_build_object(
    'id', s.id, 'invoice_no', s.invoice_no, 'created_at', s.created_at, 'status', s.status, 'void_reason', s.void_reason,
    'branch_id', s.branch_id,
    'branch_name', (select name from branches where id = s.branch_id),
    'cashier_name', coalesce((select full_name from profiles where id = s.cashier_id), '-'),
    'cashier_employee_no', (select employee_no from profiles where id = s.cashier_id),
    'payment_method', s.payment_method, 'subtotal', s.subtotal, 'discount_amount', s.discount_amount, 'total', s.total,
    'cash_received', s.cash_received, 'change_amount', s.change_amount, 'member_label', s.member_label,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('code', i.code, 'name', i.name, 'unit_price', i.unit_price, 'qty', i.qty,
              'discount_pct', i.discount_pct, 'discount_amount', i.discount_amount, 'line_total', i.line_total) order by i.id), '[]'::jsonb)
              from sale_items i where i.sale_id = s.id));
end $$;
revoke all on function sale_detail(uuid) from public, anon;
grant execute on function sale_detail(uuid) to authenticated;
