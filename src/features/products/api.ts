import { supabase } from '../../lib/supabase'
import { cleanSearch } from '../../shared/search'
import type { ProductRowIn } from './csv'

export type Attr = { k: string; v: unknown }
export type ProductRow = {
  id: string; code: string; name: string; price: number
  author: string | null; is_active: boolean; attributes: Attr[]
}
export type StatusFilter = 'active' | 'inactive' | 'all'
export const PAGE_SIZE = 50

export async function listProducts(q: string, status: StatusFilter, page: number) {
  const s = cleanSearch(q)
  let query = supabase.from('products')
    .select('id,code,name,price,author,is_active,attributes')
    .order('code')
    .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE) // PAGE_SIZE+1 baris: kelebihan satu = ada halaman berikut
  if (status !== 'all') query = query.eq('is_active', status === 'active')
  if (s) query = query.or(`code.ilike.%${s}%,name.ilike.%${s}%,author.ilike.%${s}%`)
  const { data, error } = await query
  if (error) throw new Error('Gagal memuat produk')
  const all = (data ?? []) as ProductRow[]
  return { rows: all.slice(0, PAGE_SIZE), hasNext: all.length > PAGE_SIZE }
}

export type ProductInput = { id?: string; code: string; name: string; price: number; author: string; is_active: boolean }

export async function saveProduct(p: ProductInput): Promise<void> {
  const base = { name: p.name.trim(), price: p.price, author: p.author.trim() || null, is_active: p.is_active }
  if (p.id) {
    const { data, error } = await supabase.from('products').update(base).eq('id', p.id).select('id')
    if (error) throw new Error(mapError(error.code))
    if (!data?.length) throw new Error('Anda tidak punya izin mengubah produk ini.')
  } else {
    const { error } = await supabase.from('products').insert({ ...base, code: p.code.trim() })
    if (error) throw new Error(mapError(error.code))
  }
}

function mapError(code?: string) {
  if (code === '23505') return 'Kode produk sudah dipakai.'
  if (code === '23514') return 'Produk aktif harus berharga lebih dari 0.'
  if (code === '42501') return 'Anda tidak punya izin untuk tindakan ini.'
  return 'Gagal menyimpan. Coba lagi.'
}

export type ProductImportResult = { inserted: number; updated: number; skipped: number; invalid: number; invalid_sample: string[] }

/**
 * Jumlah baris per kiriman. Satu file bisa berisi puluhan ribu baris; mengirim semuanya dalam
 * satu permintaan membuat server kehabisan waktu (statement timeout) dan seluruh impor gagal.
 * Dikirim bertahap: setiap tahap kecil dan cepat, hasilnya dijumlahkan.
 */
export const IMPORT_CHUNK = 500

function importError(err: { message?: string }, inserted: number, updated: number): Error {
  const m = (err.message ?? '').trim()
  const saved = inserted + updated
  if (/forbidden/i.test(m)) return new Error('Anda tidak punya izin mengimpor produk.')
  if (/could not find the function|does not exist|schema cache/i.test(m))
    return new Error('Fungsi impor belum ada di database. Jalankan migrasi 023 dan 035 di Supabase (SQL Editor), lalu coba lagi.')
  if (/timeout|canceling statement/i.test(m))
    return new Error(`Server kehabisan waktu saat mengimpor (${saved} baris sudah tersimpan). Jalankan migrasi 035 di Supabase agar impor cepat, lalu ulangi — baris yang sudah masuk tidak akan ganda.`)
  return new Error(`Gagal mengimpor produk${m ? `: ${m}` : '.'}`)
}

/**
 * Impor CSV produk (lewat RPC), dikirim per 500 baris.
 * Overwrite = perbarui kolom yang ada di file untuk kode yang sudah terdaftar.
 * `onProgress` dipanggil setelah tiap tahap selesai (dipakai untuk menampilkan kemajuan).
 */
export async function importProducts(
  rows: ProductRowIn[], overwrite: boolean, onProgress?: (done: number, total: number) => void,
): Promise<ProductImportResult> {
  const total = rows.length
  const sum: ProductImportResult = { inserted: 0, updated: 0, skipped: 0, invalid: 0, invalid_sample: [] }
  for (let i = 0; i < total; i += IMPORT_CHUNK) {
    const { data, error } = await supabase.rpc('import_products', { p_rows: rows.slice(i, i + IMPORT_CHUNK), p_overwrite: overwrite })
    if (error) throw importError(error, sum.inserted, sum.updated)
    if (!data) throw new Error('Server tidak mengembalikan hasil impor. Coba lagi; baris yang sudah masuk tidak akan ganda.')
    const r = data as ProductImportResult
    sum.inserted += r.inserted ?? 0
    sum.updated += r.updated ?? 0
    sum.skipped += r.skipped ?? 0
    sum.invalid += r.invalid ?? 0
    if (r.invalid_sample?.length) sum.invalid_sample = [...sum.invalid_sample, ...r.invalid_sample].slice(0, 10)
    onProgress?.(Math.min(i + IMPORT_CHUNK, total), total)
  }
  return sum
}

/** Harga beli: RLS hanya mengizinkan role dengan hak cost_prices; selain itu hasilnya kosong. */
export async function getProductCosts(productId: string): Promise<Attr[]> {
  const { data, error } = await supabase.from('product_costs').select('attributes').eq('product_id', productId).maybeSingle()
  if (error) return []
  return ((data?.attributes ?? []) as Attr[])
}
