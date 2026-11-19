import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { RequireAuth } from '@/auth/RequireAuth'
import { AdminLayout } from '@/components/layout/AdminLayout'
import { Skeleton } from '@/components/ui/skeleton'
import LoginPage from '@/pages/LoginPage'
import NotFoundPage from '@/pages/NotFoundPage'
import OverviewPage from '@/pages/OverviewPage'

// Each section is its own chunk so the first load stays small.
const UsersPage = lazy(() => import('@/pages/users/UsersPage'))
const UserDetailPage = lazy(() => import('@/pages/users/UserDetailPage'))
const StoresPage = lazy(() => import('@/pages/stores/StoresPage'))
const StoreDetailPage = lazy(() => import('@/pages/stores/StoreDetailPage'))
const OrdersPage = lazy(() => import('@/pages/orders/OrdersPage'))
const OrderDetailPage = lazy(() => import('@/pages/orders/OrderDetailPage'))
const DispatchPage = lazy(() => import('@/pages/dispatch/DispatchPage'))
const WalletsPage = lazy(() => import('@/pages/finance/WalletsPage'))
const WithdrawalsPage = lazy(() => import('@/pages/finance/WithdrawalsPage'))
const RefundsPage = lazy(() => import('@/pages/finance/RefundsPage'))
const LedgerPage = lazy(() => import('@/pages/finance/LedgerPage'))
const WalletDetailPage = lazy(() => import('@/pages/finance/WalletDetailPage'))
const DriftsPage = lazy(() => import('@/pages/finance/DriftsPage'))
const BillPaymentsPage = lazy(() => import('@/pages/finance/BillPaymentsPage'))
const VerificationPage = lazy(() => import('@/pages/verification/VerificationPage'))
const ProductsPage = lazy(() => import('@/pages/catalog/ProductsPage'))
const CategoriesPage = lazy(() => import('@/pages/catalog/CategoriesPage'))
const ReviewsPage = lazy(() => import('@/pages/catalog/ReviewsPage'))
const SupportPage = lazy(() => import('@/pages/support/SupportPage'))
const AuditLogsPage = lazy(() => import('@/pages/system/AuditLogsPage'))
const AppLogsPage = lazy(() => import('@/pages/system/AppLogsPage'))

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <AdminLayout />
          </RequireAuth>
        }
      >
        <Route index element={<OverviewPage />} />
        <Route path="/overview" element={<Navigate to="/" replace />} />
        <Route path="/users" element={<Lazy page={UsersPage} />} />
        <Route path="/users/:id" element={<Lazy page={UserDetailPage} />} />
        <Route path="/stores" element={<Lazy page={StoresPage} />} />
        <Route path="/stores/:id" element={<Lazy page={StoreDetailPage} />} />
        <Route path="/orders" element={<Lazy page={OrdersPage} />} />
        <Route path="/orders/:id" element={<Lazy page={OrderDetailPage} />} />
        <Route path="/dispatch" element={<Lazy page={DispatchPage} />} />
        <Route path="/wallets" element={<Lazy page={WalletsPage} />} />
        <Route path="/wallets/:id" element={<Lazy page={WalletDetailPage} />} />
        <Route path="/drifts" element={<Lazy page={DriftsPage} />} />
        <Route path="/bill-payments" element={<Lazy page={BillPaymentsPage} />} />
        <Route path="/verification" element={<Lazy page={VerificationPage} />} />
        <Route path="/products" element={<Lazy page={ProductsPage} />} />
        <Route path="/categories" element={<Lazy page={CategoriesPage} />} />
        <Route path="/reviews" element={<Lazy page={ReviewsPage} />} />
        <Route path="/withdrawals" element={<Lazy page={WithdrawalsPage} />} />
        <Route path="/refunds" element={<Lazy page={RefundsPage} />} />
        <Route path="/ledger" element={<Lazy page={LedgerPage} />} />
        <Route path="/support" element={<Lazy page={SupportPage} />} />
        <Route path="/audit-logs" element={<Lazy page={AuditLogsPage} />} />
        <Route path="/app-logs" element={<Lazy page={AppLogsPage} />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}

function Lazy({ page: Page }: { page: React.ComponentType }) {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Page />
    </Suspense>
  )
}
