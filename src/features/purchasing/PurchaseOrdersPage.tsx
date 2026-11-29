import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { rupiah } from '../../shared/format'
import { fmtDate } from '../../shared/period'
import { cancelPo, getPo, listPos, receivePo, type PoDetail, type PoRow } from './api'
import { PoForm } from './PoForm'
import { PoDetailModal } from './PoDetailModal'

const STATUS: Record<string, string> = { draft: 'Draft', received: 'Diterima', cancelled: 'Dibatalkan' }
const badge = (s: string) => s === 'received' ? 'bg-success/20 text-success' : s === 'cancelled' ? 'bg-warning/20 text-warning' : 'bg-primary/20 text-primary'

export default function PurchaseOrdersPage() {
  const { can, allBranches } = useAuth()
  const qc = useQueryClient()
  const [status, setStatus] = useState('')
  const [form, setForm] = useState<{ po: PoDetail | null } | null>(null)
  const [editing, setEditing] = useState<string | null>(null) // PO draft yang dibuka untuk diubah
  const [detail, setDetail] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const { data: rows = [], isFetching, isError } = useQuery({
    queryKey: ['purchase-orders', status],
    queryFn: () => listPos(status),
  })
  const refresh = () => void qc.invalidateQueries({ queryKey: ['purchase-orders'] })

  const receive = useMutation({
    mutationFn: (id: string) => receivePo(id),
    onSuccess: (po) => { setErr(''); setMsg(`${po.po_no} diterima: stok ${po.branch_name} sudah bertambah.`); refresh() },
    onError: (e) => { setMsg(''); setErr(e instanceof Error ? e.message : 'Gagal menerima PO.') },
  })
  const cancel = useMutation({
    mutationFn: (id: string) => cancelPo(id),
    onSuccess: () => { setErr(''); setMsg('PO dibatalkan.'); refresh() },
    onError: (e) => { setMsg(''); setErr(e instanceof Error ? e.message : 'Gagal membatalkan PO.') },
  })

  async function openEdit(id: string) {
    try { setMsg(''); setErr(''); setEditing(id); setForm({ po: await qc.fetchQuery({ queryKey: ['po-detail', id], queryFn: () => getPo(id) }) }) }
    catch (e) { setEditing(null); setErr(e instanceof Error ? e.message : 'Gagal membuka PO.') }
  }

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-2 text-xl font-semibold">Purchase Order</h1>
        <select aria-label="Status PO" className="input !w-auto !py-1" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Semua status</option>
          <option value="draft">Draft (belum diterima)</option>
          <option value="received">Diterima</option>
          <option value="cancelled">Dibatalkan</option>
        </select>
        <button className="btn-ghost flex items-center gap-1" onClick={() => void refresh()} disabled={isFetching}>
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Muat ulang
        </button>
        {can('purchasing', 'c') && (
          <button className="btn-primary ml-auto flex items-center gap-1" onClick={() => setForm({ po: null })}>
            <Plus className="h-4 w-4" />Buat PO
          </button>
        )}
      </div>

      {msg && <p role="status" className="rounded-2xl bg-success/15 px-4 py-2 text-sm text-success">{msg}</p>}
      {(err || isError) && <p role="alert" className="rounded-2xl bg-danger/20 px-4 py-2 text-sm text-danger">{err || 'Gagal memuat purchase order.'}</p>}

      <div className="min-h-0 flex-1 overflow-auto rounded-2xl border border-border-muted bg-bg-light">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-bg-dark text-left text-text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Nomor PO</th>
              <th className="px-3 py-2 font-medium">Tanggal</th>
              {allBranches && <th className="px-3 py-2 font-medium">Cabang tujuan</th>}
              <th className="px-3 py-2 font-medium">Supplier</th>
              <th className="px-3 py-2 text-right font-medium">Barang</th>
              <th className="px-3 py-2 text-right font-medium">Nilai pesanan</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Tindakan</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r: PoRow) => (
              <tr key={r.id} className="border-t border-border-muted hover:bg-highlight/25">
                <td className="whitespace-nowrap px-3 py-2 font-mono">{r.po_no}</td>
                <td className="whitespace-nowrap px-3 py-2">{fmtDate(r.order_date)}</td>
                {allBranches && <td className="px-3 py-2">{r.branch_name}</td>}
                <td className="px-3 py-2">{r.supplier || '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{r.item_count} · {r.total_qty.toLocaleString('id-ID')} pcs</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{rupiah(r.total_cost)}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs ${badge(r.status)}`}>{STATUS[r.status] ?? r.status}</span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button className="btn-ghost !px-3 !py-1" onClick={() => setDetail(r.id)}>Lihat</button>
                  {r.status === 'draft' && can('purchasing', 'u') && (
                    <>
                      <button className="btn-ghost !px-3 !py-1" disabled={!!editing || receive.isPending} onClick={() => void openEdit(r.id)}>Ubah</button>
                      <button className="btn-primary !px-3 !py-1" disabled={receive.isPending}
                        onClick={() => {
                          if (!window.confirm(`Terima ${r.po_no}? Stok ${r.branch_name} akan bertambah ${r.total_qty} pcs dan PO tidak bisa diubah lagi.`)) return
                          receive.mutate(r.id)
                        }}>Terima</button>
                      <button className="btn-ghost !px-3 !py-1 text-danger" disabled={cancel.isPending}
                        onClick={() => { if (window.confirm(`Batalkan ${r.po_no}? PO batal tidak menambah stok.`)) cancel.mutate(r.id) }}>Batalkan</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={allBranches ? 8 : 7} className="px-4 py-6 text-center text-text-muted">
                {isFetching ? 'Memuat…' : status ? 'Tidak ada PO dengan status ini.' : 'Belum ada purchase order. Klik “Buat PO” untuk memesan barang.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-text-muted">
        PO tidak mengubah harga beli produk. Saat “Terima” ditekan, stok cabang tujuan bertambah dan tercatat
        di riwayat stok + audit. PO yang sudah diterima/dibatalkan tidak bisa diubah.
      </p>

      {detail && <PoDetailModal id={detail} onClose={() => setDetail(null)} />}
      {form && (
        <PoForm po={form.po} onClose={() => { setForm(null); setEditing(null) }}
          onSaved={() => { refresh(); setMsg(form.po ? 'PO diperbarui.' : 'PO dibuat sebagai draft. Terima PO bila barang sudah datang.') }} />
      )}
    </div>
  )
}
