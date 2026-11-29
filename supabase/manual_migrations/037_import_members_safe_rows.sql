-- Migrasi 037: IMPOR MEMBERSHIP & MEMBER KBS TAHAN SATU BARIS RUSAK.
--
-- Masalah yang sama dengan impor produk (036): penyimpanan tiap baris (insert/update) tidak
-- dijaga, sehingga satu baris aneh membatalkan SELURUH kiriman. Contoh nyata: kolom status berisi
-- teks lain, saldo di luar batas kolom, atau nama terlalu panjang.
-- Selain itu `is_active` di-cast di luar penjaga, sehingga teks status yang tidak sah langsung
-- menggagalkan impor.
--
-- Perbaikan (sifat & aturan lain TIDAK berubah):
--   * import_members: nomor yang sudah ada dilewati, kecuali p_overwrite = true (hanya kolom yang
--     ada di file yang ditimpa). Kasir tetap tidak boleh; butuh members.c / members.u.
--   * import_kbs_members: kode yang sudah ada selalu diperbarui (upsert), butuh member_kbs.c.
--   * Keduanya kini membungkus simpan per baris dengan penjaga: baris bermasalah dihitung
--     `invalid` dan dilewati, baris lain tetap masuk.
-- Aman diulang.

-- ---------- 1) impor data member (dari CSV pemilik) ----------
create or replace function import_members(p_rows jsonb, p_overwrite boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record; v_no text; v_name text; v_active boolean; v_id uuid; v_ok boolean;
  v_lembaga text; v_alamat text; v_kota text; v_prop text; v_telp text; v_sell text;
  v_seg text; v_segdet text; v_saldo numeric;
  n_ins int := 0; n_upd int := 0; n_skip int := 0; n_bad int := 0; v_bad jsonb := '[]'::jsonb;
begin
  if not has_perm('members', 'c') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_overwrite and not has_perm('members', 'u') then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'data tidak valid'; end if;
  if jsonb_array_length(p_rows) > 50000 then raise exception 'maksimal 50.000 baris per impor'; end if;

  for r in select x as j from jsonb_array_elements(p_rows) x
  loop
    v_no := upper(btrim(coalesce(r.j->>'member_no', '')));
    v_name := btrim(coalesce(r.j->>'name', ''));
    v_active := null;
    v_ok := true;
    begin
      v_active := coalesce((r.j->>'is_active')::boolean, true);
      if v_no !~ '^[A-Z0-9][A-Z0-9._/-]{0,39}$' or v_name = '' or length(v_name) > 100 then
        raise exception 'nomor/nama tidak valid' using errcode = '22023';
      end if;
      v_lembaga := _member_text(r.j, 'lembaga', 100);
      v_alamat  := _member_text(r.j, 'alamat', 300);
      v_kota    := _member_text(r.j, 'kota', 100);
      v_prop    := _member_text(r.j, 'propinsi', 100);
      v_telp    := _member_text(r.j, 'telp', 50);
      v_sell    := _member_text(r.j, 'sellular', 50);
      v_seg     := _member_text(r.j, 'segment', 100);
      v_segdet  := _member_text(r.j, 'segment_detail', 100);
      v_saldo   := _member_saldo(r.j);
    exception when others then
      v_ok := false;
    end;

    if not v_ok then
      n_bad := n_bad + 1;
      if jsonb_array_length(v_bad) < 10 then
        v_bad := v_bad || to_jsonb(coalesce(nullif(v_no, ''), '(kosong)'));
      end if;
      continue;
    end if;

    select id into v_id from members where upper(btrim(member_no)) = v_no;
    if v_id is null then
      begin
        insert into members(member_no, name, is_active, institution, address, city, province,
                            phone, mobile, segment, segment_detail, balance)
        values (v_no, v_name, v_active, v_lembaga, v_alamat, v_kota, v_prop,
                v_telp, v_sell, v_seg, v_segdet, coalesce(v_saldo, 0));
        n_ins := n_ins + 1;
      exception when others then
        n_bad := n_bad + 1;
        if jsonb_array_length(v_bad) < 10 then v_bad := v_bad || to_jsonb(v_no); end if;
      end;
    elsif p_overwrite then
      -- hanya kolom yang ADA di file yang ditimpa; kolom yang tidak dikirim dibiarkan
      begin
        update members set
          name = v_name,
          is_active = coalesce(v_active, true),
          institution    = case when r.j ? 'lembaga'        then v_lembaga else institution end,
          address        = case when r.j ? 'alamat'         then v_alamat  else address end,
          city           = case when r.j ? 'kota'           then v_kota    else city end,
          province       = case when r.j ? 'propinsi'       then v_prop    else province end,
          phone          = case when r.j ? 'telp'           then v_telp    else phone end,
          mobile         = case when r.j ? 'sellular'       then v_sell    else mobile end,
          segment        = case when r.j ? 'segment'        then v_seg     else segment end,
          segment_detail = case when r.j ? 'segment_detail' then v_segdet  else segment_detail end,
          balance        = case when r.j ? 'saldo'          then coalesce(v_saldo, 0) else balance end
         where id = v_id;
        n_upd := n_upd + 1;
      exception when others then
        n_bad := n_bad + 1;
        if jsonb_array_length(v_bad) < 10 then v_bad := v_bad || to_jsonb(v_no); end if;
      end;
    else
      n_skip := n_skip + 1;
    end if;
  end loop;

  insert into audit_log(actor_id, action, entity, detail)
  values (auth.uid(), 'member.import', 'members',
          jsonb_build_object('inserted', n_ins, 'updated', n_upd, 'skipped', n_skip,
                             'invalid', n_bad, 'overwrite', p_overwrite));

  return jsonb_build_object('inserted', n_ins, 'updated', n_upd, 'skipped', n_skip,
                            'invalid', n_bad, 'invalid_sample', v_bad);
end $$;

revoke all on function import_members(jsonb, boolean) from public, anon;
grant execute on function import_members(jsonb, boolean) to authenticated;

-- ---------- 2) impor member toko KBS (selalu upsert per kode) ----------
create or replace function import_kbs_members(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_n int; v_ins int := 0; v_upd int := 0; v_bad int := 0; v_ok boolean;
  v_bad_sample text[] := '{}';
  r record; v_code text; v_name text; v_active boolean; v_exists boolean;
begin
  if not has_perm('member_kbs','c') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'data member toko tidak valid'; end if;
  v_n := jsonb_array_length(p_rows);
  if v_n > 50000 then raise exception 'terlalu banyak baris (maks. 50.000)'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_code := upper(btrim(coalesce(r.value->>'code', '')));
    v_name := btrim(coalesce(r.value->>'name', ''));
    v_ok := true;
    begin
      v_active := coalesce((r.value->>'is_active')::boolean, true);
      if v_code !~ '^[A-Z0-9][A-Z0-9._/-]{0,39}$' or v_name = '' or length(v_name) > 120 then
        raise exception 'kode/nama tidak valid' using errcode = '22023';
      end if;

      v_exists := exists (select 1 from kbs_members where code = v_code);
      insert into kbs_members(code, name, is_active, updated_at)
      values (v_code, v_name, v_active, now())
      on conflict (code) do update
        set name = excluded.name, is_active = excluded.is_active, updated_at = now();
      if v_exists then v_upd := v_upd + 1; else v_ins := v_ins + 1; end if;
    exception when others then
      v_ok := false;
    end;

    if not v_ok then
      v_bad := v_bad + 1;
      if array_length(v_bad_sample, 1) is null or array_length(v_bad_sample, 1) < 5 then
        v_bad_sample := v_bad_sample || coalesce(nullif(v_code, ''), '(kosong)');
      end if;
    end if;
  end loop;

  insert into audit_log(actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'kbs_member.import', 'kbs_members', null,
          jsonb_build_object('rows', v_n, 'invalid', v_bad, 'inserted', v_ins, 'updated', v_upd));
  return jsonb_build_object('rows', v_n, 'inserted', v_ins, 'updated', v_upd,
                            'invalid', v_bad, 'invalid_sample', v_bad_sample);
end $$;

revoke all on function import_kbs_members(jsonb) from public, anon;
grant execute on function import_kbs_members(jsonb) to authenticated;
