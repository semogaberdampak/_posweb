import { supabase } from '../../lib/supabase'
import type { Method } from '../pos/types'

export type RecapRow = {
  id: string; invoice_no: string; created_at: string; branch_name: string; cashier_name: string
  payment_method: Method; subtotal: number; discount_amount: number; total: number
  status: 'completed' | 'void'; member_label: string | null; items_count: number
}
export type Recap = {
  total_rows: number; page: number; page_size: number
  summary: { count: number; total: number; discount: number; void_count: number; void_total: number }
  by_method: Partial<Record<Method, number>>; rows: RecapRow[]
}
export type CashierRecap = {
  cashier_id: string; cashier_name: string; count: number; gross: number; discount: number
  total: number; cash_total: number; void_count: number; void_total: number
}
export type SaleDetail = {
  id: string; invoice_no: string; created_at: string; status: 'completed' | 'void'; void_reason: string | null
  branch_id: string; branch_name: string; cashier_name: string; cashier_employee_no: string | null; payment_method: Method; subtotal: number; discount_amount: number; total: number
  cash_received: number | null; change_amount: number | null; member_label: string | null
  items: { code: string; name: string; unit_price: number; qty: number; discount_pct: number; discount_amount: number; line_total: number }[]
}
export const PAGE_SIZE = 20
const msg = (m: string) => (m === 'forbidden' ? 'Anda tidak punya akses untuk ini.' : m)

/** from/to = 'YYYY-MM-DD' (WIB, inklusif; maks. 366 hari). branchId null = semua cabang yang boleh dilihat user. */
export async function fetchRecap(from: string, to: string, branchId: string | null, page: number): Promise<Recap> {
  const { data, error } = await supabase.rpc('sales_recap_range', { p_from: from, p_to: to, p_branch: branchId, p_page: page, p_page_size: PAGE_SIZE })
  if (error) throw new Error(msg(error.message))
  return data as Recap
}
/** Ringkasan per kasir pada rentang yang sama dengan rekap (server menghitung ulang dari sales). */
export async function fetchCashierRecap(from: string, to: string, branchId: string | null): Promise<CashierRecap[]> {
  const { data, error } = await supabase.rpc('sales_by_cashier', { p_from: from, p_to: to, p_branch: branchId })
  if (error) throw new Error(msg(error.message))
  return (data ?? []) as CashierRecap[]
}
export async function fetchSaleDetail(id: string): Promise<SaleDetail> {
  const { data, error } = await supabase.rpc('sale_detail', { p_sale: id })
  if (error) throw new Error(msg(error.message))
  return data as SaleDetail
}
export async function voidSale(id: string, reason: string) {
  const { error } = await supabase.rpc('void_sale', { p_sale: id, p_reason: reason.trim() })
  if (error) throw new Error(msg(error.message))
}

// ===== Hapus transaksi (arsip / hapus permanen) — fitur `sales_delete` =====
export type ArchivedSale = {
  id: string; invoice_no: string; branch_id: string; branch_name: string
  sale_created_at: string; archived_at: string; archived_by_name: string
  status: 'completed' | 'void'; total: number; payment_method: Method; reason: string; items_count: number
}
export type ArchiveList = { total_rows: number; page: number; page_size: number; rows: ArchivedSale[] }
export type PurgePreview = {
  count: number; total: number; void_count: number; closed_days: number
  first_at: string | null; last_at: string | null; max_rows: number
}

/** Arsipkan satu transaksi (stok kembali, bisa dipulihkan). */
export async function archiveSale(id: string, reason: string) {
  const { error } = await supabase.rpc('sales_archive', { p_sale: id, p_reason: reason.trim() })
  if (error) throw new Error(msg(error.message))
}
/** Hapus permanen satu transaksi (tidak bisa dipulihkan). */
export async function deleteSalePermanent(id: string, reason: string) {
  const { error } = await supabase.rpc('sales_delete_permanent', { p_sale: id, p_reason: reason.trim() })
  if (error) throw new Error(msg(error.message))
}
export async function restoreSale(archiveId: string) {
  const { error } = await supabase.rpc('sales_restore', { p_archive: archiveId })
  if (error) throw new Error(msg(error.message))
}
export async function fetchArchivedSales(page: number, search: string): Promise<ArchiveList> {
  const { data, error } = await supabase.rpc('sales_archive_list', { p_page: page, p_page_size: PAGE_SIZE, p_q: search.trim() || null })
  if (error) throw new Error(msg(error.message))
  return data as ArchiveList
}
export async function previewPurge(from: string, to: string, branchId: string | null): Promise<PurgePreview> {
  const { data, error } = await supabase.rpc('sales_purge_preview', { p_from: from, p_to: to, p_branch: branchId })
  if (error) throw new Error(msg(error.message))
  return data as PurgePreview
}
/** Bersihkan transaksi satu rentang. keepArchive = true: masih bisa dipulihkan. */
export async function purgeSales(from: string, to: string, branchId: string | null, reason: string, keepArchive: boolean) {
  const { data, error } = await supabase.rpc('sales_purge', {
    p_from: from, p_to: to, p_branch: branchId, p_reason: reason.trim(), p_keep_archive: keepArchive,
  })
  if (error) throw new Error(msg(error.message))
  return data as { removed: number; total: number; archived: boolean }
}

export type ExportSale = {
  id: string; invoice_no: string; created_at: string; branch_name: string; cashier_name: string; payment_method: Method
  subtotal: number; discount_amount: number; total: number; cash_received: number | null; change_amount: number | null
  member_label: string | null; status: 'completed' | 'void'; void_reason: string | null
}
export type ExportItem = { sale_id: string; created_at: string; invoice_no: string; code: string; name: string; unit_price: number; qty: number; discount_pct: number; discount_amount: number; line_total: number }
export type ExportData = { sales: ExportSale[]; items: ExportItem[] }

/** Seluruh transaksi + rincian barang pada rentang itu (bukan hanya satu halaman). */
export async function fetchExport(from: string, to: string, branchId: string | null): Promise<ExportData> {
  const { data, error } = await supabase.rpc('sales_export_range', { p_from: from, p_to: to, p_branch: branchId, p_limit: 20000 })
  if (error) throw new Error(msg(error.message))
  return data as ExportData
}

export type TopProduct = { product_id: string; code: string; name: string; qty: number; trx: number }
/** Produk terlaris (jumlah terjual, transaksi selesai) pada rentang tanggal WIB. branchId null = cabang milik user / semua yang boleh dilihat. */
export async function fetchTopProducts(from: string, to: string, branchId: string | null, limit = 10): Promise<TopProduct[]> {
  const { data, error } = await supabase.rpc('top_products', { p_from: from, p_to: to, p_branch: branchId, p_limit: limit })
  if (error) throw new Error(msg(error.message))
  return (data ?? []) as TopProduct[]
}
