import { useQuery } from '@tanstack/react-query'
import { Modal } from '../../shared/Modal'
import { rupiah } from '../../shared/format'
import { getPo } from './api'
import { fmtDate } from '../../shared/period'

const STATUS: Record<string, string> = { draft: 'Draft', received: 'Diterima', cancelled: 'Dibatalkan' }

export function PoDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: po, error, isLoading } = useQuery({ queryKey: ['po-detail', id], queryFn: () => getPo(id) })
  return (
    <Modal title={po ? `Purchase Order ${po.po_no}` : 'Purchase Order'} onClose={onClose} wide>
      {isLoading && <p className="text-text-muted">Memuat…</p>}
      {error && <p role="alert" className="text-danger">{error instanceof Error ? error.message : 'Gagal memuat PO.'}</p>}
      {po && (
        <div className="space-y-3 text-sm">
          <dl className="grid gap-2 sm:grid-cols-3">
            <div><dt className="text-text-muted">Tanggal pesanan</dt><dd className="font-medium">{fmtDate(po.order_date)}</dd></div>
            <div><dt className="text-text-muted">Cabang tujuan</dt><dd className="font-medium">{po.branch_name}</dd></div>
            <div><dt className="text-text-muted">Status</dt><dd className="font-medium">{STATUS[po.status] ?? po.status}</dd></div>
            <div className="sm:col-span-2"><dt className="text-text-muted">Supplier</dt><dd>{po.supplier || '—'}</dd></div>
            <div><dt className="text-text-muted">Diterima</dt><dd>{po.received_at ? new Date(po.received_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '—'}</dd></div>
          </dl>
          {po.note && <p className="whitespace-pre-wrap text-text-muted">Catatan: {po.note}</p>}
          <div className="overflow-auto rounded-2xl border border-border-muted">
            <table className="w-full text-sm">
              <thead className="bg-bg-dark text-left text-text-muted">
                <tr><th className="p-2 font-medium">Kode</th><th className="p-2 font-medium">Nama</th>
                  <th className="p-2 text-right font-medium">Jumlah</th><th className="p-2 text-right font-medium">Harga pesanan</th></tr>
              </thead>
              <tbody>
                {po.items.map((i) => (
                  <tr key={i.product_id} className="border-t border-border-muted">
                    <td className="p-2 font-mono">{i.code}</td>
                    <td className="p-2">{i.name}</td>
                    <td className="p-2 text-right">{i.qty.toLocaleString('id-ID')}</td>
                    <td className="p-2 text-right">{i.cost === null ? '—' : rupiah(i.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-text-muted">
            Harga pesanan hanya catatan dan tidak mengubah harga beli produk. Saat PO diterima, stok cabang tujuan
            bertambah sesuai jumlah di atas (tercatat di riwayat stok).
          </p>
        </div>
      )}
    </Modal>
  )
}
