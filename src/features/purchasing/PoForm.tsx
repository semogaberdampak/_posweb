import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { Modal } from '../../shared/Modal'
import { todayWib } from '../../shared/period'
import { useDebounced } from '../../shared/hooks'
import { useAuth } from '../auth/AuthProvider'
import { listBranches } from '../users/api'
import { rupiah } from '../../shared/format'
import { savePo, searchPoProducts, type PoDetail } from './api'

type Line = { product_id: string; code: string; name: string; qty: string; cost: string }

export function PoForm({ po, onClose, onSaved }: { po: PoDetail | null; onClose: () => void; onSaved: () => void }) {
  const { allBranches, activeBranchId, profile } = useAuth()
  const { data: branches = [] } = useQuery({ queryKey: ['branches'], queryFn: listBranches, enabled: allBranches })
  const [branch, setBranch] = useState(po?.branch_id ?? activeBranchId ?? profile?.branch_id ?? '')
  const [supplier, setSupplier] = useState(po?.supplier ?? '')
  const [date, setDate] = useState(po?.order_date ?? todayWib())
  const [note, setNote] = useState(po?.note ?? '')
  const [lines, setLines] = useState<Line[]>((po?.items ?? []).map((i) => ({
    product_id: i.product_id, code: i.code, name: i.name, qty: String(i.qty), cost: i.cost === null ? '' : String(i.cost),
  })))
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 250)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const { data: results = [] } = useQuery({
    queryKey: ['po-products', dq],
    queryFn: () => searchPoProducts(dq),
    enabled: dq.trim().length >= 2,
  })

  function add(p: { id: string; code: string; name: string }) {
    if (lines.some((l) => l.product_id === p.id)) { setQ(''); return }
    setLines([...lines, { product_id: p.id, code: p.code, name: p.name, qty: '1', cost: '' }])
    setQ('')
  }
  const setLine = (i: number, patch: Partial<Line>) => setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr('')
    if (!branch) return setErr('Pilih cabang tujuan.')
    if (lines.length === 0) return setErr('Tambahkan minimal satu barang.')
    if (lines.some((l) => !/^\d+$/.test(l.qty) || Number(l.qty) < 1)) return setErr('Jumlah barang harus angka 1 atau lebih.')
    setBusy(true)
    try {
      await savePo({
        id: po?.id ?? null, branch_id: branch, supplier, order_date: date, note,
        items: lines.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), cost: l.cost })),
      })
      onSaved(); onClose()
    } catch (x) { setErr(x instanceof Error ? x.message : 'Gagal menyimpan PO.') }
    finally { setBusy(false) }
  }

  return (
    <Modal title={po ? `Ubah ${po.po_no}` : 'Buat purchase order'} onClose={onClose} wide>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="mb-1 block text-text-muted">Cabang tujuan (stok masuk ke sini)</span>
            {allBranches ? (
              <select className="input" value={branch} onChange={(e) => setBranch(e.target.value)} required>
                <option value="">— pilih cabang —</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            ) : <input className="input" value={profile?.branch_name ?? ''} disabled />}
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-text-muted">Tanggal pesanan</span>
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-text-muted">Supplier (nama bebas)</span>
            <input className="input" value={supplier} maxLength={120} onChange={(e) => setSupplier(e.target.value)}
              placeholder="mis. Penerbit Kanisius" />
            <span className="mt-1 block text-xs text-text-muted">Daftar supplier menyusul; sementara cukup ketik nama.</span>
          </label>
        </div>

        <div className="rounded-2xl border border-border-muted p-3">
          <div className="mb-2 text-sm font-medium">Barang yang dipesan</div>
          <div className="relative">
            <input className="input" placeholder="Cari kode / nama barang, lalu klik hasilnya" value={q} onChange={(e) => setQ(e.target.value)} />
            {dq.trim().length >= 2 && (
              <div className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-xl border border-border-muted bg-bg-light shadow-lg">
                {results.map((p) => (
                  <button type="button" key={p.id} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-highlight/25"
                    onClick={() => add(p)}>
                    <span><span className="font-mono">{p.code}</span> · {p.name}</span>
                    <span className="text-text-muted">{rupiah(p.price)}</span>
                  </button>
                ))}
                {results.length === 0 && <p className="px-3 py-2 text-sm text-text-muted">Tidak ada barang yang cocok.</p>}
              </div>
            )}
          </div>

          <div className="mt-3 overflow-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg-dark text-left text-text-muted">
                <tr><th className="p-2 font-medium">Kode</th><th className="p-2 font-medium">Nama</th>
                  <th className="p-2 font-medium">Jumlah</th><th className="p-2 font-medium">Harga pesanan (opsional)</th><th /></tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.product_id} className="border-t border-border-muted">
                    <td className="p-2 font-mono">{l.code}</td>
                    <td className="p-2">{l.name}</td>
                    <td className="p-2"><input className="input !w-20 !py-1" inputMode="numeric" value={l.qty}
                      onChange={(e) => setLine(i, { qty: e.target.value.replace(/[^\d]/g, '') })} /></td>
                    <td className="p-2"><input className="input !w-32 !py-1" inputMode="numeric" value={l.cost}
                      placeholder="opsional" onChange={(e) => setLine(i, { cost: e.target.value.replace(/[^\d]/g, '') })} /></td>
                    <td className="p-2 text-right">
                      <button type="button" className="rounded-lg p-1.5 text-danger hover:bg-danger/10"
                        onClick={() => setLines(lines.filter((_, n) => n !== i))} aria-label={`Hapus ${l.name}`}><Trash2 className="h-4 w-4" /></button>
                    </td>
                  </tr>
                ))}
                {lines.length === 0 && <tr><td colSpan={5} className="py-4 text-center text-text-muted">Belum ada barang. Cari di atas.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="mt-2 flex items-center gap-1 text-xs text-text-muted"><Plus className="h-3 w-3" />Harga pesanan hanya catatan; harga beli produk TIDAK diubah oleh PO.</p>
        </div>

        <label className="block text-sm">
          <span className="mb-1 block text-text-muted">Catatan (boleh kosong)</span>
          <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>

        {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Batal</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan PO (draft)'}</button>
        </div>
      </form>
    </Modal>
  )
}
