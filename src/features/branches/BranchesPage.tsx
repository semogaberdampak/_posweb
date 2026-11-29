import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { listBranchesAdmin, saveBranch, type BranchRow } from './api'
import { BranchForm } from './BranchForm'
import { useAuth } from '../auth/AuthProvider'

export default function BranchesPage() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [form, setForm] = useState<{ branch: BranchRow | null } | null>(null)
  const [msg, setMsg] = useState('')

  const { data: rows = [], isFetching, isError } = useQuery({ queryKey: ['branches-admin'], queryFn: listBranchesAdmin })
  const refresh = () => void qc.invalidateQueries({ queryKey: ['branches-admin'] })

  const toggle = useMutation({
    mutationFn: (b: BranchRow) => saveBranch({
      id: b.id, code: b.code, name: b.name, short_name: b.short_name ?? '',
      is_pusat: b.is_pusat, is_active: !b.is_active,
    }),
    onSuccess: () => { setMsg(''); refresh() },
    onError: (e) => setMsg(e instanceof Error ? e.message : 'Gagal mengubah status cabang.'),
  })

  const s = q.trim().toLowerCase()
  const shown = s ? rows.filter((b) => b.code.toLowerCase().includes(s) || b.name.toLowerCase().includes(s)) : rows
  const activeCount = rows.filter((b) => b.is_active).length

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-2 text-xl font-semibold">Cabang</h1>
        <input className="input !w-64" placeholder="Cari kode / nama cabang" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="ml-auto flex items-center gap-2">
          {can('branches', 'c') && (
            <button className="btn-primary flex items-center gap-1" onClick={() => setForm({ branch: null })}>
              <Plus className="h-4 w-4" />Tambah cabang
            </button>
          )}
        </div>
      </div>

      {msg && <p role="alert" className="rounded-2xl bg-danger/20 px-4 py-2 text-sm text-danger">{msg}</p>}
      {isError && <p role="alert" className="rounded-2xl bg-danger/20 px-4 py-2 text-sm text-danger">Gagal memuat daftar cabang.</p>}

      <div className="flex flex-wrap gap-2">
        <div className="flex items-center gap-3 rounded-2xl border border-border-muted bg-bg-light px-4 py-2">
          <span className="text-xs uppercase tracking-wide text-text-muted">Jumlah cabang</span>
          <b className="text-lg">{rows.length.toLocaleString('id-ID')}</b>
        </div>
        <div className="flex items-center gap-3 rounded-2xl border border-success/30 bg-success/10 px-4 py-2">
          <span className="text-xs uppercase tracking-wide text-text-muted">Aktif</span>
          <b className="text-lg text-success">{activeCount.toLocaleString('id-ID')}</b>
        </div>
        <div className="flex items-center gap-3 rounded-2xl border border-warning/30 bg-warning/10 px-4 py-2">
          <span className="text-xs uppercase tracking-wide text-text-muted">Nonaktif</span>
          <b className="text-lg text-warning">{(rows.length - activeCount).toLocaleString('id-ID')}</b>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-2xl border border-border-muted bg-bg-light">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-bg-dark text-left text-text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Kode</th>
              <th className="px-3 py-2 font-medium">Nama cabang</th>
              <th className="px-3 py-2 font-medium">Singkatan</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Pegawai</th>
              <th className="px-3 py-2 text-right font-medium">Stok (pcs)</th>
              {can('branches', 'u') && <th className="px-3 py-2 text-right font-medium">Tindakan</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((b) => (
              <tr key={b.id} className="border-t border-border-muted hover:bg-highlight/25">
                <td className="whitespace-nowrap px-3 py-2 font-mono">{b.code}</td>
                <td className="px-3 py-2">
                  {b.name}
                  {b.is_pusat && <span className="ml-2 rounded-full bg-primary/20 px-2 py-0.5 text-xs text-primary">Pusat</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-text-muted">{b.short_name || '—'}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  {b.is_active
                    ? <span className="rounded-full bg-success/20 px-2 py-0.5 text-xs text-success">Aktif</span>
                    : <span className="rounded-full bg-warning/20 px-2 py-0.5 text-xs text-warning">Nonaktif</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{b.staff.toLocaleString('id-ID')}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{b.stock_qty.toLocaleString('id-ID')}</td>
                {can('branches', 'u') && (
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button className="btn-ghost !px-3 !py-1" onClick={() => setForm({ branch: b })}>Ubah</button>
                    <button className="btn-ghost !px-3 !py-1" disabled={toggle.isPending}
                      title={b.is_active && b.stock_qty > 0 ? 'Kosongkan/pindahkan stok cabang dulu' : undefined}
                      onClick={() => {
                        if (b.is_active && !window.confirm(`Nonaktifkan cabang ${b.name}? Cabang tidak dihapus; transaksi & riwayatnya tetap tersimpan.`)) return
                        toggle.mutate(b)
                      }}>
                      {b.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td colSpan={can('branches', 'u') ? 7 : 6} className="px-4 py-6 text-center text-text-muted">
                {isFetching ? 'Memuat…' : s ? 'Tidak ada cabang yang cocok.' : 'Belum ada cabang.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-text-muted">
        Menambah cabang tidak membuat akun kasir; buat akunnya di <b>Pengguna &amp; Role</b> lalu pilih cabang itu.
        Mengubah kode cabang tidak memindahkan stok/transaksi lama. Cabang tidak bisa dihapus (hanya dinonaktifkan)
        agar riwayat penjualan &amp; stok tetap utuh.
      </p>

      {form && <BranchForm branch={form.branch} onClose={() => setForm(null)} onSaved={refresh} />}
    </div>
  )
}
