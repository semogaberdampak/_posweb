-- Migrasi 031: HALAMAN RIWAYAT AKTIVITAS (audit log).
--   * Membaca `audit_log` lewat RPC `audit_list` (hak `audit.r`). Tidak ada perubahan pada cara
--     penulisan audit: semua RPC lama tetap mencatat seperti sebelumnya.
--   * Filter: rentang tanggal (hari kalender WIB, maks. 366 hari), jenis aksi, nama pelaku,
--     jenis data (entity). Hasil maks. 500 baris per permintaan + jumlah total.
--   * Indeks baru agar penyaringan tanggal/aksi cepat saat audit_log sudah besar.
-- Aman diulang.

-- pastikan superadmin punya hak baca audit (akun yang dibuat lebih baru ikut role ini)
insert into role_permissions(role_id, feature_key, can_create, can_read, can_update, can_delete)
select r.id, 'audit', false, true, false, false
  from roles r
 where r.name = 'superadmin'
   and not exists (select 1 from role_permissions rp
                    where rp.role_id = r.id and rp.feature_key = 'audit');

create index if not exists audit_time on audit_log (created_at desc);
create index if not exists audit_action_time on audit_log (action, created_at desc);

create or replace function audit_list(
  p_from   date default null,
  p_to     date default null,
  p_action text default null,
  p_actor  text default null,
  p_entity text default null,
  p_limit  int  default 200,
  p_offset int  default 0
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_from date; v_to date;
  v_ts_from timestamptz; v_ts_to timestamptz;
  v_action text; v_actor text; v_entity text;
  v_limit int; v_offset int;
  v_rows jsonb; v_total int; v_actions jsonb;
begin
  if not has_perm('audit', 'r') then raise exception 'forbidden' using errcode = '42501'; end if;

  v_from := coalesce(p_from, v_today - 6);
  v_to   := coalesce(p_to, v_today);
  if v_from > v_to then raise exception 'tanggal awal melewati tanggal akhir'; end if;
  if v_to - v_from > 365 then raise exception 'rentang maksimal 366 hari'; end if;
  if v_to > v_today then raise exception 'tanggal tidak boleh melewati hari ini'; end if;

  v_ts_from := v_from::timestamp at time zone 'Asia/Jakarta';
  v_ts_to   := (v_to + 1)::timestamp at time zone 'Asia/Jakarta';

  v_action := nullif(btrim(coalesce(p_action, '')), '');
  v_actor  := nullif(btrim(coalesce(p_actor, '')), '');
  v_entity := nullif(btrim(coalesce(p_entity, '')), '');
  v_limit  := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_offset := greatest(coalesce(p_offset, 0), 0);

  select count(*) into v_total
    from audit_log a
    left join profiles p on p.id = a.actor_id
   where a.created_at >= v_ts_from and a.created_at < v_ts_to
     and (v_action is null or a.action = v_action)
     and (v_entity is null or a.entity = v_entity)
     and (v_actor is null or coalesce(p.full_name, '') ilike '%' || v_actor || '%');

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'created_at', x.created_at, 'actor_id', x.actor_id,
           'actor_name', x.actor_name, 'action', x.action, 'entity', x.entity,
           'entity_id', x.entity_id, 'detail', x.detail
         ) order by x.created_at desc, x.id desc), '[]'::jsonb)
    into v_rows
    from (
      select a.id, a.created_at, a.actor_id, p.full_name as actor_name,
             a.action, a.entity, a.entity_id, a.detail
        from audit_log a
        left join profiles p on p.id = a.actor_id
       where a.created_at >= v_ts_from and a.created_at < v_ts_to
         and (v_action is null or a.action = v_action)
         and (v_entity is null or a.entity = v_entity)
         and (v_actor is null or coalesce(p.full_name, '') ilike '%' || v_actor || '%')
       order by a.created_at desc, a.id desc
       limit v_limit offset v_offset
    ) x;

  select coalesce(jsonb_agg(distinct a.action order by a.action), '[]'::jsonb)
    into v_actions
    from audit_log a;

  return jsonb_build_object(
    'rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset,
    'from', v_from, 'to', v_to, 'actions', v_actions
  );
end $$;

revoke all on function audit_list(date, date, text, text, text, int, int) from public, anon;
grant execute on function audit_list(date, date, text, text, text, int, int) to authenticated;
