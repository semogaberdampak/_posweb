// Uji pemulihan (restore): susun SQL dari backup tiruan, lalu JALANKAN di PGlite untuk memastikan
// data (termasuk id identity, kolom generated, urutan tabel, trigger, nomor nota) kembali dengan benar.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { TABLES } from '../scripts/lib/backup-core.mjs'
import { buildRestoreSql } from '../scripts/lib/restore-core.mjs'

let ok = 0, bad = 0
const t = (n, c, d = '') => { c ? ok++ : bad++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  <-- ' + d}`) }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-'))
const dir = path.join(tmp, 'pos-20261119-220000')
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

const products = Array.from({ length: 5 }, (_, i) => ({
  id: `00000000-0000-0000-0000-00000000010${i}`,
  code: `A${i}`,
  name: i === 0 ? 'Buku "kutip" & garis\nbaris $j$ é' : `Buku ${i}`,
  price: 10000 + i,
  attributes: [{ k: 'pengarang', v: 'X' }],
  updated_by: '00000000-0000-0000-0000-0000000000a1',
  updated_at: '2026-11-01T10:00:00+07:00',
}))
const closing = {
  id: 'c-1', branch_id: 'PUSAT', close_date: '2026-11-18', total_count: 3,
  cash_expected: 100, cash_counted: 90, cash_difference: -10, note: 'hitung ulang',
}

function writeBackup(data, authUsers = [{ id: 'u-1', email: 'rahasia@takom.id', created_at: '2026-01-01' }]) {
  fs.mkdirSync(dir, { recursive: true })
  const files = {}
  for (const [name] of TABLES) {
    const rows = data[name] ?? []
    const file = path.join(dir, `${name}.jsonl.gz`)
    fs.writeFileSync(file, zlib.gzipSync(rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')))
    files[`${name}.jsonl.gz`] = { rows: rows.length, sha256: sha(file) }
  }
  const af = path.join(dir, 'auth_users.jsonl.gz')
  fs.writeFileSync(af, zlib.gzipSync(authUsers.map((r) => JSON.stringify(r)).join('\n') + '\n'))
  files['auth_users.jsonl.gz'] = { rows: authUsers.length, sha256: sha(af) }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 1, created_at: '2026-11-19T22:00:00.000Z', files }, null, 2))
}

const data = {
  products,
  stock: [{ branch_id: 'PUSAT', product_id: '00000000-0000-0000-0000-000000000100', qty: 7 }],
  sales: [{ id: 's-1', invoice_no: 'INV-261119-000042', branch_id: 'PUSAT', cashier_id: '00000000-0000-0000-0000-0000000000a1', total: 20000, created_at: '2026-11-19T10:00:00+07:00', request_id: '00000000-0000-0000-0000-000000000001' }],
  sale_items: [
    { id: 10, sale_id: 's-1', code: 'A0', qty: 1 },
    { id: 11, sale_id: 's-1', code: 'A1', qty: 1 },
  ],
  daily_closings: [closing],
}
writeBackup(data)

const r = await buildRestoreSql({ dir, batchSize: 2, now: new Date(2026, 10, 19, 23, 0, 0) })
const s = r.sql

// ---- isi SQL ----
t('baris dibaca semua tabel + total dihitung', r.totalRows === 5 + 1 + 1 + 2 + 1, String(r.totalRows))
t('kode tabel dengan data muncul lengkap', ['products', 'stock', 'sales', 'sale_items', 'daily_closings'].every((x) => s.includes(`public."${x}"`)))
t('identitas dipertahankan (OVERRIDING SYSTEM VALUE)', /insert into public\."sale_items" overriding system value/.test(s))
t('pakai jsonb_populate_recordset + on conflict do nothing', s.includes('jsonb_populate_recordset') && (s.match(/on conflict do nothing;/g) ?? []).length === r.stats.reduce((a, x) => a + x.statements, 0))
t('batch dihormati: 5 produk @2 baris = 3 pernyataan', (s.match(/insert into public\."products"/g) ?? []).length === 3)
t('kolom generated cash_difference TIDAK diisi', /insert into public\."daily_closings" \(([^)]*)\)/.exec(s)?.[1].includes('cash_difference') === false && !s.includes('x."cash_difference"'))
t('urutan tabel: produk -> stok -> penjualan -> rincian', s.indexOf('"products"') < s.indexOf('"stock"') && s.indexOf('"stock"') < s.indexOf('"sales"') && s.indexOf('"sales"') < s.indexOf('"sale_items"'))
t('trigger produk dimatikan sebelum insert, dinyalakan sesudahnya',
  s.indexOf('disable trigger user') < s.indexOf('insert into public."products"') && s.indexOf('insert into public."sale_items"') < s.indexOf('enable trigger user'))
