import { useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Modal } from '../../shared/Modal'
import { rupiah } from '../../shared/format'
import { fetchArchivedSales, previewPurge, purgeSales, restoreSale, PAGE_SIZE } from './api'
import { fmtTime } from './SaleDetailModal'

const METHOD: Record<string, string> = { cash: 'Tunai', qris: 'QRIS', debit: 'Debit', credit_card: 'Kartu Kredit' }
type Branch = { id: string; name: string }

/** Daftar transaksi yang sudah diarsipkan + tombol pulihkan (hak sales_delete.r / .u). */
export function ArchivedSalesModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const { data, isLoading, error } = useQuery({
    queryKey: ['sale-archive', q, page],
    queryFn: () => fetchArchivedSales(page, q),
    placeholderData: keepPreviousData,
  })
  const pages = Math.max(1, Math.ceil((data?.total_rows ?? 0) / PAGE_SIZE))

  async function doRestore(id: string) {
    setBusyId(id); setErr('')
    try {
      await restoreSale(id)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['sale-archive'] }), qc.invalidateQueries({ queryKey: ['sales-recap'] }),
        qc.invalidateQueries({ queryKey: ['sales-by-cashier'] }), qc.invalidateQueries({ queryKey: ['stock-branches'] }),
      ])
    } catch (e) { setErr(e instanceof Error ? e.message : 'Gagal memulihkan.') } finally { setBusyId(null) }
  }

  return (
    <Modal title="Data transaksi dihapus (arsip)" onClose={onClose} wide>
      <p className="mb-3 text-sm text-text-muted">
        Transaksi di sini sudah tidak masuk laporan. Selama belum dihapus permanen, bisa dipulihkan (stok dikurangi lagi seperti semula).
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Cari nomor nota" value={search}
          onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { setPage(1); setQ(search) } }} />
        <button className="btn-ghost" onClick={() => { setPage(1); setQ(search) }}>Cari</button>
        {q && <button className="btn-ghost" onClick={() => { setSearch(''); setQ(''); setPage(1) }}>Bersihkan</button>}
      </div>
      {err && <p role="alert" className="mb-2 text-sm text-danger">{err}</p>}
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error instanceof Error ? error.message : 'Gagal memuat arsip.'}</p>}

      <div className="overflow-auto rounded-2xl border border-border-muted">
        <table className="w-full text-sm">
          <thead className="bg-bg-dark text-left text-text-muted">
            <tr>
              <th className="p-2 font-medium">No. nota</th><th className="p-2 font-medium">Waktu transaksi</th>
              <th className="p-2 font-medium">Dihapus</th><th className="p-2 font-medium">Cabang</th>
              <th className="p-2 text-right font-medium">Total</th><th className="p-2 font-medium">Alasan</th>
              <th className="p-2 font-medium">Oleh</th><th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((a) => (
              <tr key={a.id} className="border-t border-border-muted">
                <td className="p-2 font-medium">{a.invoice_no}</td>
                <td className="p-2">{fmtTime(a.sale_created_at)}</td>
                <td className="p-2">{fmtTime(a.archived_at)}</td>
                <td className="p-2">{a.branch_name}</td>
                <td className="p-2 text-right">{rupiah(a.total)}<div className="text-xs text-text-muted">{METHOD[a.payment_method] ?? a.payment_method} · {a.items_count} barang</div></td>
                <td className="p-2">{a.reason}</td>
                <td className="p-2">{a.archived_by_name}</td>
                <td className="p-2 text-right"><button className="btn-ghost" disabled={busyId === a.id} onClick={() => doRestore(a.id)}>{busyId === a.id ? 'Memulihkan…' : 'Pulihkan'}</button></td>
              </tr>
            ))}
            {isLoading && <tr><td colSpan={8} className="p-8 text-center text-text-muted">Memuat…</td></tr>}
            {data && data.rows.length === 0 && <tr><td colSpan={8} className="p-8 text-center text-text-muted">Belum ada transaksi yang diarsipkan.</td></tr>}
          </tbody>
        </table>
      </div>

      {data && data.total_rows > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm">
          <span className="text-text-muted">{data.total_rows.toLocaleString('id-ID')} transaksi di arsip</span>
          <div className="flex items-center gap-2">
            <button className="btn-ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹ Sebelumnya</button>
            <span>Halaman <b>{page}</b> dari <b>{pages}</b></span>
            <button className="btn-ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Berikutnya ›</button>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Bersihkan data uji pada satu rentang tanggal (hak sales_delete.d). */
export function PurgeSalesModal({ branches, allBranches, defaultBranch, defaultFrom, defaultTo, onClose }: {
  branches: Branch[]; allBranches: boolean; defaultBranch: string; defaultFrom: string; defaultTo: string; onClose: () => void
}) {
  const qc = useQueryClient()
  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(defaultTo)
  const [branch, setBranch] = useState(defaultBranch)
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewPurge>> | null>(null)
  const [reason, setReason] = useState('')
  const [keep, setKeep] = useState(true)
  const [confirm, setConfirm] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const branchArg = allBranches && branch !== 'all' ? branch : null

  async function doPreview() {
    setErr(''); setPreview(null); setDone('')
    if (!from || !to) return setErr('Isi tanggal Dari dan Sampai.')
    if (from > to) return setErr('Tanggal Dari tidak boleh setelah Sampai.')
    setBusy(true)
    try { setPreview(await previewPurge(from, to, branchArg)) }
    catch (e) { setErr(e instanceof Error ? e.message : 'Gagal menghitung.') } finally { setBusy(false) }
  }

  async function doPurge() {
    if (!preview) return setErr('Tekan “Hitung dulu” agar Bapak/Ibu melihat jumlahnya.')
    if (!reason.trim()) return setErr('Alasan wajib diisi (mis. “data uji sebelum go-live”).')
    if (!keep && confirm.trim().toUpperCase() !== 'HAPUS') return setErr('Ketik HAPUS (huruf besar) untuk melanjutkan hapus permanen.')
    setBusy(true); setErr('')
    try {
      const r = await purgeSales(from, to, branchArg, reason, keep)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['sales-recap'] }), qc.invalidateQueries({ queryKey: ['sales-by-cashier'] }),
        qc.invalidateQueries({ queryKey: ['sale-archive'] }), qc.invalidateQueries({ queryKey: ['closing-status'] }),
        qc.invalidateQueries({ queryKey: ['stock-branches'] }),
      ])
      setPreview(null)
      setDone(`${r.removed.toLocaleString('id-ID')} transaksi (${rupiah(r.total)}) ${r.archived ? 'dipindahkan ke arsip' : 'dihapus permanen'}.`)
    } catch (e) { setErr(e instanceof Error ? e.message : 'Gagal menghapus.') } finally { setBusy(false) }
  }

  return (
    <Modal title="Bersihkan data uji" onClose={onClose} wide>
      <p className="mb-3 text-sm text-text-muted">
        Menghapus transaksi pada satu rentang tanggal. Stok barang dikembalikan. Bila dipilih <b>arsip</b>, data masih bisa dipulihkan;
        <b> hapus permanen</b> tidak bisa dibatalkan. Catatan tutup kasir (snapshot) sengaja tidak ikut diubah.
      </p>
      <div className="mb-3 grid gap-3 sm:grid-cols-3">
        <label className="text-sm">Dari<input type="date" className="input mt-1" value={from} onChange={(e) => { setFrom(e.target.value); setPreview(null) }} /></label>
        <label className="text-sm">Sampai<input type="date" className="input mt-1" value={to} onChange={(e) => { setTo(e.target.value); setPreview(null) }} /></label>
        {allBranches && (
          <label className="text-sm">Cabang
            <select className="input mt-1" value={branch} onChange={(e) => { setBranch(e.target.value); setPreview(null) }}>
              <option value="all">Semua cabang</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <button className="btn-ghost" disabled={busy} onClick={doPreview}>{busy ? 'Menghitung…' : 'Hitung dulu'}</button>

      {preview && (
        <div className="mt-3 space-y-1 rounded-2xl bg-bg-dark p-4 text-sm">
          {preview.count === 0
            ? <p>Tidak ada transaksi pada rentang itu.</p>
            : <>
                <p><b>{preview.count.toLocaleString('id-ID')} transaksi</b> · total <b>{rupiah(preview.total)}</b> · void {preview.void_count}</p>
                <p className="text-text-muted">Waktu: {preview.first_at ? fmtTime(preview.first_at) : '-'} s.d. {preview.last_at ? fmtTime(preview.last_at) : '-'}</p>
                {preview.closed_days > 0 && (
                  <p className="text-warning">Perhatian: {preview.closed_days} hari pada rentang ini sudah pernah ditutup kasir. Catatan tutup kasir tetap tersimpan, jadi angkanya bisa berbeda dari transaksi yang tersisa.</p>
                )}
                {preview.count > preview.max_rows && <p className="text-danger">Terlalu banyak untuk sekali proses (maksimal {preview.max_rows}). Persempit rentang atau pilih satu cabang.</p>}
              </>}
        </div>
      )}

      <div className="mt-4 space-y-3">
        <div className="space-y-1 text-sm">
          <label className="flex items-start gap-2"><input type="radio" checked={keep} onChange={() => setKeep(true)} /><span>Arsipkan dulu — <b>bisa dipulihkan</b> dari tombol “Data dihapus”.</span></label>
          <label className="flex items-start gap-2"><input type="radio" checked={!keep} onChange={() => setKeep(false)} /><span className="text-danger">Hapus permanen — tidak bisa dibatalkan.</span></label>
        </div>
        <input className="input" placeholder="Alasan (wajib, mis. data uji sebelum go-live)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        {!keep && (
          <input className="input" placeholder="Ketik HAPUS untuk mengonfirmasi" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        )}
        {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        {done && <p role="status" className="text-sm text-success">{done}</p>}
        <div className="flex gap-2">
          <button className="btn-ghost" onClick={onClose}>Tutup</button>
          <button className={keep ? 'btn-primary' : 'btn-primary bg-danger text-on-primary'} disabled={busy || !preview || preview.count === 0}
            onClick={doPurge}>{busy ? 'Memproses…' : keep ? 'Arsipkan transaksi' : 'Hapus permanen'}</button>
        </div>
      </div>
    </Modal>
  )
}
