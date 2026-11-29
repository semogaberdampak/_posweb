import { supabase } from '../../lib/supabase'

export type BranchRow = {
  id: string
  code: string
  name: string
  short_name: string | null
  is_pusat: boolean
  is_active: boolean
  staff: number
  stock_qty: number
}

export type BranchDraft = {
  id: string | null
  code: string
  name: string
  short_name: string
  is_pusat: boolean
  is_active: boolean
}

const msg = (m: string) => {
  if (m === 'forbidden') return 'Anda tidak punya izin untuk mengubah cabang.'
  if (/duplicate key|branches_code_key/i.test(m)) return 'Kode cabang itu sudah dipakai cabang lain.'
  return m || 'Gagal menyimpan cabang.'
}

export async function listBranchesAdmin(): Promise<BranchRow[]> {
  const { data, error } = await supabase.rpc('branch_list', { p_include_inactive: true })
  if (error) throw new Error('Gagal memuat daftar cabang.')
  return (data ?? []) as BranchRow[]
}

export async function saveBranch(d: BranchDraft): Promise<string> {
  const { data, error } = await supabase.rpc('branch_save', {
    p_id: d.id,
    p_code: d.code,
    p_name: d.name,
    p_short_name: d.short_name || null,
    p_is_pusat: d.is_pusat,
    p_is_active: d.is_active,
  })
  if (error) throw new Error(msg(error.message))
  return data as string
}
