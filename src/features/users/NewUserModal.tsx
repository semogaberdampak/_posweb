import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Modal } from '../../shared/Modal'
import { createUser, EMAIL_DOMAIN, type Branch, type Role } from './api'

export function NewUserModal({ roles, branches, onClose }: { roles: Role[]; branches: Branch[]; onClose: () => void }) {
  const qc = useQueryClient()
  const allowed = roles.filter((r) => r.name !== 'superadmin') // superadmin dibuat manual lewat SQL
  // Role lintas cabang (all_branches) bawaannya "Global" (branch_id kosong); kasir wajib pilih cabang.
  const defRole = allowed[0]
  const [f, setF] = useState({ full_name: '', username: '', password: '', role_id: defRole?.id ?? '', branch_id: defRole?.all_branches ? '' : branches[0]?.id ?? '', employee_no: '' })
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))
  const selRole = allowed.find((r) => r.id === f.role_id)
  const needsBranch = !!selRole && !selRole.all_branches
  const pickRole = (e: { target: { value: string } }) => {
    const r = allowed.find((x) => x.id === e.target.value)
    setF((x) => ({ ...x, role_id: e.target.value, branch_id: r?.all_branches ? '' : branches[0]?.id ?? '' }))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!/^[a-z0-9._-]{2,40}$/.test(f.username)) return setErr('Username 2–40 karakter: huruf kecil, angka, titik, strip, garis bawah.')
    if (f.password.length < 8) return setErr('Kata sandi minimal 8 karakter.')
    if (needsBranch && !f.branch_id) return setErr('Pilih cabang untuk role ini (hanya role lintas cabang yang boleh Global).')
    const emp = f.employee_no.trim().toUpperCase()
    if (emp && !/^[A-Z0-9._/-]{1,40}$/.test(emp)) return setErr('ID karyawan 1–40 karakter: huruf, angka, titik, strip, garis bawah, atau garis miring.')
    setBusy(true); setErr('')
    try {
      await createUser({ ...f, username: f.username.trim().toLowerCase(), branch_id: f.branch_id || null, employee_no: emp || null })
      await qc.invalidateQueries({ queryKey: ['users'] }); onClose()
    }
    catch (x) { setErr(x instanceof Error ? x.message : 'Gagal.') } finally { setBusy(false) }
  }
  return (
    <Modal title="Tambah pengguna" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <input className="input" placeholder="Nama lengkap" value={f.full_name} onChange={set('full_name')} maxLength={100} required autoFocus />
        <div className="flex items-center gap-2">
          <input className="input flex-1" placeholder="Username (mis. siti.kasir)" value={f.username} onChange={(e) => setF((x) => ({ ...x, username: e.target.value.toLowerCase() }))} required autoComplete="off" />
          <span className="shrink-0 text-sm text-text-muted">@{EMAIL_DOMAIN}</span>
        </div>
        <input className="input" type="password" placeholder="Kata sandi (min. 8 karakter)" value={f.password} onChange={set('password')} required autoComplete="new-password" />
        <label className="block text-sm">Role<select className="input mt-1" value={f.role_id} onChange={pickRole}>{allowed.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label className="block text-sm">Cabang
          <select className="input mt-1" value={f.branch_id} onChange={set('branch_id')}>
            {!needsBranch && <option value="">Global (semua cabang)</option>}
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <span className="mt-1 block text-xs text-text-muted">{needsBranch
            ? 'Kasir hanya melihat dan menjual dari cabang ini.'
            : 'Global = bisa memakai semua cabang lewat pemilih “Cabang aktif” di header.'}</span>
        </label>
        <label className="block text-sm">ID karyawan (boleh dikosongkan)
          <input className="input mt-1" placeholder="mis. 2341" value={f.employee_no} maxLength={40}
            onChange={(e) => setF((x) => ({ ...x, employee_no: e.target.value.toUpperCase() }))} />
          <span className="mt-1 block text-xs text-text-muted">Ini yang tercetak di baris Kasir pada struk. Nama kasir ikut tercetak bila dicentang di Pengaturan → tab Format Nota.</span>
        </label>
        {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        <div className="flex justify-end gap-2 pt-2"><button type="button" className="btn-ghost" onClick={onClose}>Batal</button><button className="btn-primary" disabled={busy || !f.role_id || (needsBranch && !f.branch_id)}>{busy ? 'Membuat…' : 'Buat pengguna'}</button></div>
      </form>
    </Modal>
  )
}
