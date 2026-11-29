// Uji asap (smoke test) semua SQL di Postgres tiruan (PGlite): migrasi, RLS, create_sale, stok.
// Jalankan: npm run test:sql   (tidak butuh Supabase / internet)
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const sql = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const db = new PGlite({ extensions: { pg_trgm } })
const run = async (label, sql) => { try { await db.exec(sql); console.log('OK  ', label) } catch (e) { console.log('FAIL', label, '->', e.message); process.exit(1) } }
await run('stub supabase', `
 create role anon nologin; create role authenticated nologin; create role service_role nologin;
 create schema auth; create table auth.users(id uuid primary key, email text); create table auth.sessions(id uuid primary key default gen_random_uuid(), user_id uuid);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
 grant usage on schema public to anon, authenticated; grant usage on schema auth to authenticated;
 grant execute on function auth.uid() to anon, authenticated;`)
await run('schema.sql', sql('supabase/schema.sql'))
await run('002', sql('supabase/manual_migrations/002_products_import.sql'))
// data lama seperti hasil impor 002 (masih ada Price1 di attributes)
await run('seed', `
 insert into auth.users values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002'),('00000000-0000-0000-0000-000000000003');
 insert into profiles(id,full_name,branch_id,role_id) select '00000000-0000-0000-0000-000000000001','Kasir',(select id from branches where code='PUSAT'),(select id from roles where name='kasir');
 insert into profiles(id,full_name,branch_id,role_id) select '00000000-0000-0000-0000-000000000002','Pengadaan',(select id from branches where code='PUSAT'),(select id from roles where name='pengadaan');
 insert into profiles(id,full_name,branch_id,role_id) select '00000000-0000-0000-0000-000000000003','Keuangan',(select id from branches where code='PUSAT'),(select id from roles where name='keuangan');
 insert into products(code,name,price,author,attributes) values
  ('A1','Buku A',10000,'X','[{"k":"Divisi Id","v":1},{"k":"Price1","v":6000},{"k":"lastCost","v":5000},{"k":"prod ISBN","v":"979"}]'),
  ('B2','Buku B',5000,null,'[{"k":"prod ISBN","v":"978"}]');
 insert into stock select (select id from branches where code='PUSAT'), id, 10 from products;`)
await run('003', sql('supabase/manual_migrations/003_costs_and_line_discount.sql'))
await run('003 ulang (idempoten)', sql('supabase/manual_migrations/003_costs_and_line_discount.sql'))

await run('004', sql('supabase/manual_migrations/004_stock_views.sql'))
await run('004 ulang', sql('supabase/manual_migrations/004_stock_views.sql'))
await run('005', sql('supabase/manual_migrations/005_user_permissions.sql'))
await run('005 ulang', sql('supabase/manual_migrations/005_user_permissions.sql'))
const q = async (sql) => (await db.query(sql)).rows
console.log('A1 attributes setelah migrasi:', JSON.stringify((await q(`select attributes from products where code='A1'`))[0].attributes))
console.log('costs A1:', JSON.stringify((await q(`select c.attributes from product_costs c join products p on p.id=c.product_id where p.code='A1'`))[0].attributes))

const as = async (n, sql) => { await db.exec(`set request.jwt.claim.sub='00000000-0000-0000-0000-00000000000${n}'; set role authenticated;`); try { return await q(sql) } finally { await db.exec(`reset role;`) } }
console.log('kasir lihat product_costs  :', (await as(1,'select * from product_costs')).length, 'baris (harus 0)')
console.log('pengadaan lihat costs      :', (await as(2,'select * from product_costs')).length, 'baris (harus 1)')
console.log('keuangan lihat costs       :', (await as(3,'select * from product_costs')).length, 'baris (harus 1)')

