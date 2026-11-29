import { useState } from 'react'
import { Modal } from '../../shared/Modal'
import { saveBranch, type BranchDraft, type BranchRow } from './api'

export function BranchForm({ branch, onClose, onSaved }: { branch: BranchRow | null; onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState(branch?.code ?? '')
  const [name, setName] = useState(branch?.name ?? '')
  const [shortName, setShortName] = useState(branch?.short_name ?? '')
  const [pusat, setPusat] = useState(branch?.is_pusat ?? false)
  const [active, setActive] = useState(branch?.is_active ?? true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setErr('')
    const draft: BranchDraft = {
      id: branch?.id ?? null,
      code: code.trim().toUpperCase(),
      name: name.trim(),
      short_name: shortName.trim(),
      is_pusat: pusat,
      is_active: active,
    }
    try { await saveBranch(draft); onSaved(); onClose() }
    catch (x) { setErr(x instanceof Error ? x.message : 'Gagal menyimpan cabang.') }
    finally { setBusy(false) }
  }

  return (
    <Modal title={branch ? `Ubah cabang ${branch.name}` : 'Tambah cabang'} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => void submit(e)}>
        <label className="block text-sm">
          <span className="mb-1 block text-text-muted">Kode cabang</span>
          <input className="input font-mono uppercase" value={code} maxLength={30} required autoFocus
            onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="mis. KRANGGAN" />
          <span className="mt-1 block text-xs text-text-muted">2-30 huruf/angka, tanpa spasi. Kode dipakai skrip impor stok.</span>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-text-muted">Nama cabang</span>
          <input className="input" value={name} maxLength={80} required
            onChange={(e) => setName(e.target.value)} placeholder="mis. Takom Kranggan" />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-text-muted">Singkatan (opsional)</span>
          <input className="input" value={shortName} maxLength={12}
            onChange={(e) => setShortName(e.target.value)} placeholder="mis. Kranggan" />
          <span className="mt-1 block text-xs text-text-muted">Dipakai chip stok di kasir; maksimal 12 huruf. Kosong = memakai nama lengkap.</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={pusat} onChange={(e) => setPusat(e.target.checked)} />
          <span>Cabang pusat (hanya boleh satu; pusat harus aktif)</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span>Aktif (muncul di pemilih cabang & kasir). Cabang yang masih berstok tidak bisa dinonaktifkan.</span>
        </label>
        {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Batal</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
        </div>
      </form>
    </Modal>
  )
}
