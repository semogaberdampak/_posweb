import { supabase } from '../../lib/supabase'

export type AuditRow = {
  id: number
  created_at: string
  actor_id: string | null
  actor_name: string | null
  action: string
  entity: string | null
  entity_id: string | null
  detail: unknown
}
export type AuditFilters = { from: string; to: string; action: string; actor: string; entity: string }
export type AuditResult = {
  rows: AuditRow[]
  total: number
  from: string
  to: string
  actions: string[]
}

/** Tanggal hari ini menurut WIB (bukan zona waktu komputer). */
export function wibToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
}

export async function listAudit(f: AuditFilters, limit = 200, offset = 0): Promise<AuditResult> {
  const { data, error } = await supabase.rpc('audit_list', {
    p_from: f.from || null,
    p_to: f.to || null,
    p_action: f.action || null,
    p_actor: f.actor.trim() || null,
    p_entity: f.entity.trim() || null,
    p_limit: limit,
    p_offset: offset,
  })
  if (error) throw new Error(error.message || 'Gagal memuat riwayat aktivitas.')
  return data as AuditResult
}
