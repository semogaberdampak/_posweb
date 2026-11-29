// Inti PEMULIHAN (restore) backup: membaca folder backup yang sudah diverifikasi, lalu menyusun
// satu berkas SQL yang dijalankan di Supabase SQL Editor (role postgres).
//
// Kenapa SQL, bukan API? Kolom `id` di beberapa tabel bertipe `generated always as identity`
// sehingga PostgREST tidak bisa mengisinya. SQL memakai `OVERRIDING SYSTEM VALUE` untuk itu.
//
// Sifat skrip:
//  - hanya MENAMBAH baris yang belum ada (`on conflict do nothing`) -> tidak pernah menimpa/menghapus
//  - satu transaksi: gagal di tengah = tidak ada yang tersimpan
//  - trigger produk dimatikan sementara agar `updated_by`/`updated_at` dan riwayat harga tidak berubah
//  - akun login (auth.users) TIDAK dipulihkan (backup hanya menyimpan daftar akun tanpa kata sandi)
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import readline from 'node:readline'
import { TABLES, DIR_RE, verifyBackup } from './backup-core.mjs'

/** Tabel dengan kolom `id bigint generated always as identity` (perlu OVERRIDING SYSTEM VALUE). */
export const IDENTITY_TABLES = new Set(['product_price_history', 'stock_movements', 'sale_items', 'audit_log', 'purchase_order_items'])

/** Kolom hasil hitungan database yang tidak boleh diisi (harus dihitung ulang saat insert). */
export const GENERATED_COLUMNS = { daily_closings: ['cash_difference'] }

/** Tag dollar-quoting yang tidak muncul di dalam isi JSON. */
function dollarTag(payload) {
  for (let i = 0; ; i++) {
    const tag = i ? `$j${i}$` : '$j$'
    if (!payload.includes(tag)) return tag
  }
}

const ident = (s) => `"${String(s).replaceAll('"', '""')}"`

async function* readRows(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity })
  for await (const line of rl) if (line.trim()) yield JSON.parse(line)
}

/** Nomor urut terakhir dari invoice `INV-YYMMDD-000123` (dipakai untuk memajukan invoice_seq). */
function invoiceNumber(no) {
  const m = /-(\d+)$/.exec(String(no ?? ''))
  return m ? Number(m[1]) : 0
}

/**
 * Susun berkas SQL pemulihan dari sebuah folder backup.
 * @returns {{ sql: string, stats: {table: string, rows: number, statements: number}[], totalRows: number, accounts: number }}
 */
