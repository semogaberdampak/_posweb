import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { listAudit, wibToday, type AuditFilters } from './api'

const PAGE = 200
const fmtTime = (iso: string) => new Date(iso).toLocaleString('id-ID', {
  timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'medium',
})

function shiftDate(ymd: string, days: number) {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export default function AuditPage() {
  const today = wibToday()
  const [from, setFrom] = useState(shiftDate(today, -6))
  const [to, setTo] = useState(today)
  const [action, setAction] = useState('')
  const [actor, setActor] = useState('')
  const [entity, setEntity] = useState('')
  const [page, setPage] = useState(0)
  const [openId, setOpenId] = useState<number | null>(null)

  const filters: AuditFilters = useMemo(() => ({ from, to, action, actor, entity }), [from, to, action, actor, entity])
  const { data, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['audit', filters, page],
    queryFn: () => listAudit(filters, PAGE, page * PAGE),
    placeholderData: keepPreviousData,
  })
  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const actions = data?.actions ?? []

  function change(setter: (v: string) => void, v: string) { setPage(0); setter(v) }

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-2 text-xl font-semibold">Riwayat Aktivitas</h1>
        <label className="flex items-center gap-2 text-sm text-text-muted">
          Dari
          <input type="date" className="input !w-auto !py-1" value={from} max={to} onChange={(e) => change(setFrom, e.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-sm text-text-muted">
          Sampai
          <input type="date" className="input !w-auto !py-1" value={to} min={from} max={today} onChange={(e) => change(setTo, e.target.value)} />
        </label>
        <select aria-label="Jenis aksi" className="input !w-auto !py-1" value={action} onChange={(e) => change(setAction, e.target.value)}>
          <option value="">Semua aksi</option>
          {actions.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <input className="input !w-40 !py-1" placeholder="Nama pelaku" value={actor} onChange={(e) => change(setActor, e.target.value)} />
        <input className="input !w-36 !py-1" placeholder="Jenis data" value={entity} onChange={(e) => change(setEntity, e.target.value)} />
        <button className="btn-ghost ml-auto flex items-center gap-1" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Muat ulang
        </button>
      </div>

      {isError && <p role="alert" className="rounded-2xl bg-danger/20 px-4 py-2 text-sm text-danger">
        {error instanceof Error ? error.message : 'Gagal memuat riwayat aktivitas.'}
      </p>}

      <div className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
        <span>{total.toLocaleString('id-ID')} aktivitas pada periode ini</span>
        {data && <span>· hari kalender WIB</span>}
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-2xl border border-border-muted bg-bg-light">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-bg-dark text-left text-text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Waktu (WIB)</th>
              <th className="px-3 py-2 font-medium">Pelaku</th>
              <th className="px-3 py-2 font-medium">Aksi</th>
              <th className="px-3 py-2 font-medium">Data</th>
              <th className="px-3 py-2 font-medium">Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-border-muted align-top hover:bg-highlight/25">
                <td className="whitespace-nowrap px-3 py-2 text-text-muted">{fmtTime(r.created_at)}</td>
                <td className="px-3 py-2">{r.actor_name ?? <span className="text-text-muted">sistem</span>}</td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{r.action}</td>
                <td className="px-3 py-2 text-xs">
                  {r.entity ?? '—'}
                  {r.entity_id && <div className="max-w-[16rem] truncate font-mono text-text-muted" title={r.entity_id}>{r.entity_id}</div>}
                </td>
                <td className="px-3 py-2 text-xs">
                  {r.detail ? (
                    <>
                      <button className="btn-ghost !px-2 !py-0.5 text-xs" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
                        {openId === r.id ? 'Sembunyikan' : 'Lihat rincian'}
                      </button>
                      {openId === r.id && (
                        <pre className="mt-1 max-h-64 overflow-auto rounded-xl bg-bg-dark p-2 text-[11px] leading-snug">
                          {JSON.stringify(r.detail, null, 2)}
                        </pre>
                      )}
                    </>
                  ) : <span className="text-text-muted">—</span>}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-6 text-center text-text-muted">
                {isFetching ? 'Memuat…' : 'Tidak ada aktivitas pada filter ini.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-sm text-text-muted">
        <span>Halaman {page + 1} dari {Math.max(1, Math.ceil(total / PAGE))}</span>
        <div className="flex items-center gap-2">
          <button className="btn-ghost flex items-center gap-1" disabled={page === 0 || isFetching} onClick={() => setPage((p) => Math.max(0, p - 1))}>
            <ChevronLeft className="h-4 w-4" />Sebelumnya
          </button>
          <button className="btn-ghost flex items-center gap-1" disabled={(page + 1) * PAGE >= total || isFetching} onClick={() => setPage((p) => p + 1)}>
            Berikutnya<ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
      <p className="text-xs text-text-muted">
        Menampilkan 200 aktivitas per halaman, terbaru lebih dulu. Riwayat ini mencatat perubahan penting
        (penjualan, void, stok, harga, pengguna, cabang, member, pengaturan) dan tidak bisa diubah/dihapus dari aplikasi.
      </p>
    </div>
  )
}
