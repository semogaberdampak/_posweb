import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import LoginPage from './features/auth/LoginPage'
import { RequireAuth, RequireKasir, RequirePerm } from './features/auth/guards'
import Layout from './features/layout/Layout'
import PosPage from './features/pos/PosPage'
import ProductsPage from './features/products/ProductsPage'
import UsersPage from './features/users/UsersPage'
import StockPage from './features/stock/StockPage'
import StockMovePage from './features/stock/StockMovePage'
import MembersPage from './features/members/MembersPage'
import MemberKbsPage from './features/kbs/MemberKbsPage'
import SettingsPage from './features/settings/SettingsPage'
import SalesRecapPage from './features/sales/SalesRecapPage'
import DailyClosePage from './features/closing/DailyClosePage'
import FinancePage from './features/finance/FinancePage'
import BranchesPage from './features/branches/BranchesPage'
import AuditPage from './features/audit/AuditPage'
import PurchaseOrdersPage from './features/purchasing/PurchaseOrdersPage'


export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireAuth><Layout /></RequireAuth>}>
          <Route index element={<Navigate to="/pos" replace />} />
          <Route path="/pos" element={<RequirePerm feature="pos"><PosPage /></RequirePerm>} />
          <Route path="/produk" element={<RequirePerm feature="products"><ProductsPage /></RequirePerm>} />
          <Route path="/mutasi-stok" element={<RequirePerm feature="stock_move"><StockMovePage /></RequirePerm>} />
          <Route path="/pembelian" element={<RequirePerm feature="purchasing"><PurchaseOrdersPage /></RequirePerm>} />
          <Route path="/membership" element={<RequirePerm feature="members"><MembersPage /></RequirePerm>} />
          <Route path="/member-kbs" element={<RequirePerm feature="member_kbs"><MemberKbsPage /></RequirePerm>} />
          <Route path="/stok" element={<RequirePerm feature="stock"><StockPage /></RequirePerm>} />
          <Route path="/laporan" element={<RequirePerm feature="sales_recap"><SalesRecapPage /></RequirePerm>} />
          <Route path="/tutup-kasir" element={<RequireKasir><DailyClosePage /></RequireKasir>} />
          <Route path="/keuangan" element={<RequirePerm feature="finance"><FinancePage /></RequirePerm>} />
          <Route path="/pengguna" element={<RequirePerm feature="users"><UsersPage /></RequirePerm>} />
          <Route path="/cabang" element={<RequirePerm feature="branches"><BranchesPage /></RequirePerm>} />
          <Route path="/riwayat" element={<RequirePerm feature="audit"><AuditPage /></RequirePerm>} />
          {/* Format Nota kini tab di Pengaturan; tautan lama diarahkan ke sana */}
          <Route path="/format-nota" element={<Navigate to="/pengaturan?tab=format-nota" replace />} />
          <Route path="/pengaturan" element={<RequirePerm feature="settings"><SettingsPage /></RequirePerm>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
