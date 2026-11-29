// Menyusun berkas SQL pemulihan (restore) dari folder backup.
//   npm run restore                              -> pakai backup terbaru di folder backups/
//   npm run restore -- backups/pos-20261107-220000
//   npm run restore -- backups/pos-... --out=E:\restore.sql
// Hasilnya BUKAN dijalankan otomatis: tempel isi berkasnya di Supabase -> SQL Editor (role postgres).
// Tidak butuh koneksi/kunci: bekerja dari berkas backup di komputer ini.
import fs from 'node:fs'
import path from 'node:path'
import { buildRestoreSql, latestBackupDir } from './lib/restore-core.mjs'
import { stamp } from './lib/backup-core.mjs'

const args = process.argv.slice(2)
const opt = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d
const flag = (k) => args.includes(`--${k}`)
const dirArg = args.find((a) => !a.startsWith('--'))
const source = dirArg ? path.resolve(dirArg) : latestBackupDir(opt('out', 'backups'))
if (!source) {
  console.error('Tidak ada folder backup. Jalankan `npm run backup` dulu, atau sebutkan foldernya:')
  console.error('  npm run restore -- backups/pos-20261107-220000')
  process.exit(1)
}
if (!fs.existsSync(path.join(source, 'manifest.json'))) {
  console.error(`Bukan folder backup (manifest.json tidak ada): ${source}`)
  process.exit(1)
}

const out = path.resolve(opt('file', `restore-${stamp(new Date())}.sql`))
if (fs.existsSync(out) && !flag('force')) {
  console.error(`Berkas sudah ada: ${out}\nPakai --force untuk menimpa, atau --file=nama-lain.sql`)
  process.exit(1)
}

console.log(`Membaca backup: ${source}`)
let r
try {
  r = await buildRestoreSql({ dir: source, batchSize: Number(opt('batch', '500')) })
} catch (e) {
  console.error('\nGAGAL menyusun restore: ' + (e instanceof Error ? e.message : e))
  process.exit(1)
}

fs.writeFileSync(out, r.sql, 'utf8')
const perTable = r.stats.filter((s) => s.rows > 0).map((s) => `${s.table} (${s.rows})`).join(', ')
console.log(`\nSQL pemulihan ditulis: ${out}`)
console.log(`  ${r.totalRows} baris dari ${r.stats.filter((s) => s.rows > 0).length} tabel: ${perTable}`)
if (r.accounts) console.log(`  ${r.accounts} akun login TIDAK dipulihkan (hanya tercatat di auth_users.jsonl.gz tanpa kata sandi).`)
console.log('\nLangkah selanjutnya:')
console.log('  1. Buka Supabase -> SQL Editor (role postgres) pada project tujuan.')
console.log('  2. Buka berkas SQL di atas, salin SELURUH isinya, tempel di SQL Editor, klik Run.')
console.log('  3. Bandingkan jumlah baris di akhir dengan manifest.json backup.')
console.log('\nBerkas ini memuat data pelanggan & harga beli — jangan dibagikan atau di-commit.')
