import { supabase } from '../../lib/supabase'
import { cleanSearch } from '../../shared/search'

export type PoStatus = 'draft' | 'received' | 'cancelled'
export type PoRow = {
  id: string; po_no: string; order_date: string
  branch_id: string; branch_name: string
  supplier: string | null; note: string | null; status: PoStatus
  item_count: number; total_qty: number; total_cost: number
  created_at: string; received_at: string | null
  created_by_name: string; received_by_name: string
}
export type PoItem = { product_id: string; code: string; name: string; qty: number; cost: number | null }
export type PoDetail = {
  id: string; po_no: string; branch_id: string; branch_name: string
  supplier: string | null; order_date: string; note: string | null
  status: PoStatus; created_at: string; received_at: string | null
  items: PoItem[]
}
export type PoDraft = {
  id: string | null; branch_id: string; supplier: string; order_date: string; note: string
  items: { product_id: string; qty: number; cost: string }[]
}
export type PoProduct = { id: string; code: string; name: string; price: number }

const msg = (m: string) => {
  if (m === 'forbidden') return 'Anda tidak punya izin untuk tindakan ini.'
  return m || 'Gagal memproses purchase order.'
}

export async function listPos(status: string): Promise<PoRow[]> {
  const { data, error } = await supabase.rpc('po_list', { p_status: status || null, p_limit: 200 })
  if (error) throw new Error(msg(error.message))
  return (data ?? []) as PoRow[]
}
export async function getPo(id: string): Promise<PoDetail> {
  const { data, error } = await supabase.rpc('po_get', { p_id: id })
  if (error) throw new Error(msg(error.message))
  return data as PoDetail
}
export async function savePo(d: PoDraft): Promise<string> {
  const items = d.items.map((i) => ({
    product_id: i.product_id,
    qty: Number(i.qty),
    cost: i.cost.trim() === '' ? null : Number(i.cost.replace(/\./g, '').replace(',', '.')),
  }))
  const { data, error } = await supabase.rpc('po_save', {
    p_id: d.id,
    p_branch: d.branch_id,
    p_supplier: d.supplier.trim() || null,
    p_order_date: d.order_date || null,
    p_note: d.note.trim() || null,
    p_items: items,
  })
  if (error) throw new Error(msg(error.message))
  return data as string
}
export async function receivePo(id: string): Promise<PoDetail> {
  const { data, error } = await supabase.rpc('po_receive', { p_id: id })
  if (error) throw new Error(msg(error.message))
  return data as PoDetail
}
export async function cancelPo(id: string): Promise<void> {
  const { error } = await supabase.rpc('po_cancel', { p_id: id })
  if (error) throw new Error(msg(error.message))
}

/** Cari barang aktif untuk ditambahkan ke PO (kode/nama, maks. 10). */
export async function searchPoProducts(q: string): Promise<PoProduct[]> {
  const s = cleanSearch(q)
  if (!s) return []
  const { data, error } = await supabase.from('products')
    .select('id,code,name,price').eq('is_active', true)
    .or(`code.ilike.%${s}%,name.ilike.%${s}%`)
    .order('code').limit(10)
  if (error) throw new Error('Gagal mencari barang.')
  return (data ?? []) as PoProduct[]
}