const items = (arr) => JSON.stringify(arr).replace(/'/g,"''")
const A = (await q(`select id from products where code='A1'`))[0].id, B = (await q(`select id from products where code='B2'`))[0].id
const sale = async (n, arr, member, method, cash) => { try { return await as(n, `select create_sale('${items(arr)}'::jsonb, ${member===null?'null':`'${member}'`}, '${method}', ${cash??'null'}) as r`) } catch (e) { return 'ERR: ' + e.message } }
console.log('1) diskon per produk:', JSON.stringify((await sale(1,[{product_id:A,qty:2,discount_pct:10},{product_id:B,qty:1,discount_pct:0}],'M-001','cash',50000))[0]?.r))
console.log('2) diskon tanpa member:', await sale(1,[{product_id:A,qty:1,discount_pct:5}],'','qris'))
console.log('3) diskon 12% ditolak :', await sale(1,[{product_id:A,qty:1,discount_pct:12}],'M','qris'))
console.log('4) stok kurang        :', await sale(1,[{product_id:A,qty:99,discount_pct:0}],null,'qris'))
console.log('5) pengadaan tak boleh jual:', await sale(2,[{product_id:A,qty:1,discount_pct:0}],null,'qris'))
console.log('stok A1 sekarang (10-2=8):', (await q(`select qty from stock s join products p on p.id=s.product_id where p.code='A1'`))[0].qty)
console.log('sale_items:', JSON.stringify(await q(`select code,qty,unit_price,discount_pct,discount_amount,line_total from sale_items order by code`)))
console.log('sales:', JSON.stringify(await q(`select subtotal,discount_amount,total,cash_received,change_amount from sales`)))

// ===== uji 004 =====
await run('seed cabang', `
 insert into branches(code,name) values ('CAB1','Cabang Satu');
 insert into stock select (select id from branches where code='CAB1'), id, 7 from products where code='A1';
 insert into roles(name,all_branches) values ('gudang',false);
 insert into role_permissions select (select id from roles where name='gudang'),'stock',false,true,true,false;
 insert into auth.users values ('00000000-0000-0000-0000-000000000004');
 insert into profiles(id,full_name,branch_id,role_id) select '00000000-0000-0000-0000-000000000004','Gudang',(select id from branches where code='PUSAT'),(select id from roles where name='gudang');`)
console.log('A1 attributes (tanpa stok):', JSON.stringify((await q(`select attributes from products where code='A1'`))[0].attributes))
console.log('kasir lihat stok semua toko A1:', JSON.stringify(await as(1, `select branch_code, qty from stock_by_branch('${A}')`)))
console.log('kasir baca tabel stock langsung (hanya cabangnya):', JSON.stringify(await as(1, `select qty from stock`)))
const call = async (n, sql) => { try { await as(n, sql); return 'OK' } catch (e) { return 'ERR: ' + e.message } }
console.log('pengadaan set_stock A1 PUSAT=20 :', await call(2, `select set_stock((select id from branches where code='PUSAT'),'${A}',20,'hitung fisik')`))
console.log('pengadaan barang masuk +5 CAB1  :', await call(2, `select adjust_stock((select id from branches where code='CAB1'),'${A}',5,'receive')`))
console.log('barang masuk negatif ditolak     :', await call(2, `select adjust_stock((select id from branches where code='CAB1'),'${A}',-5,'receive')`))
console.log('kasir tak boleh set_stock        :', await call(1, `select set_stock((select id from branches where code='PUSAT'),'${A}',99,null)`))
console.log('gudang (cabang PUSAT) ke CAB1    :', await call(4, `select adjust_stock((select id from branches where code='CAB1'),'${A}',5,'receive')`))
console.log('gudang ke PUSAT (cabangnya)      :', await call(4, `select adjust_stock((select id from branches where code='PUSAT'),'${A}',1,'receive')`))
console.log('stok A1 per cabang:', JSON.stringify(await q(`select b.code, s.qty from stock s join branches b on b.id=s.branch_id join products p on p.id=s.product_id where p.code='A1' order by 1`)), '(harus PUSAT 21, CAB1 12)')
console.log('movements:', JSON.stringify(await q(`select reason, qty_change, note from stock_movements where reason in ('opname','receive') order by id`)))

// ===== uji 005: hak granular =====
await run('seed superadmin', `
 insert into auth.users values ('00000000-0000-0000-0000-000000000005','sa@x.id');
 insert into profiles(id,full_name,branch_id,role_id) select '00000000-0000-0000-0000-000000000005','Super',(select id from branches where code='PUSAT'),(select id from roles where name='superadmin');`)
const U = (n) => `00000000-0000-0000-0000-00000000000${n}`
const kasirRole = (await q(`select id from roles where name='kasir'`))[0].id, pusat = (await q(`select id from branches where code='PUSAT'`))[0].id
const hp = async (n, f, a) => (await as(n, `select has_perm('${f}','${a}') as v`))[0].v
console.log('kasir ubah hak role -> forbidden        :', await call(1, `select set_role_permission('${kasirRole}','products',false,true,false,false)`))
console.log('superadmin beri kasir products.read     :', await call(5, `select set_role_permission('${kasirRole}','products',false,true,false,false)`), '| kasir has_perm products.r =', await hp(1,'products','r'))
console.log('superadmin ubah role superadmin ditolak :', await call(5, `select set_role_permission((select id from roles where name='superadmin'),'pos',false,false,false,false)`))
console.log('c/u/d tanpa read otomatis dapat read    :', await call(5, `select set_role_permission('${kasirRole}','members',true,false,false,false)`), '| members.r =', await hp(1,'members','r'))
console.log('override kasir pos.create=false         :', await call(5, `select set_user_permission('${U(1)}','pos',false,null,null,null)`), '| kasir pos.c =', await hp(1,'pos','c'), '(harus false)')
console.log('kasir jual saat dilarang                :', await sale(1,[{product_id:A,qty:1,discount_pct:0}],null,'qris'))
console.log('hapus override (semua null)             :', await call(5, `select set_user_permission('${U(1)}','pos',null,null,null,null)`), '| kasir pos.c =', await hp(1,'pos','c'), '(harus true)')
console.log('ubah hak diri sendiri ditolak           :', await call(5, `select set_user_permission('${U(5)}','pos',false,false,false,false)`))
console.log('ganti role diri sendiri ditolak         :', await call(5, `select set_user_role('${U(5)}','${kasirRole}','${pusat}')`))
console.log('pindah role kasir -> pengadaan          :', await call(5, `select set_user_role('${U(1)}',(select id from roles where name='pengadaan'),'${pusat}')`))
console.log('nonaktifkan user -> has_perm false      :', await call(5, `select set_user_active('${U(1)}',false)`), '| pos.r =', await hp(1,'pos','r'), '(harus false)')
console.log('tulis langsung role_permissions ditolak :', await call(5, `update role_permissions set can_delete=true`))
console.log('list_users superadmin / kasir           :', (await as(5,'select * from list_users()')).length, '/', (await as(3,'select * from list_users()')).length, '(kedua bukan 0 / harus 0)')
console.log('buat role baru oleh superadmin          :', await call(5, `select create_role('supervisor kasir','approve void',false)`), '| role sama lagi:', await call(5, `select create_role('supervisor kasir','x',false)`))

// ===== uji 006: domain email =====
await run('006', sql('supabase/manual_migrations/006_email_domain.sql'))
await run('006 ulang', sql('supabase/manual_migrations/006_email_domain.sql'))
const ins = async (email) => { try { await db.exec(`insert into auth.users(id,email) values (gen_random_uuid(), ${email===null?'null':`'${email}'`})`); return 'DITERIMA' } catch (e) { return 'DITOLAK: ' + e.message } }
console.log('siti@takom.id            :', await ins('siti@takom.id'))
console.log('SITI.K@TAKOM.ID (kapital):', await ins('SITI.K@TAKOM.ID'))
console.log('budi@gmail.com           :', await ins('budi@gmail.com'))
console.log('x@takom.id.evil.com      :', await ins('x@takom.id.evil.com'))
console.log('x@sub.takom.id           :', await ins('x@sub.takom.id'))
console.log('tanpa email (null)       :', await ins(null))

// ===== uji 007: keluarkan sesi =====
await run('007', sql('supabase/manual_migrations/007_revoke_sessions.sql'))
await run('007 ulang', sql('supabase/manual_migrations/007_revoke_sessions.sql'))
await run('seed sesi', `insert into auth.sessions(user_id) values ('${U(1)}'),('${U(1)}'),('${U(2)}');`)
console.log('user biasa memanggil revoke_user_sessions:', await call(1, `select revoke_user_sessions('${U(1)}')`))
await db.exec(`set role service_role`)
let r7 = 'OK'; try { await db.exec(`select revoke_user_sessions('${U(1)}')`) } catch (e) { r7 = 'ERR: ' + e.message }
await db.exec(`reset role`)
console.log('service_role memanggil                    :', r7, '| sesi tersisa:', JSON.stringify(await q(`select user_id from auth.sessions`)), '(harus hanya user 2)')

// ===== uji 008: cabang aktif =====
await run('008', sql('supabase/manual_migrations/008_active_branch.sql'))
await run('008 ulang', sql('supabase/manual_migrations/008_active_branch.sql'))
await db.exec(`update profiles set is_active = true where id = '${U(1)}'; update user_permissions set can_create = null where user_id = '${U(1)}'; update profiles set role_id = '${kasirRole}' where id = '${U(1)}'`)
const cab1 = (await q(`select id from branches where code='CAB1'`))[0].id
const stockAt = async (code, br) => (await q(`select s.qty from stock s join products p on p.id=s.product_id join branches b on b.id=s.branch_id where p.code='${code}' and b.code='${br}'`))[0]?.qty
const sale5 = async (n, branch) => { try { return JSON.stringify((await as(n, `select create_sale('${items([{product_id:A,qty:2,discount_pct:0}])}'::jsonb, null, 'qris', null, ${branch?`'${branch}'`:'null'}) as r`))[0].r.invoice_no) } catch (e) { return 'ERR: ' + e.message } }
console.log('my_scope superadmin / kasir          :', JSON.stringify(await as(5,'select * from my_scope()')), JSON.stringify(await as(1,'select * from my_scope()')))
const before = await stockAt('A1','CAB1')
console.log('superadmin jual atas nama CAB1       :', await sale5(5, cab1), '| stok CAB1', before, '->', await stockAt('A1','CAB1'), '(harus turun 2)')
console.log('kasir jual cabang lain (CAB1) ditolak:', await sale5(1, cab1))
console.log('kasir jual cabangnya sendiri (null)  :', await sale5(1, null))
console.log('cabang tidak valid ditolak           :', await sale5(5, '00000000-0000-0000-0000-0000000000aa'))
console.log('sales tercatat di cabang?            :', JSON.stringify(await q(`select b.code, count(*)::int n from sales s join branches b on b.id=s.branch_id group by 1 order by 1`)))
// ===== uji 017: idempotensi create_sale =====
await run('017', sql('supabase/manual_migrations/017_sale_idempotency.sql'))
await run('017 ulang', sql('supabase/manual_migrations/017_sale_idempotency.sql'))
const rid = '11111111-1111-4111-8111-111111111111'
const saleIdem = async (n, key) => {
  try { return JSON.stringify((await as(n, `select create_sale('${items([{product_id:A,qty:1,discount_pct:0}])}'::jsonb, null, 'qris', null, null, ${key ? `'${key}'` : 'null'}) as r`))[0].r) }
  catch (e) { return 'ERR: ' + e.message }
}
const pusat0 = await stockAt('A1','PUSAT')
const idem1 = await saleIdem(5, rid), pusat1 = await stockAt('A1','PUSAT')
const idem2 = await saleIdem(5, rid), pusat2 = await stockAt('A1','PUSAT')
console.log('idem kirim ulang kunci sama       :', idem1 === idem2, '| stok PUSAT', pusat0, '->', pusat1, '->', pusat2, '(harus turun 1 saja)')
console.log('idem baris bertanda kunci itu     :', JSON.stringify(await q(`select count(*)::int n from sales where request_id = '${rid}'`)), '(harus 1)')
console.log('idem kunci sama oleh kasir lain   :', await saleIdem(1, rid))
console.log('idem tanpa kunci tetap bisa       :', (await saleIdem(5, null)).slice(0, 26) + '…')

// ===== uji 018: tutup transaksi harian =====
await run('018', sql('supabase/manual_migrations/018_daily_close.sql'))
await run('018 ulang (idempoten)', sql('supabase/manual_migrations/018_daily_close.sql'))
const today = (await q(`select (now() at time zone 'Asia/Jakarta')::date::text d`))[0].d
const pusatDay = (await q(`select count(*) filter (where status='completed')::int c,
  coalesce(sum(total) filter (where status='completed'),0)::int net,
  coalesce(sum(total) filter (where status='completed' and payment_method='cash'),0)::int cash
  from sales where branch_id='${pusat}' and created_at >= '${today}'::date::timestamp at time zone 'Asia/Jakarta'
   and created_at < ('${today}'::date + 1)::timestamp at time zone 'Asia/Jakarta'`))[0]
const dsum = async (n, br, d = today) => { try { return (await as(n, `select daily_close_summary(${br ? `'${br}'` : 'null'}, '${d}') as r`))[0].r } catch (e) { return 'ERR: ' + e.message } }
const kSum = await dsum(1, null)
console.log('TUTUP: ringkasan kasir = hitungan langsung tabel sales :', kSum.totals.count, '/', pusatDay.c, '| total', kSum.totals.net, '/', pusatDay.net, '| tunai', kSum.cash_expected, '/', pusatDay.cash)
console.log('TUTUP: keuangan boleh melihat ringkasan             :', (await dsum(3, null)).branch_name)
console.log('TUTUP: pengadaan (tanpa hak daily_close) ditolak     :', await dsum(2, null))
const cashPlus = pusatDay.cash + 1500
console.log('TUTUP: kasir menutup hari ini                        :', JSON.stringify((await as(1, `select close_day(null, '${today}', ${cashPlus}, 'uji tutup') as r`))[0].r.closing))
console.log('TUTUP: menutup ulang ditolak                        :', await call(1, `select close_day(null, '${today}', 0, null)`))
console.log('TUTUP: tanggal tanpa transaksi ditolak              :', await call(1, `select close_day(null, '2001-01-01', 0, null)`))
console.log('TUTUP: tanggal yang belum terjadi ditolak           :', await call(1, `select close_day(null, '2100-01-01', 0, null)`))
console.log('TUTUP: keuangan TIDAK boleh menutup                :', await call(3, `select close_day(null, '${today}', 0, null)`))
console.log('TUTUP: superadmin boleh melihat cabang lain         :', await call(5, `select daily_close_summary('${cab1}', '${today}')`))
console.log('TUTUP: kasir cabang lain ditolak                    :', await call(1, `select close_day('${cab1}', '${today}', 0, null)`))
console.log('TUTUP: baca tabel: kasir PUSAT / CAB1               :', (await as(1, 'select * from daily_closings')).length, '/', (await as(4, 'select * from daily_closings')).length, '(harus 1 / 0)')
console.log('TUTUP: tulis langsung ke tabel ditolak              :', await call(1, `insert into daily_closings(branch_id, close_date, closed_by) values ('${pusat}', '2001-01-01', '${U(1)}')`))
console.log('TUTUP: tercatat di audit log                        :', (await q(`select count(*)::int n from audit_log where action='daily.close'`))[0].n >= 1)

// ===== uji 019: status tutup kasir per hari (halaman Rekap) =====
await run('019', sql('supabase/manual_migrations/019_closing_status.sql'))
await run('019 ulang (idempoten)', sql('supabase/manual_migrations/019_closing_status.sql'))
const cstat = async (n, br) => { try { return (await as(n, `select closing_status('${today}', '${today}', ${br ? `'${br}'` : 'null'}) as r`))[0].r } catch (e) { return 'ERR: ' + e.message } }
const cAll = await cstat(3, null)
const cPusat = cAll.days.find((d) => d.branch_id === pusat), cCab1 = cAll.days.find((d) => d.branch_id === cab1)
console.log('STATUS-TUTUP: keuangan lihat semua cabang           :', cAll.totals.days, 'hari |', cAll.totals.closed, 'tertutup |', cAll.totals.open, 'belum (harus 2/1/1)')
console.log('STATUS-TUTUP: hari PUSAT tertutup + snapshot cocok   :', cPusat.closed, '|', cPusat.count, 'trx |', cPusat.net, '| penutup:', cPusat.closed_by_name)
console.log('STATUS-TUTUP: hari CAB1 belum tertutup              :', cCab1.closed, '|', cCab1.count, 'trx (harus false)')
console.log('STATUS-TUTUP: kasir hanya cabangnya                 :', (await cstat(1, null)).days.map((d) => d.branch_name).join(','), '(harus PUSAT saja)')
console.log('STATUS-TUTUP: pengadaan ditolak                     :', (await cstat(2, null)))
console.log('STATUS-TUTUP: kasir lihat cabang lain ditolak       :', (await cstat(1, cab1)))
console.log('STATUS-TUTUP: rentang terbalik ditolak              :', await call(3, `select closing_status('${today}', '2001-01-01', null)`))
const cSnap = (await q(`select coalesce(sum(total_count),0)::int c, coalesce(sum(net),0)::int n from daily_closings where branch_id = '${pusat}' and close_date = '${today}'`))[0]
console.log('STATUS-TUTUP: angka = snapshot penutupan            :', cPusat.count === cSnap.c && Number(cPusat.net) === cSnap.n)

// ===== uji 020: tutup kasir HANYA role kasir + cabang Global =====
await run('020', sql('supabase/manual_migrations/020_kasir_only_global_branch.sql'))
await run('020 ulang (idempoten)', sql('supabase/manual_migrations/020_kasir_only_global_branch.sql'))
const keuanganRole = (await q(`select id from roles where name='keuangan'`))[0].id
const roleCan = async (name) => (await q(`select can_create from role_permissions rp join roles r on r.id=rp.role_id
  where r.name='${name}' and rp.feature_key='daily_close'`))[0]?.can_create
console.log('KASIR-ONLY: hak menutup kasir / keuangan             :', await roleCan('kasir'), '/', await roleCan('keuangan'), '(harus true / false)')
console.log('KASIR-ONLY: superadmin menutup ditolak              :', await call(5, `select close_day('${cab1}', '${today}', 0, null)`))
console.log('KASIR-ONLY: keuangan menutup ditolak                :', await call(3, `select close_day(null, '${today}', 0, null)`))
await q(`delete from daily_closings where branch_id='${pusat}' and close_date='${today}'`)
console.log('KASIR-ONLY: kasir tetap bisa menutup                :', await call(1, `select close_day(null, '${today}', ${cashPlus}, 'uji 020')`))
console.log('GLOBAL: akun keuangan lama jadi tanpa cabang        :', (await q(`select branch_id from profiles where id='${U(3)}'`))[0].branch_id === null)
console.log('GLOBAL: kasir tetap punya cabang                    :', (await q(`select branch_id from profiles where id='${U(1)}'`))[0].branch_id === pusat)
console.log('GLOBAL: role lintas cabang boleh tanpa cabang       :', await call(5, `select set_user_role('${U(3)}','${keuanganRole}', null)`))
console.log('GLOBAL: role kasir tanpa cabang ditolak             :', await call(5, `select set_user_role('${U(4)}','${kasirRole}', null)`))

// ===== uji 021: membership =====
await run('021', sql('supabase/manual_migrations/021_membership.sql'))
await run('021 ulang (idempoten)', sql('supabase/manual_migrations/021_membership.sql'))
const agen = (await q(`select r.id, r.all_branches from roles r where r.name = 'Agen Member'`))[0]
const agenPerm = (await q(`select feature_key, can_create, can_read, can_update, can_delete from role_permissions where role_id='${agen?.id}'`))
console.log('MEMBER: role Agen Member ada & Global             :', !!agen && agen.all_branches === true)
console.log('MEMBER: Agen Member CRUD members, fitur lain baca  :',
  JSON.stringify(agenPerm.find((p) => p.feature_key === 'members')) === '{"feature_key":"members","can_create":true,"can_read":true,"can_update":true,"can_delete":true}' &&
  agenPerm.filter((p) => p.feature_key !== 'members').every((p) => p.can_read && !p.can_create && !p.can_update && !p.can_delete) &&
  agenPerm.length === (await q(`select count(*)::int n from features`))[0].n)
const findm = async (n, s) => { try { return JSON.stringify(await as(n, `select * from find_member(${s === null ? 'null' : `'${s}'`})`)) } catch (e) { return 'ERR: ' + e.message } }
console.log('MEMBER: superadmin tambah member                  :', await call(5, `select member_save(null,'M-100','Budi Santoso',true)`))
console.log('MEMBER: nomor ganda (beda kapital) ditolak        :', await call(5, `select member_save(null,'m-100','Orang Lain',true)`))
console.log('MEMBER: nomor tidak valid ditolak                 :', await call(5, `select member_save(null,'M 100!','X',true)`))
console.log('MEMBER: nama kosong ditolak                       :', await call(5, `select member_save(null,'M-101','   ',true)`))
console.log('MEMBER: kasir mencari lewat nomor / nama          :', (await findm(1, 'M-100')).includes('Budi Santoso'), '/', (await findm(1, 'budi')).includes('M-100'))
console.log('MEMBER: pencarian kosong tidak mengembalikan apa pun:', await findm(1, '   '), '(harus [])')
console.log('MEMBER: pengadaan (tanpa hak member/pos) ditolak  :', await findm(2, 'budi'))
console.log('MEMBER: kasir tidak bisa menulis langsung ke tabel:', await call(1, `insert into members(member_no,name) values ('M-999','Kasir')`))
console.log('MEMBER: kasir tidak bisa mengubah/menghapus member:', await call(1, `select member_save((select id from members where member_no='M-100'),'M-100','Diubah Kasir',true)`), '/', await call(1, `select member_delete((select id from members where member_no='M-100'))`))
const impM = async (obj, ow) => { try { return JSON.stringify((await as(5, `select import_members('${JSON.stringify(obj).replace(/'/g, "''")}'::jsonb, ${ow}) as r`))[0].r) } catch (e) { return 'ERR: ' + e.message } }
console.log('MEMBER: impor 3 baris (1 ganda, 1 rusak)          :', await impM([{ member_no: 'M-101', name: 'Siti', is_active: true }, { member_no: 'M-100', name: 'Nama Lain', is_active: true }, { member_no: '', name: 'Tanpa Nomor' }], false))
console.log('MEMBER: impor dengan timpa memperbarui nama       :', await impM([{ member_no: 'm-100', name: 'Budi Baru', is_active: true }], true), '| baris sekarang:', (await q(`select name from members where member_no='M-100'`))[0].name)
console.log('MEMBER: simpan kolom lengkap (kota, segment, saldo):', await call(5, `select member_save(null,'M-102','Romo Yohanes',true,'{"lembaga":"Paroki Katedral","alamat":"Jl. Katedral 7","kota":"Jakarta","propinsi":"DKI Jakarta","telp":"021123456","sellular":"081234567890","segment":"Member","segment_detail":"Pastor","saldo":"8.450"}'::jsonb)`))
const m102 = (await q(`select city, institution, segment_detail, balance from members where member_no='M-102'`))[0]
console.log('MEMBER: kolom tersimpan sesuai CSV pemilik        :', m102?.city === 'Jakarta' && m102?.institution === 'Paroki Katedral' && m102?.segment_detail === 'Pastor' && Number(m102?.balance) === 8450)
console.log('MEMBER: saldo "1.234,50" dibaca 1234,50           :', Number((await q(`select _member_saldo('{"saldo":"1.234,50"}'::jsonb) as v`))[0].v) === 1234.5)
console.log('MEMBER: saldo bukan angka ditolak                 :', await call(5, `select member_save(null,'M-103','Salah Saldo',true,'{"saldo":"dua ribu"}'::jsonb)`))
console.log('MEMBER: kasir melihat kota/segment hasil cari     :', (await findm(1, 'romo')).includes('Jakarta') && (await findm(1, 'romo')).includes('Pastor'))
console.log('MEMBER: impor kolom lengkap                       :', await impM([{ member_no: 'M-104', name: 'Ibu Maria', is_active: true, lembaga: 'Sekolah', kota: 'Bandung', segment: 'Member', segment_detail: 'Guru/Dosen', saldo: '69500' }], false))
const m104 = (await q(`select city, segment_detail, balance from members where member_no='M-104'`))[0]
console.log('MEMBER: kolom hasil impor tersimpan               :', m104?.city === 'Bandung' && m104?.segment_detail === 'Guru/Dosen' && Number(m104?.balance) === 69500)
console.log('MEMBER: timpa tanpa kolom tidak mengosongkan      :', await impM([{ member_no: 'M-104', name: 'Ibu Maria Baru' }], true), '| kota:', (await q(`select city from members where member_no='M-104'`))[0].city)
console.log('MEMBER: baris bersaldo salah dihitung invalid     :', await impM([{ member_no: 'M-105', name: 'Salah Saldo', saldo: 'x' }], false))
const disc = (mem) => (mem === null
  ? sale(1, [{ product_id: A, qty: 1, discount_pct: 5 }], null, 'qris')
  : sale(1, [{ product_id: A, qty: 1, discount_pct: 5 }], mem, 'qris'))
console.log('MEMBER: diskon tanpa member ditolak               :', (await disc(null)).includes('member wajib'))
console.log('MEMBER: diskon dengan member tak terdaftar ditolak:', (await disc('M-404')).includes('tidak terdaftar'))
console.log('MEMBER: diskon dengan member aktif diterima       :', !!(await disc('M-100'))[0]?.r?.invoice_no)
console.log('MEMBER: nama member tercatat di transaksi         :', (await q(`select member_label from sales where discount_amount > 0 order by created_at desc limit 1`))[0].member_label)
console.log('MEMBER: member yang dipakai transaksi tak dihapus  :', await call(5, `select member_delete((select id from members where member_no='M-100'))`))
console.log('MEMBER: member tanpa transaksi bisa dihapus       :', await call(5, `select member_delete((select id from members where member_no='M-101'))`), '| sisa:', (await q(`select count(*)::int n from members`))[0].n)
console.log('MEMBER: impor tercatat di audit log               :', (await q(`select count(*)::int n from audit_log where action like 'member.%'`))[0].n >= 4)

// ===== uji 022: masa aktif member =====
await run('022', sql('supabase/manual_migrations/022_member_active_period.sql'))
await run('022 ulang (idempoten)', sql('supabase/manual_migrations/022_member_active_period.sql'))
console.log('MEMBER: set masa aktif (rentang)            :', await call(5, `select member_set_active_period((select id from members where member_no='M-100'),'2026-01-01','2026-12-31')`))
console.log('MEMBER: masa aktif tersimpan                :', new Date((await q(`select active_from, active_until from members where member_no='M-100'`))[0].active_until).toISOString().slice(0, 10) === '2026-12-31')
console.log('MEMBER: masa sampai sebelum mulai ditolak   :', await call(5, `select member_set_active_period((select id from members where member_no='M-100'),'2026-12-31','2026-01-01')`))
console.log('MEMBER: kasir tidak bisa ubah masa aktif    :', await call(1, `select member_set_active_period((select id from members where member_no='M-100'),'2027-01-01','2027-12-31')`))
console.log('MEMBER: member_save menyimpan masa aktif     :', await call(5, `select member_save(null,'M-106','Test Aktif',true,'{\"masa_mulai\":\"2026-06-01\",\"masa_sampai\":\"2027-05-31\"}'::jsonb)`))
console.log('MEMBER: find_member mengembalikan active_until:', (await findm(1, 'M-106')).includes('2027-05-31'))

// ===== uji 023: impor CSV produk =====
await run('023', sql('supabase/manual_migrations/023_import_products.sql'))
await run('023 ulang (idempoten)', sql('supabase/manual_migrations/023_import_products.sql'))
const impP = async (n, rows, ow) => { try { return JSON.stringify((await as(n, `select import_products('${JSON.stringify(rows).replace(/'/g, "''")}'::jsonb, ${ow}) as r`))[0].r) } catch (e) { return 'ERR: ' + e.message } }
console.log('PRODUK-IMPOR: tambah 2 produk (harga 0 otomatis nonaktif):', await impP(5, [{ code: 'C1', name: 'Buku C', price: 15000, author: 'Y', is_active: true }, { code: 'C2', name: 'Buku D', price: 0 }], false))
console.log('PRODUK-IMPOR: produk tersimpan                        :', JSON.stringify(await q(`select code, name, price, author, is_active from products where code in ('C1','C2') order by code`)))
console.log('PRODUK-IMPOR: kode ada tanpa timpa dilewati           :', await impP(5, [{ code: 'C1', name: 'Nama Baru', price: 99000 }], false), '| harga:', (await q(`select price from products where code='C1'`))[0].price)
console.log('PRODUK-IMPOR: dengan timpa memperbarui harga/nama     :', await impP(5, [{ code: 'c1', name: 'Nama Baru', price: 99000, is_active: true }], true), '| baris:', JSON.stringify(await q(`select name, price from products where code='C1'`)))
console.log('PRODUK-IMPOR: harga rusak / aktif harga 0 ditolak     :', await impP(5, [{ code: 'C3', name: 'Salah Harga', price: 'abc' }, { code: 'C4', name: 'Aktif Nol', price: 0, is_active: true }], false))
console.log('PRODUK-IMPOR: baris tanpa harga (produk baru) ditolak :', await impP(5, [{ code: 'C5', name: 'Tanpa Harga' }], false))
console.log('PRODUK-IMPOR: kasir tidak boleh mengimpor             :', await impP(1, [{ code: 'C6', name: 'Kasir', price: 1000 }], false))
console.log('PRODUK-IMPOR: tercatat di audit log                   :', (await q(`select count(*)::int n from audit_log where action='product.import'`))[0].n >= 1)

// ===== uji 035: impor produk besar (indeks kode tanpa beda huruf besar/kecil) =====
await run('035', sql('supabase/manual_migrations/035_products_import_speed.sql'))
await run('035 ulang (idempoten)', sql('supabase/manual_migrations/035_products_import_speed.sql'))
console.log('PRODUK-IMPOR: indeks kode tanpa beda huruf            :', (await q(`select count(*)::int n from pg_indexes where tablename='products' and indexname='products_code_key_idx'`))[0].n === 1)
console.log('PRODUK-IMPOR: impor tetap jalan setelah indeks        :', await impP(5, [{ code: 'C7', name: 'Buku G', price: 12000 }], false))
console.log('PRODUK-IMPOR: kode kecil/besar tetap dianggap sama    :', await impP(5, [{ code: 'c7', name: 'Buku G Baru', price: 13000 }], true), '| baris sama:', (await q(`select count(*)::int n from products where upper(btrim(code))='C7'`))[0].n === 1)

// ===== uji 036: satu baris bermasalah tidak menggagalkan seluruh impor produk =====
await run('036', sql('supabase/manual_migrations/036_import_products_safe_rows.sql'))
await run('036 ulang (idempoten)', sql('supabase/manual_migrations/036_import_products_safe_rows.sql'))
console.log('PRODUK-IMPOR: harga > batas kolom, baris itu saja ditolak:', await impP(5, [{ code: 'C8', name: 'Buku H', price: 12000 }, { code: 'C9', name: 'Rusak', price: 11000000000000 }], false), '| C8 tetap masuk:', (await q(`select count(*)::int n from products where code='C8'`))[0].n === 1)
console.log('PRODUK-IMPOR: timpa dengan harga > batas tidak merusak   :', await impP(5, [{ code: 'C1', name: 'Buku C', price: 99999999999999 }], true), '| harga C1 tetap:', (await q(`select price from products where code='C1'`))[0].price)

// ===== uji 024: urutan menu global =====
await run('024', sql('supabase/manual_migrations/024_app_settings_nav_order.sql'))
await run('024 ulang (idempoten)', sql('supabase/manual_migrations/024_app_settings_nav_order.sql'))
const navSave = async (n, arr) => { try { await as(n, `select save_nav_order('${JSON.stringify(arr).replace(/'/g, "''")}'::jsonb)`); return 'OK' } catch (e) { return 'ERR: ' + e.message } }
console.log('MENU: superadmin menyimpan urutan                     :', await navSave(5, ['/produk', '/pos']), '| tersimpan:', JSON.stringify((await q(`select value from app_settings where key='nav_order'`))[0]?.value))
console.log('MENU: kasir boleh membaca urutan                      :', JSON.stringify(await as(1, `select value from app_settings where key='nav_order'`)))
console.log('MENU: kasir tidak boleh mengubah urutan               :', await navSave(1, ['/pos']))
console.log('MENU: alamat bukan path ditolak                       :', await navSave(5, ['pos']))
console.log('MENU: alamat ganda ditolak                            :', await navSave(5, ['/pos', '/pos']))
console.log('MENU: perubahan tercatat di audit log                 :', (await q(`select count(*)::int n from audit_log where action='settings.nav_order'`))[0].n >= 1)

// ===== uji 025: pemberitahuan sistem =====
await run('025', sql('supabase/manual_migrations/025_notifications.sql'))
await run('025 ulang (idempoten)', sql('supabase/manual_migrations/025_notifications.sql'))
const notifSave = async (n, title, body = '') => { try { return (await as(n, `select notification_save('${title.replace(/'/g, "''")}', '${body.replace(/'/g, "''")}') as id`))[0].id } catch (e) { return 'ERR: ' + e.message } }
const notifDel = async (n, id) => { try { await as(n, `select notification_delete('${id}')`); return 'OK' } catch (e) { return 'ERR: ' + e.message } }
const nid = await notifSave(5, 'Pemeliharaan sistem', 'Server akan dijeda pukul 22.00 WIB.')
console.log('NOTIF: superadmin menulis pemberitahuan               :', typeof nid === 'string' && nid.length === 36, '| penulis:', (await q(`select created_by_name from notifications`))[0]?.created_by_name)
console.log('NOTIF: semua user (kasir) boleh membaca               :', (await as(1, 'select title, body from notifications')).length === 1)
console.log('NOTIF: kasir tidak boleh menulis                      :', await notifSave(1, 'Dari kasir'))
console.log('NOTIF: judul kosong ditolak                           :', await notifSave(5, '   '))
console.log('NOTIF: kasir tidak boleh menghapus                    :', await notifDel(1, nid))
console.log('NOTIF: superadmin menghapus                           :', await notifDel(5, nid), '| sisa:', (await q(`select count(*)::int n from notifications`))[0].n)
console.log('NOTIF: tercatat di audit log                          :', (await q(`select count(*)::int n from audit_log where action like 'notification.%'`))[0].n >= 2)

// ===== uji 026: format nota per cabang =====
await run('026', sql('supabase/manual_migrations/026_print_templates_per_branch.sql'))
await run('026 ulang (idempoten)', sql('supabase/manual_migrations/026_print_templates_per_branch.sql'))
const pusatId = (await q(`select id from branches where code='PUSAT'`))[0].id
const cab1Id = (await q(`select id from branches where code='CAB1'`))[0].id
const printSave = async (n, kind, cfg, branch) => {
  const c = `'${JSON.stringify(cfg).replace(/'/g, "''")}'::jsonb`
  try { await as(n, `select save_print_template('${kind}', ${c}${branch ? `, '${branch}'` : ''})`); return 'OK' } catch (e) { return 'ERR: ' + e.message }
}
console.log('NOTA: fitur format_nota tersedia                       :', (await q(`select 1 from features where key='format_nota'`)).length === 1)
console.log('NOTA: kasir punya hak format_nota                      :', (await as(1, `select has_perm('format_nota','u') as p`))[0].p)
console.log('NOTA: kasir menyimpan format cabangnya                 :', await printSave(1, 'receipt', { headerLines: ['Toko Pusat'] }, pusatId))
console.log('NOTA: kasir menolak menyimpan cabang lain              :', await printSave(1, 'receipt', { headerLines: ['X'] }, cab1Id))
console.log('NOTA: kasir tanpa cabang = format cabangnya sendiri    :', (await q(`select count(*)::int n from print_templates where kind='receipt' and branch_id='${pusatId}'`))[0].n === 1)
console.log('NOTA: superadmin menyimpan format global               :', await printSave(5, 'receipt', { headerLines: ['Global'] }))
console.log('NOTA: superadmin menyimpan format cabang lain          :', await printSave(5, 'receipt', { headerLines: ['Cab1'] }, cab1Id))
console.log('NOTA: tiap cabang punya baris sendiri                  :', (await q(`select count(*)::int n from print_templates where kind='receipt'`))[0].n === 3)
console.log('NOTA: pengadaan tidak boleh mengubah                   :', await printSave(2, 'receipt', { headerLines: ['X'] }, pusatId))
console.log('NOTA: kasir tidak bisa tulis tabel langsung            :', !!(await (async () => { try { await as(1, `insert into print_templates(kind,config) values ('invoice','{}')`); return false } catch { return true } })()))
console.log('NOTA: tercatat di audit log                            :', (await q(`select count(*)::int n from audit_log where action='print_template.save'`))[0].n >= 3)

// ===== uji 027: member toko KBS =====
await run('027', sql('supabase/manual_migrations/027_store_member_kbs.sql'))
await run('027 ulang (idempoten)', sql('supabase/manual_migrations/027_store_member_kbs.sql'))
await run('028', sql('supabase/manual_migrations/028_kbs_receipt_name_only.sql'))
await run('028 ulang (idempoten)', sql('supabase/manual_migrations/028_kbs_receipt_name_only.sql'))
await run('029', sql('supabase/manual_migrations/029_member_kbs_page.sql'))
await run('029 ulang (idempoten)', sql('supabase/manual_migrations/029_member_kbs_page.sql'))
const kbsImport = async (n, rows) => {
  const j = `'${JSON.stringify(rows).replace(/'/g, "''")}'::jsonb`
  try { return JSON.stringify((await as(n, `select import_kbs_members(${j}) as r`))[0].r) } catch (e) { return 'ERR: ' + e.message }
}
console.log('KBS: kasir tidak boleh mengimpor data             :', await kbsImport(1, [{ code: 'K1', name: 'Toko' }]))
console.log('KBS: superadmin mengimpor data                    :', await kbsImport(5, [{ code: 'k1', name: 'Toko Pusat KBS' }, { code: 'K2', name: 'Toko Cabang KBS' }]))
console.log('KBS: kode disimpan kapital                        :', (await q(`select code, name from kbs_members order by code`)).map((x) => x.code).join(','))
console.log('KBS: kasir mencari kode (maks. 20)                :', JSON.stringify(await as(1, `select * from kbs_member_search('K')`)))

const smSave = async (n, enabled, code, branch) => { const c = code ? `'${code}'` : 'null'; try { await as(n, `select store_member_save('${branch}', ${enabled}, ${c})`); return 'OK' } catch (e) { return 'ERR: ' + e.message } }
console.log('MEMBER TOKO: kasir menyalakan cabangnya           :', await smSave(1, true, 'K1', pusatId))
console.log('MEMBER TOKO: kasir cabang lain ditolak            :', await smSave(1, true, 'K2', cab1Id))
console.log('MEMBER TOKO: kode tidak dikenal ditolak           :', await smSave(1, true, 'ZZZ', pusatId))
console.log('MEMBER TOKO: pengadaan tidak boleh mengatur       :', await smSave(2, true, 'K1', pusatId))
console.log('MEMBER TOKO: superadmin mengatur cabang lain      :', await smSave(5, true, 'K2', cab1Id))
console.log('MEMBER TOKO: kasir membaca pengaturan cabangnya   :', JSON.stringify((await as(1, `select store_member_get('${pusatId}') as v`))[0].v))

await q(`update stock set qty = qty + 5 where branch_id = '${pusatId}' and product_id = '${A}'`)
const smSale = async (arr, member) => {
  try { return (await as(1, `select create_sale('${items(arr)}'::jsonb, ${member === null ? 'null' : `'${member}'`}, 'qris', null, null, null) as r`))[0].r }
  catch (e) { return 'ERR: ' + e.message }
}
const smNo = await smSale([{ product_id: A, qty: 1, discount_pct: 0 }], null)
console.log('MEMBER TOKO: nota hanya NAMA toko (tanpa kode)    :', smNo.member === 'Toko Pusat KBS' ? 'OK' : 'SALAH: ' + smNo.member)
console.log('MEMBER TOKO: tersimpan di baris transaksi         :', (await q(`select member_label from sales where id = '${smNo.sale_id}'`))[0]?.member_label === 'Toko Pusat KBS' ? 'OK' : 'SALAH')
console.log('MEMBER TOKO: member asli tetap NOMOR - Nama       :', (await smSale([{ product_id: A, qty: 1, discount_pct: 0 }], 'M-100')).member === 'M-100 - Budi Baru' ? 'OK' : 'SALAH')
console.log('MEMBER TOKO: diskon tetap wajib member asli       :', (await smSale([{ product_id: A, qty: 1, discount_pct: 5 }], null)).slice?.(0, 60))
await smSave(1, false, null, pusatId)
console.log('MEMBER TOKO: dimatikan -> transaksi tanpa member  :', (await smSale([{ product_id: A, qty: 1, discount_pct: 0 }], null)).member)
console.log('MEMBER TOKO: tercatat di audit log                :', (await q(`select count(*)::int n from audit_log where action in ('kbs_member.import','settings.store_member')`))[0].n >= 3)

// ===== uji 029: halaman Member KBS =====
const kbsList = async (n, query = '', active = false) => {
  try { return (await as(n, `select kbs_member_list('${query}', ${active}, 200, 0) as r`))[0].r } catch (e) { return 'ERR: ' + e.message }
}
const kbsSave = async (n, id, code, name, active = true) => {
  try { return (await as(n, `select kbs_member_save(${id ? `'${id}'` : 'null'}, '${code}', '${name}', ${active}) as r`))[0].r } catch (e) { return 'ERR: ' + e.message }
}
console.log('MEMBER KBS: fitur member_kbs tersedia                :', (await q(`select 1 from features where key='member_kbs'`)).length === 1)
console.log('MEMBER KBS: superadmin punya hak penuh               :', (await as(5, `select has_perm('member_kbs','c') and has_perm('member_kbs','r') and has_perm('member_kbs','u') and has_perm('member_kbs','d') as p`))[0].p)
console.log('MEMBER KBS: kasir tidak boleh membuka daftar         :', await kbsList(1))
const kbsPage = await kbsList(5)
console.log('MEMBER KBS: daftar + jumlah seluruh tabel            :', kbsPage.matched === 2 && kbsPage.total === 2 && kbsPage.active === 2 && kbsPage.rows.length === 2, JSON.stringify(kbsPage))
console.log('MEMBER KBS: pencarian nama (bukan hanya kode)        :', JSON.stringify(await kbsList(5, 'cabang')))
const k3 = await kbsSave(5, null, 'k3', 'Toko Baru KBS')
console.log('MEMBER KBS: superadmin menambah (kode kapital)       :', typeof k3 === 'string' && !k3.startsWith('ERR') && (await q(`select code from kbs_members where id='${k3}'`))[0]?.code === 'K3')
console.log('MEMBER KBS: mengubah nama                            :', (await kbsSave(5, k3, 'K3', 'Toko Baru Diubah')) === k3 && (await q(`select name from kbs_members where id='${k3}'`))[0]?.name === 'Toko Baru Diubah')
console.log('MEMBER KBS: kode ganda ditolak                       :', (await kbsSave(5, null, 'K1', 'Bentrok')).slice?.(0, 40))
console.log('MEMBER KBS: hapus toko yang tidak dipakai            :', await (async () => { try { await as(5, `select kbs_member_delete('${k3}')`); return (await q(`select count(*)::int n from kbs_members where id='${k3}'`))[0].n === 0 } catch { return false } })())
const k2id = (await q(`select id from kbs_members where code='K2'`))[0].id
console.log('MEMBER KBS: toko yang dipakai cabang tidak dihapus   :', await (async () => { try { await as(5, `select kbs_member_delete('${k2id}')`); return 'BISA DIHAPUS' } catch (e) { return 'ERR: ' + e.message } })())
console.log('MEMBER KBS: tercatat di audit log                    :', (await q(`select count(*)::int n from audit_log where action in ('kbs_member.save','kbs_member.delete')`))[0].n >= 3)

// ===== uji 030: halaman Cabang =====
await run('030', sql('supabase/manual_migrations/030_branches_page.sql'))
await run('030 ulang (idempoten)', sql('supabase/manual_migrations/030_branches_page.sql'))
const brList = async (n) => { try { return (await as(n, `select branch_list(true) as r`))[0].r } catch (e) { return 'ERR: ' + e.message } }
const brSave = async (n, id, code, name, short, pusat, active) => {
  try { return (await as(n, `select branch_save(${id ? `'${id}'` : 'null'}, '${code}', '${name}', ${short ? `'${short}'` : 'null'}, ${pusat}, ${active}) as r`))[0].r } catch (e) { return 'ERR: ' + e.message }
}
console.log('CABANG: fitur branches tersedia                       :', (await q(`select 1 from features where key='branches'`)).length === 1)
console.log('CABANG: superadmin punya hak penuh                    :', (await as(5, `select has_perm('branches','c') and has_perm('branches','r') and has_perm('branches','u') as p`))[0].p)
console.log('CABANG: kasir tidak boleh membuka daftar              :', await brList(1))
const bl = await brList(5)
console.log('CABANG: daftar memuat cabang & jumlah pegawai/stok    :', Array.isArray(bl) && bl.some((b) => b.code === 'PUSAT') && typeof bl[0].staff === 'number' && typeof bl[0].stock_qty === 'number')
const bNew = await brSave(5, null, 'baru', 'Takom Baru', 'TKB', false, true)
console.log('CABANG: superadmin menambah (kode jadi kapital)       :', typeof bNew === 'string' && !bNew.startsWith('ERR') && (await q(`select code, short_name from branches where id='${bNew}'`))[0]?.code === 'BARU')
console.log('CABANG: kode ganda ditolak                            :', String(await brSave(5, null, 'PUSAT', 'Nama Dua', null, false, true)).slice(0, 40))
console.log('CABANG: kasir tidak boleh mengubah                    :', await brSave(1, bNew, 'BARU', 'Diubah Kasir', null, false, true))
console.log('CABANG: cabang berstok tidak bisa dinonaktifkan       :', String(await brSave(5, cab1Id, 'CAB1', 'Cabang Satu', null, false, false)).slice(0, 60))
console.log('CABANG: pusat tidak bisa dinonaktifkan                :', String(await brSave(5, pusatId, 'PUSAT', 'Kantor Pusat', null, true, false)).slice(0, 60))
await q(`update stock set qty = 0 where branch_id = '${cab1Id}'`)
console.log('CABANG: menonaktifkan cabang tanpa stok               :', (await brSave(5, cab1Id, 'CAB1', 'Cabang Satu', null, false, false)) === cab1Id && (await q(`select is_active from branches where id='${cab1Id}'`))[0].is_active === false)
console.log('CABANG: ubah nama & singkatan                         :', (await brSave(5, bNew, 'BARU', 'Takom Baru Sekali', 'TKB1', false, true)) === bNew && (await q(`select short_name from branches where id='${bNew}'`))[0].short_name === 'TKB1')
console.log('CABANG: kode tidak sah ditolak                        :', String(await brSave(5, bNew, 'ADA SPASI', 'X', null, false, true)).slice(0, 50))
console.log('CABANG: pindah pusat (tetap satu pusat)               :', (await brSave(5, bNew, 'BARU', 'Takom Baru Sekali', 'TKB1', true, true)) === bNew && (await q(`select count(*)::int n from branches where is_pusat`))[0].n === 1)
console.log('CABANG: tulis langsung tabel ditolak                  :', await (async () => { try { await as(5, `insert into branches(code,name) values ('X1','X')`); return 'BISA' } catch { return true } })())
console.log('CABANG: tercatat di audit log                         :', (await q(`select count(*)::int n from audit_log where action='branch.save'`))[0].n >= 4)

// ===== uji 031: halaman Riwayat Aktivitas =====
await run('031', sql('supabase/manual_migrations/031_audit_page.sql'))
await run('031 ulang (idempoten)', sql('supabase/manual_migrations/031_audit_page.sql'))
const auditList = async (n, args = 'null, null, null, null, null, 200, 0') => {
  try { return (await as(n, `select audit_list(${args}) as r`))[0].r } catch (e) { return 'ERR: ' + e.message }
}
console.log('RIWAYAT: kasir tidak boleh membuka                    :', await auditList(1))
const au = await auditList(5)
console.log('RIWAYAT: daftar + jumlah + pilihan aksi               :', au && Array.isArray(au.rows) && au.total >= au.rows.length && au.actions.includes('branch.save') && au.actions.includes('sale.create'))
const auAction = await auditList(5, `null, null, 'branch.save', null, null, 200, 0`)
console.log('RIWAYAT: filter jenis aksi                            :', auAction.rows.length > 0 && auAction.rows.every((r) => r.action === 'branch.save'))
console.log('RIWAYAT: filter nama pelaku                           :', (await auditList(5, `null, null, null, 'Super', null, 200, 0`)).rows.length > 0)
console.log('RIWAYAT: filter jenis data                            :', (await auditList(5, `null, null, null, null, 'branches', 200, 0`)).rows.every((r) => r.entity === 'branches'))
console.log('RIWAYAT: pelaku ditampilkan dengan nama               :', (await auditList(5, `null, null, 'branch.save', null, null, 200, 0`)).rows[0]?.actor_name === 'Super')
console.log('RIWAYAT: rentang terbalik ditolak                     :', await auditList(5, `'2026-11-19', '2026-11-10', null, null, null, 200, 0`))
console.log('RIWAYAT: rentang > 366 hari ditolak                   :', await auditList(5, `'2024-01-01', '2026-11-19', null, null, null, 200, 0`))
console.log('RIWAYAT: tanggal masa depan ditolak                   :', await auditList(5, `null, '2099-01-01', null, null, null, 200, 0`))
console.log('RIWAYAT: isi audit tidak bisa diubah/ditambah         :', await (async () => { try { await as(5, `insert into audit_log(action) values ('palsu')`); return 'BISA' } catch { return true } })())

// ===== uji 032: rekap per kasir =====
await run('032', sql('supabase/manual_migrations/032_recap_by_cashier.sql'))
await run('032 ulang (idempoten)', sql('supabase/manual_migrations/032_recap_by_cashier.sql'))
const WIB = `(now() at time zone 'Asia/Jakarta')::date`
const csh = async (n, sql) => { try { return (await as(n, sql))[0].r } catch (e) { return 'ERR: ' + e.message } }
const cshDay = await csh(1, `select sales_by_cashier(${WIB} - 1, ${WIB}) as r`)
console.log('KASIR-REKAP: kasir membaca rekap cabangnya             :', Array.isArray(cshDay) && cshDay.length > 0 && typeof cshDay[0].cash_total === 'number', JSON.stringify(cshDay))
console.log('KASIR-REKAP: nama kasir & jumlah transaksi terisi      :', cshDay[0]?.cashier_name === 'Kasir' && cshDay[0]?.count > 0)
const recapTot = (await q(`select coalesce(sum(total),0) t from sales
  where status='completed' and branch_id = (select id from branches where code='PUSAT')
    and created_at >= ((${WIB} - 1)::timestamp at time zone 'Asia/Jakarta')
    and created_at < ((${WIB} + 1)::timestamp at time zone 'Asia/Jakarta')`))[0].t
console.log('KASIR-REKAP: total per kasir = total transaksi         :', Number(cshDay.reduce((a, x) => a + Number(x.total), 0)) === Number(recapTot))
console.log('KASIR-REKAP: cabang lain ditolak                      :', await csh(1, `select sales_by_cashier(${WIB} - 1, ${WIB}, '${cab1Id}') as r`))
console.log('KASIR-REKAP: rentang terbalik ditolak                 :', await csh(5, `select sales_by_cashier(${WIB}, ${WIB} - 5, null) as r`))
console.log('KASIR-REKAP: rentang > 366 hari ditolak               :', await csh(5, `select sales_by_cashier(date '2020-01-01', ${WIB}, null) as r`))
const cshClose = await csh(1, `select closing_by_cashier(null, ${WIB}) as r`)
console.log('KASIR-REKAP: tutup kasir melihat rincian per kasir     :', Array.isArray(cshClose) && cshClose.length > 0 && cshClose[0].cashier_name === 'Kasir')
console.log('KASIR-REKAP: tanggal masa depan ditolak               :', await csh(1, `select closing_by_cashier(null, ${WIB} + 1) as r`))
console.log('KASIR-REKAP: kasir lain tidak bisa membaca cabang lain :', await csh(1, `select closing_by_cashier('${cab1Id}', ${WIB}) as r`))

// ===== uji 033: purchase order =====
await run('033', sql('supabase/manual_migrations/033_purchase_orders.sql'))
await run('033 ulang (idempoten)', sql('supabase/manual_migrations/033_purchase_orders.sql'))
const poList = async (n, status = null) => {
  try { return (await as(n, `select po_list(${status ? `'${status}'` : 'null'}, 200) as r`))[0].r } catch (e) { return 'ERR: ' + e.message }
}
const poSaveT = async (n, id, branch, supplier, items) => {
  const j = `'${JSON.stringify(items).replace(/'/g, "''")}'::jsonb`
  try { return (await as(n, `select po_save(${id ? `'${id}'` : 'null'}, '${branch}', '${supplier}', null, null, ${j}) as r`))[0].r } catch (e) { return 'ERR: ' + e.message }
}
const poCall = async (n, sql) => { try { const v = (await as(n, sql))[0]?.r; return v === '' || v === null || v === undefined ? 'OK' : v } catch (e) { return 'ERR: ' + e.message } }
const usedBranch = pusatId
console.log('PO: kasir tidak boleh membuka daftar                  :', await poList(1))
console.log('PO: pengadaan membuat PO (2 barang)                  :', typeof (await poSaveT(2, null, usedBranch, 'Penerbit Uji', [{ product_id: A, qty: 5, cost: 4000 }, { product_id: B, qty: 3, cost: 1500 }])) === 'string')
const poRow = await q(`select id, po_no, status, supplier from purchase_orders order by created_at desc limit 1`)
const poId = poRow[0].id
console.log('PO: nomor & status draft                             :', /^PO-\d{6}-\d{4}$/.test(poRow[0].po_no) && poRow[0].status === 'draft')
const poList2 = await poList(2)
console.log('PO: daftar memuat barang & nilai                     :', poList2.length === 1 && poList2[0].item_count === 2 && poList2[0].total_qty === 8 && poList2[0].total_cost === 24500)
console.log('PO: ubah draft (1 barang)                            :', (await poSaveT(2, poId, usedBranch, 'Penerbit Uji', [{ product_id: A, qty: 7, cost: 4000 }])) === poId && (await q(`select count(*)::int n from purchase_order_items where po_id='${poId}'`))[0].n === 1)
console.log('PO: barang ganda ditolak                             :', String(await poSaveT(2, null, usedBranch, 'X', [{ product_id: A, qty: 1 }, { product_id: A, qty: 2 }])).slice(0, 40))
const stockBefore = (await q(`select coalesce(qty,0)::int n from stock where branch_id='${usedBranch}' and product_id='${A}'`))[0]?.n ?? 0
const costBefore = JSON.stringify((await q(`select attributes from product_costs where product_id='${A}'`))[0]?.attributes)
console.log('PO: terima PO                                        :', (await poCall(2, `select po_receive('${poId}') as r`)).po_no ? 'OK' : 'GAGAL')
const stockAfter = (await q(`select coalesce(qty,0)::int n from stock where branch_id='${usedBranch}' and product_id='${A}'`))[0]?.n ?? 0
console.log('PO: stok bertambah sesuai jumlah PO (7)              :', stockAfter - stockBefore === 7)
console.log('PO: harga beli TIDAK berubah                         :', JSON.stringify((await q(`select attributes from product_costs where product_id='${A}'`))[0]?.attributes) === costBefore)
console.log('PO: tercatat di riwayat stok                         :', (await q(`select count(*)::int n from stock_movements where reason='receive' and product_id='${A}'`))[0].n >= 1)
console.log('PO: terima dua kali ditolak                          :', String(await poCall(2, `select po_receive('${poId}') as r`)).slice(0, 40))
console.log('PO: PO diterima tidak bisa diubah                    :', String(await poSaveT(2, poId, usedBranch, 'X', [{ product_id: A, qty: 1 }])).slice(0, 40))
const po2 = await poSaveT(2, null, usedBranch, 'Batal Uji', [{ product_id: B, qty: 1 }])
console.log('PO: batalkan draft                                   :', (await poCall(2, `select po_cancel('${po2}') as r`)) === 'OK' && (await q(`select status from purchase_orders where id='${po2}'`))[0].status === 'cancelled')
console.log('PO: batalkan dua kali / terima batal ditolak         :', String(await poCall(2, `select po_receive('${po2}') as r`)).slice(0, 40))
console.log('PO: tercatat di audit log                            :', (await q(`select count(*)::int n from audit_log where action in ('purchase.save','purchase.receive','purchase.cancel')`))[0].n >= 4)

// ===== uji 034: nomor ID karyawan (baris Kasir pada struk) =====
await run('034', sql('supabase/manual_migrations/034_profile_employee_no.sql'))
await run('034 ulang (idempoten)', sql('supabase/manual_migrations/034_profile_employee_no.sql'))
const empSet = async (n, user, no) => {
  try { await as(n, `select set_user_employee_no('${user}', ${no === null ? 'null' : `'${no}'`})`); return 'OK' } catch (e) { return 'ERR: ' + e.message }
}
console.log('ID KARYAWAN: kasir tidak boleh mengubah              :', await empSet(1, U(1), 'K-1'))
console.log('ID KARYAWAN: superadmin mengisi (dirapikan)           :', await empSet(5, U(1), ' 2341 ') === 'OK' && (await q(`select employee_no from profiles where id='${U(1)}'`))[0].employee_no === '2341')
console.log('ID KARYAWAN: isi tidak sah ditolak                   :', (await empSet(5, U(1), 'ab cd')).slice(0, 40))
console.log('ID KARYAWAN: list_users memuat ID                    :', (await as(5, 'select * from list_users()')).find((x) => x.id === U(1))?.employee_no === '2341')
const empSale = (await q(`select id from sales where cashier_id='${U(1)}' order by created_at desc limit 1`))[0]?.id
console.log('ID KARYAWAN: cetak ulang memuat ID kasir             :', (await as(5, `select sale_detail('${empSale}') as r`))[0].r.cashier_employee_no === '2341')
console.log('ID KARYAWAN: kosongkan (null)                        :', await empSet(5, U(1), null) === 'OK' && (await as(5, `select sale_detail('${empSale}') as r`))[0].r.cashier_employee_no === null)
console.log('ID KARYAWAN: tulis langsung tabel ditolak            :', await (async () => { try { await as(5, `update profiles set employee_no='X'`); return 'BISA' } catch { return true } })())
await empSet(5, U(1), '2341')
console.log('ID KARYAWAN: tercatat di audit log                   :', (await q(`select count(*)::int n from audit_log where action='user.employee_no'`))[0].n >= 3)

// ===== uji 037: impor member & KBS tahan satu baris rusak =====
await run('037', sql('supabase/manual_migrations/037_import_members_safe_rows.sql'))
await run('037 ulang (idempoten)', sql('supabase/manual_migrations/037_import_members_safe_rows.sql'))
console.log('MEMBER-IMPOR: status tidak sah hanya melewati baris itu  :', await impM([{ member_no: 'M-201', name: 'Ani' }, { member_no: 'M-202', name: 'Budi', is_active: 'bukan-boolean' }], false), '| M-201 masuk:', (await q(`select count(*)::int n from members where member_no='M-201'`))[0].n === 1)
console.log('MEMBER-IMPOR: saldo tidak sah hanya melewati baris itu   :', await impM([{ member_no: 'M-203', name: 'Citra', saldo: '99999999999999' }, { member_no: 'M-204', name: 'Dewi', saldo: '8.450' }], false), '| M-204 masuk:', (await q(`select count(*)::int n from members where member_no='M-204'`))[0].n === 1)
console.log('MEMBER-IMPOR: timpa tetap jalan setelah baris rusak      :', await impM([{ member_no: 'M-201', name: 'Ani Baru' }, { member_no: 'M-204', name: 'Dewi', saldo: 'x' }], true), '| nama M-201:', (await q(`select name from members where member_no='M-201'`))[0].name)
console.log('KBS-IMPOR: status tidak sah hanya melewati baris itu     :', await kbsImport(5, [{ code: 'Z1', name: 'Toko Satu' }, { code: 'Z2', name: 'Toko Dua', is_active: 'x' }]), '| Z1 masuk:', (await q(`select count(*)::int n from kbs_members where code='Z1'`))[0].n === 1)
console.log('KBS-IMPOR: timpa (upsert) nama toko tetap jalan          :', await kbsImport(5, [{ code: 'Z1', name: 'Toko Satu Baru' }]), '| nama:', (await q(`select name from kbs_members where code='Z1'`))[0].name)

// ===== uji 038: hapus transaksi (arsip bisa dipulihkan / hapus permanen) =====
await run('038', sql('supabase/manual_migrations/038_sales_delete.sql'))
await run('038 ulang (idempoten)', sql('supabase/manual_migrations/038_sales_delete.sql'))
const stockAOf = async () => (await q(`select qty from stock where branch_id='${pusatId}' and product_id='${A}'`))[0]?.qty
console.log('HAPUS-TRX: fitur & hak superadmin                     :', (await q(`select count(*)::int n from features where key='sales_delete'`))[0].n === 1 && (await hp(5, 'sales_delete', 'd')))
console.log('HAPUS-TRX: kasir tidak otomatis mendapat hak          :', await hp(1, 'sales_delete', 'u'))
const st0 = await stockAOf()
const hs = (await sale(1, [{ product_id: A, qty: 2, discount_pct: 0 }], null, 'cash', 100000))[0].r
const hsId = hs.sale_id
const st1 = await stockAOf()
console.log('HAPUS-TRX: transaksi uji dibuat (stok turun 2)        :', st0 - st1 === 2)
console.log('HAPUS-TRX: kasir ditolak mengarsipkan                 :', (await call(1, `select sales_archive('${hsId}','x')`)).startsWith('ERR'))
console.log('HAPUS-TRX: alasan kosong ditolak                      :', (await call(5, `select sales_archive('${hsId}','   ')`)).startsWith('ERR'))
console.log('HAPUS-TRX: superadmin mengarsipkan                    :', await call(5, `select sales_archive('${hsId}','data uji')`))
console.log('HAPUS-TRX: hilang dari sales + rincian, stok kembali  :', (await q(`select count(*)::int n from sales where id='${hsId}'`))[0].n === 0 && (await q(`select count(*)::int n from sale_items where sale_id='${hsId}'`))[0].n === 0 && (await stockAOf()) === st0)
console.log('HAPUS-TRX: daftar arsip & hak baca                    :', (await as(5, `select sales_archive_list(1,20,null) as r`))[0].r.total_rows === 1 && (await call(1, `select sales_archive_list(1,20,null)`)).startsWith('ERR'))
console.log('HAPUS-TRX: tulis tabel arsip langsung ditolak         :', await (async () => { try { await as(5, `insert into sales_archive(id,invoice_no,branch_id,sale_created_at,status,total,payment_method,reason,payload) values (gen_random_uuid(),'X','${pusatId}',now(),'completed',0,'cash','x','{}')`); return 'BISA' } catch { return true } })())
console.log('HAPUS-TRX: pulihkan arsip                             :', await call(5, `select sales_restore('${hsId}')`))
console.log('HAPUS-TRX: transaksi kembali, stok turun lagi         :', (await q(`select count(*)::int n from sales where id='${hsId}'`))[0].n === 1 && (await stockAOf()) === st1)
console.log('HAPUS-TRX: rincian barang ikut pulih                  :', (await q(`select count(*)::int n from sale_items where sale_id='${hsId}'`))[0].n === 1)

// transaksi lama (diset 2020) untuk uji bersihkan massal
await db.exec(`update sales set created_at = timestamptz '2020-03-05 10:00:00+07' where id='${hsId}'`)
const hs2 = (await sale(1, [{ product_id: A, qty: 1, discount_pct: 0 }], null, 'qris'))[0].r
await db.exec(`update sales set created_at = timestamptz '2020-03-06 10:00:00+07' where id='${hs2.sale_id}'`)
const prev = (await as(5, `select sales_purge_preview('2020-03-05','2020-03-06',null) as r`))[0].r
console.log('HAPUS-TRX: pratinjau massal (2 trx)                   :', prev.count === 2 && Number(prev.total) === Number(hs.total) + Number(hs2.total))
console.log('HAPUS-TRX: pratinjau ditolak untuk kasir              :', (await call(1, `select sales_purge_preview('2020-03-05','2020-03-06',null)`)).startsWith('ERR'))
console.log('HAPUS-TRX: kasir ditolak membersihkan data            :', (await call(1, `select sales_purge('2020-03-05','2020-03-06',null,'x',true)`)).startsWith('ERR'))
console.log('HAPUS-TRX: bersihkan massal (arsip dulu)              :', JSON.stringify((await as(5, `select sales_purge('2020-03-05','2020-03-05',null,'data uji',true) as r`))[0].r))
console.log('HAPUS-TRX: arsip bertambah, transaksi hilang          :', (await q(`select count(*)::int n from sales_archive where id='${hsId}'`))[0].n === 1 && (await q(`select count(*)::int n from sales where id='${hsId}'`))[0].n === 0)
console.log('HAPUS-TRX: bersihkan massal (hapus permanen)          :', JSON.stringify((await as(5, `select sales_purge('2020-03-06','2020-03-06',null,'data uji',false) as r`))[0].r))
console.log('HAPUS-TRX: permanen tidak masuk arsip                 :', (await q(`select count(*)::int n from sales_archive where id='${hs2.sale_id}'`))[0].n === 0 && (await q(`select count(*)::int n from sales where id='${hs2.sale_id}'`))[0].n === 0)
console.log('HAPUS-TRX: rentang terbalik ditolak                   :', (await call(5, `select sales_purge('2020-03-06','2020-03-05',null,'x',true)`)).startsWith('ERR'))
console.log('HAPUS-TRX: tercatat di audit log                      :', (await q(`select count(*)::int n from audit_log where action in ('sale.archive','sale.purge','sale.purge_bulk','sale.restore')`))[0].n >= 5)

// status migrasi (dipakai juga untuk panduan pemilik)
console.log('STATUS:', JSON.stringify(await q(`
 select '002' as migrasi, exists(select 1 from information_schema.columns where table_name='products' and column_name='author') as sudah
 union all select '003', to_regclass('public.product_costs') is not null
 union all select '004', to_regprocedure('public.stock_by_branch(uuid)') is not null
 union all select '005', to_regclass('public.user_permissions') is not null
 union all select '006', exists(select 1 from pg_trigger where tgname='enforce_email_domain')
 union all select '007', to_regprocedure('public.revoke_user_sessions(uuid)') is not null
 union all select '008', to_regprocedure('public.my_scope()') is not null
 union all select '017', exists(select 1 from information_schema.columns where table_name='sales' and column_name='request_id')
 union all select '018', to_regclass('public.daily_closings') is not null
 union all select '019', to_regprocedure('public.closing_status(date,date,uuid)') is not null
 union all select '020', to_regprocedure('public._is_kasir(uuid)') is not null
 union all select '021', to_regprocedure('public.member_save(uuid,text,text,boolean,jsonb)') is not null
 union all select '022', to_regprocedure('public.member_set_active_period(uuid,date,date)') is not null
 union all select '023', to_regprocedure('public.import_products(jsonb,boolean)') is not null
 union all select '024', to_regprocedure('public.save_nav_order(jsonb)') is not null
 union all select '025', to_regprocedure('public.notification_save(text,text)') is not null
 union all select '026', exists(select 1 from information_schema.columns where table_name='print_templates' and column_name='branch_id')
 union all select '027', to_regprocedure('public.store_member_save(uuid,boolean,text)') is not null
 union all select '028', pg_get_functiondef(to_regprocedure('public.create_sale(jsonb,text,payment_method,numeric,uuid,uuid)')::oid) like '%v_member_label := v_sm_name;%'
 union all select '029', exists(select 1 from features where key='member_kbs')
 union all select '030', to_regprocedure('public.branch_save(uuid,text,text,text,boolean,boolean)') is not null
 union all select '031', to_regprocedure('public.audit_list(date,date,text,text,text,int,int)') is not null
 union all select '032', to_regprocedure('public.sales_by_cashier(date,date,uuid)') is not null
 union all select '033', to_regprocedure('public.po_save(uuid,uuid,text,date,text,jsonb)') is not null
 union all select '034', exists(select 1 from information_schema.columns where table_name='profiles' and column_name='employee_no')
 union all select '035', exists(select 1 from pg_indexes where tablename='products' and indexname='products_code_key_idx')
 union all select '036', pg_get_functiondef(to_regprocedure('public.import_products(jsonb,boolean)')::oid) like '%harga di atas ini pasti salah ketik%'
 union all select '037', pg_get_functiondef(to_regprocedure('public.import_members(jsonb,boolean)')::oid) like '%hanya kolom yang ADA di file yang ditimpa%'
   and pg_get_functiondef(to_regprocedure('public.import_kbs_members(jsonb)')::oid) like '%v_exists := exists%'
 union all select '038', to_regprocedure('public.sales_archive(uuid,text)') is not null
   and to_regclass('public.sales_archive') is not null`)))