t('penghitung di majukan (identity + invoice_seq 42)', /pg_get_serial_sequence\('public\."sale_items"', 'id'\)/.test(s) && /greatest\(42, \(select last_value from public\.invoice_seq\)\)/.test(s))
t('tidak ada data akun yang bocor ke SQL', !s.includes('rahasia@takom.id') && s.includes('1 akun'))
t('semua di dalam satu transaksi', s.indexOf('begin;') < s.indexOf('insert into') && s.indexOf('commit;') > s.lastIndexOf('setval('))

// ---- jalankan di Postgres tiruan ----
const db = new PGlite()
const schema = `
create schema auth;
create table auth.users(id uuid primary key, email text);
insert into auth.users values ('00000000-0000-0000-0000-0000000000a1','kasir@takom.id');
create table products (
  id uuid primary key default gen_random_uuid(),
  code text unique not null, name text not null, price numeric not null,
  attributes jsonb, updated_by uuid, updated_at timestamptz
);
create function trg_stamp() returns trigger language plpgsql as $$
begin new.updated_by := null; new.updated_at := now(); return new; end $$;
create trigger products_stamp before insert on products for each row execute function trg_stamp();
create table stock (branch_id text, product_id text, qty int, primary key (branch_id, product_id));
create table sales (id text primary key, invoice_no text unique not null, branch_id text, cashier_id uuid, total numeric, created_at timestamptz, request_id uuid unique);
create sequence invoice_seq;
create table sale_items (id bigint generated always as identity primary key, sale_id text not null, code text, qty int);
create table daily_closings (
  id text primary key, branch_id text, close_date date, total_count int,
  cash_expected numeric, cash_counted numeric,
  cash_difference numeric generated always as (case when cash_counted is null then null else cash_counted - cash_expected end) stored,
  note text
);`
try {
  await db.exec(schema)
  await db.exec(s)
  const q = async (x) => (await db.query(x)).rows
  const got = await q('select count(*)::int n, count(distinct id)::int d from products')
  const one = await q("select id from products where code='A0'")
  t('restore: 5 produk kembali dengan id aslinya', got[0].n === 5 && got[0].d === 5 && one[0].id === products[0].id, JSON.stringify(got))
  const u = await q("select name, updated_by, price from products where code='A0'")
  t('restore: teks berkutip/newline/dollar utuh & trigger tidak menimpa updated_by', u[0].name === products[0].name && String(u[0].updated_by) === products[0].updated_by, JSON.stringify(u[0]))
  const d = await q("select cash_difference from daily_closings where id='c-1'")
  t('restore: kolom generated dihitung ulang (-10)', Number(d[0].cash_difference) === -10, JSON.stringify(d))
  const n1 = await q("select nextval('sale_items_id_seq') n, nextval('invoice_seq') inv")
  t('restore: nomor berikutnya lanjut setelah data lama (sale_items 12, nota 43)', Number(n1[0].n) === 12 && Number(n1[0].inv) === 43, JSON.stringify(n1[0]))
  await db.exec(s)
  const again = await q('select count(*)::int n from products')
  t('restore diulang aman (tidak menggandakan)', again[0].n === 5, JSON.stringify(again[0]))
} catch (e) {
  t('SQL pemulihan dapat dijalankan', false, e.message)
}

// ---- penolakan ----
let err = ''
const broken = path.join(tmp, 'pos-20260101-000000')
fs.cpSync(dir, broken, { recursive: true })
fs.rmSync(path.join(broken, 'stock.jsonl.gz'))
try { await buildRestoreSql({ dir: broken }) } catch (e) { err = e.message }
t('backup rusak ditolak, tidak menghasilkan SQL', /tidak utuh/.test(err), err)

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\nHASIL: ${ok} lulus, ${bad} gagal`)
process.exit(bad ? 1 : 0)