export async function buildRestoreSql({ dir, batchSize = 500, now = new Date() }) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000) throw new Error('batchSize 1..5000')
  const check = await verifyBackup(dir)
  if (!check.ok) throw new Error('backup tidak utuh: ' + check.problems.join('; '))
  const man = check.manifest

  const head = []
  const stats = []
  let totalRows = 0
  let invoiceMax = 0
  let accounts = 0

  for (const [table] of TABLES) {
    const info = man.files[`${table}.jsonl.gz`]
    if (!info || info.rows === 0) { stats.push({ table, rows: 0, statements: 0 }); continue }
    const generated = GENERATED_COLUMNS[table] ?? []
    const file = path.join(dir, `${table}.jsonl.gz`)
    let columns = null
    let buffer = []
    let statements = 0
    let counted = 0

    const flush = () => {
      if (!buffer.length) return
      const payload = JSON.stringify(buffer)
      const tag = dollarTag(payload)
      const target = `public.${ident(table)}`
      const override = IDENTITY_TABLES.has(table) ? ' overriding system value' : ''
      let stmt
      if (generated.length) {
        if (!columns) throw new Error(`${table}: tidak ada baris untuk menentukan kolom`)
        stmt = `insert into ${target} (${columns.map(ident).join(', ')})${override}\n` +
          `select ${columns.map((c) => `x.${ident(c)}`).join(', ')}\n` +
          `from jsonb_populate_recordset(null::${target}, ${tag}${payload}${tag}::jsonb) as x\n` +
          'on conflict do nothing;'
      } else {
        stmt = `insert into ${target}${override}\n` +
          `select * from jsonb_populate_recordset(null::${target}, ${tag}${payload}${tag}::jsonb)\n` +
          'on conflict do nothing;'
      }
      head.push(`-- ${table}: ${buffer.length} baris`, stmt)
      statements++
      buffer = []
    }

    for await (const row of readRows(file)) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${table}: baris tidak valid`)
      counted++
      if (table === 'sales') invoiceMax = Math.max(invoiceMax, invoiceNumber(row.invoice_no))
      if (generated.length) {
        const keys = Object.keys(row).filter((k) => !generated.includes(k))
        if (!columns) columns = keys
        else if (keys.length !== columns.length || keys.some((k) => !columns.includes(k))) {
          throw new Error(`${table}: susunan kolom berbeda antar baris (backup dibuat dengan versi aplikasi berbeda?)`)
        }
      }
      buffer.push(row)
      if (buffer.length >= batchSize) flush()
    }
    flush()
    if (counted !== info.rows) throw new Error(`${table}: terbaca ${counted} baris, manifest mencatat ${info.rows}`)
    totalRows += counted
    stats.push({ table, rows: counted, statements })
  }

  accounts = man.files['auth_users.jsonl.gz']?.rows ?? 0

  const seq = []
  for (const t of IDENTITY_TABLES) {
    const s = stats.find((x) => x.table === t)
    if (!s?.rows) continue
    const target = `public.${ident(t)}`
    seq.push(
      `select setval(pg_get_serial_sequence('${target}', 'id'),\n` +
      `  coalesce((select max(id) from ${target}), 1),\n` +
      `  (select max(id) from ${target}) is not null);`
    )
  }
  if (invoiceMax > 0) {
    seq.push(`-- nomor nota berikutnya tidak boleh bertabrakan dengan nota lama (unik)\n` +
      `select setval('public.invoice_seq',\n` +
      `  greatest(${invoiceMax}, (select last_value from public.invoice_seq)),\n` +
      `  true);`)
  }

  const empty = stats.filter((s) => s.rows === 0).map((s) => s.table)
  const lines = [
    '-- =====================================================================',
    '-- PEMULIHAN DATA POS (restore) — dibuat otomatis oleh `npm run restore`',
    `-- Sumber backup : ${path.basename(dir)} (dibuat ${man.created_at})`,
    `-- Dibuat        : ${now.toISOString()}`,
    `-- Isi           : ${totalRows} baris dari ${stats.filter((s) => s.rows).length} tabel` +
      (empty.length ? ` (tabel kosong: ${empty.join(', ')})` : ''),
    '-- =====================================================================',
    '--',
    '-- CARA PAKAI',
    '--   1. Buka Supabase -> SQL Editor (role `postgres`) pada project TUJUAN.',
    '--   2. Tempel SELURUH isi berkas ini, lalu klik Run.',
    '--   3. Periksa hasil di akhir (daftar jumlah baris per tabel).',
    '--',
    '-- PENTING',
    '--   * Berkas ini memuat data pelanggan dan harga beli. JANGAN di-commit / diunggah.',
    '--   * Skrip hanya MENAMBAH baris yang belum ada (on conflict do nothing).',
    '--     Data yang sudah ada tidak diubah dan tidak ada yang dihapus.',
    '--   * Semua dijalankan dalam satu transaksi: gagal di tengah = batal seluruhnya.',
    '--   * Akun login (auth.users) TIDAK ikut dipulihkan' + (accounts ? ` — ${accounts} akun tercatat di auth_users.jsonl.gz (tanpa kata sandi).` : '.') ,
    '--     Karena itu restore ditujukan untuk project yang akunnya masih ada (mis. data terhapus).',
    '--     Bila project benar-benar baru: buat akun login lebih dulu, atau pakai pg_dump / backup harian Supabase Pro.',
    '--   * Jalankan skrip ini pada skema versi terbaru (semua migrasi sudah dijalankan).',
    '--     Baris dipulihkan mengikuti kolom saat backup dibuat; kolom baru yang wajib diisi',
    '--     dan tidak ada di backup dapat membuat insert gagal (transaksi dibatalkan, data aman).',
    '--',
    'begin;',
    '',
    "do $$ begin",
    "  if to_regclass('auth.users') is null then",
    "    raise exception 'Skema auth tidak ditemukan — pastikan dijalankan di project Supabase yang benar';",
    '  end if;',
    '  if (select count(*) from auth.users) = 0 then',
    "    raise exception 'Project ini belum punya akun login. Buat akun dulu di Authentication → Users, lalu ulangi restore.';",
    '  end if;',
    'end $$;',
    '',
    '-- trigger produk dimatikan agar updated_by/updated_at dan riwayat harga tidak berubah saat restore',
    'alter table public.products disable trigger user;',
    '',
    ...head,
    '',
    'alter table public.products enable trigger user;',
    '',
    ...(seq.length ? ['-- majukan penghitung nomor supaya tidak bertabrakan dengan data lama', ...seq, ''] : []),
    'commit;',
    '',
    '-- Setelah selesai: jalankan `select count(*)` pada tabel penting (products, sales, sale_items, stock)',
    '-- lalu bandingkan dengan angka di manifest.json backup.',
    '',
  ]

  return {
    sql: lines.filter((l) => l !== undefined).join('\n'),
    stats,
    totalRows,
    accounts,
  }
}

/** Cari folder backup terbaru di sebuah folder induk. */
export function latestBackupDir(outDir) {
  if (!fs.existsSync(outDir)) return null
  const dirs = fs.readdirSync(outDir).filter((d) => DIR_RE.test(d) && fs.existsSync(path.join(outDir, d, 'manifest.json'))).sort()
  return dirs.length ? path.join(outDir, dirs[dirs.length - 1]) : null
}
