// Response shapes for /api/admin/* (and the admin-only order/withdrawal routes).
// Mirrors the backend controllers; keep in sync when they change.

export interface Pagination {
  total: number
  page: number
  pages: number
  hasMore?: boolean
  limit?: number
}

export type Role = 'buyer' | 'seller' | 'dispatch' | 'admin'
export const ROLES: Role[] = ['buyer', 'seller', 'dispatch', 'admin']

export type UserStatus = 'active' | 'pending' | 'blocked' | 'deleted'
/** Statuses an admin can set (deleted is only reached through deletion). */
export const USER_STATUSES: UserStatus[] = ['active', 'pending', 'blocked']
export const USER_FILTER_STATUSES: UserStatus[] = ['active', 'pending', 'blocked', 'deleted']

export interface PersonRef {
  _id: string
  fullName?: string
  firstname?: string
  lastname?: string
  email?: string
  mobile?: string
  status?: string
  role?: Role[]
}

export interface AdminUser extends PersonRef {
  email: string
  image?: string
  role: Role[]
  activeRole?: Role
  status: UserStatus
  isBlocked?: boolean
  createdAt: string
  updatedAt?: string
}

export interface UserDetail {
  user: AdminUser & {
    store?: Store | null
    dispatchProfile?: DispatchProfile | null
  }
  wallet: Wallet | null
}

export type StoreStatus = 'pending' | 'active' | 'suspended'
export const STORE_STATUSES: StoreStatus[] = ['pending', 'active', 'suspended']

export interface Store {
  _id: string
  name: string
  image?: string
  email?: string
  mobile?: string
  owner?: PersonRef | string | null
  address?: string | Record<string, unknown>
  city?: string
  state?: string
  businessType?: string
  description?: string
  rating?: number
  status: StoreStatus
  isVisible?: boolean
  createdAt: string
}

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'preparing',
  'pickUpReady',
  'inTransit',
  'delivered',
  'cancelled',
] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const ORDER_CATEGORIES = ['all', 'pending', 'ongoing', 'history'] as const
export type OrderCategory = (typeof ORDER_CATEGORIES)[number]

export interface OrderAction {
  status: OrderStatus
  label: string
}

export interface OrderSummary {
  id: string
  orderNumber: string
  orderDate: string
  customer: { id: string | null; name: string | null; email: string | null; mobile: string | null }
  itemsCount: number
  amount: number
  currency: string
  deliveryType: 'Pick up' | 'Delivery'
  status: OrderStatus
  statusLabel: string
  allowedActions: OrderAction[]
  raw: { orderStatus: string; deliveryStatus?: string; paymentStatus?: string; deliveryMethod?: string }
}

export interface OrderList {
  orders: OrderSummary[]
  pagination: Pagination
  counts: { all: number; pending: number; ongoing: number; history: number }
}

export interface OrderDetail {
  id: string
  orderNumber: string
  orderDate: string
  status: OrderStatus
  statusLabel: string
  allowedActions: OrderAction[]
  buyer: { id: string | null; name: string | null; mobile: string | null; email: string | null }
  delivery: {
    type: string
    method: string
    address: string | null
    estimatedDeliveryTime: string | null
    deliveryStatus?: string
    rider: { id: string; name: string | null; mobile: string | null } | null
  }
  items: {
    productId: string | null
    title: string
    image: string | null
    quantity: number
    unitPrice: number
    subtotal: number
  }[]
  summary: { itemsTotal: number; deliveryFee: number; total: number; currency: string }
  payment: { method: string | null; status?: string; transactionId: string | null; payoutStatus?: string }
  timeline: { status: string; label: string; completed: boolean; at: string | null }[]
  buyerNote: string | null
}

export type DispatchStatus = 'pending' | 'approved' | 'rejected' | 'suspended'
export const DISPATCH_STATUSES: DispatchStatus[] = ['pending', 'approved', 'rejected', 'suspended']

export type DispatchDocType = 'driverLicense' | 'vehicleRegistration' | 'nin'
export const DISPATCH_DOCS: { key: DispatchDocType; label: string }[] = [
  { key: 'driverLicense', label: "Driver's licence" },
  { key: 'vehicleRegistration', label: 'Vehicle registration' },
  { key: 'nin', label: 'NIN' },
]

export interface DispatchDocument {
  number?: string | null
  expiryDate?: string | null
  image?: string | null
  verified?: boolean
}

export interface DispatchProfile {
  _id: string
  user: PersonRef | string | null
  vehicleInfo?: {
    type?: string
    make?: string
    model?: string
    year?: number
    plateNumber?: string
    color?: string
  }
  documents?: Partial<Record<DispatchDocType, DispatchDocument>>
  paymentInfo?: { accountName?: string | null; accountNumber?: string | null; bankName?: string | null }
  availability?: { status?: string }
  rating?: { average?: number; totalReviews?: number }
  earnings?: { totalEarnings?: number; totalDeliveries?: number }
  status: DispatchStatus
  isActive?: boolean
  setupLevel?: number
  createdAt: string
}

export type WalletStatus = 'active' | 'suspended' | 'frozen' | 'closed'
export const WALLET_STATUSES: WalletStatus[] = ['active', 'suspended', 'frozen', 'closed']

export interface WalletLimits {
  dailyWithdrawal: number
  monthlyWithdrawal: number
  minimumBalance: number
}

export interface Wallet {
  _id: string
  user: PersonRef | string | null
  balance: number
  currency: string
  status: WalletStatus
  limits: WalletLimits
  createdAt: string
}

export interface PendingWithdrawal {
  transactionId: string
  reference?: string
  user: PersonRef | null
  amount: number
  fee: number
  totalDeduction: number
  createdAt: string
  metadata?: Record<string, unknown>
  payout: { status?: string; provider?: string; reference?: string } | null
}

export interface PendingWithdrawalList {
  withdrawals: PendingWithdrawal[]
  pagination: { currentPage: number; totalWithdrawals: number; hasMore: boolean }
}

export interface WithdrawalStatRow {
  _id: string
  count: number
  totalAmount: number
  totalFees: number
  totalDeduction: number
}

export interface WithdrawalStats {
  period: { startDate: string; endDate: string }
  statusBreakdown: WithdrawalStatRow[]
  totals: { totalCount: number; totalAmount: number; totalFees: number; totalDeduction: number }
}

export const REFUND_STATUSES = [
  'requested',
  'rejected',
  'escalated',
  'declined',
  'withdrawn',
  'approved',
  'processing',
  'provider_succeeded',
  'settled',
  'failed',
  'needs_review',
] as const
export type RefundStatus = (typeof REFUND_STATUSES)[number]

export type RefundAction = 'approve' | 'decline' | 'resolve_refunded' | 'resolve_not_refunded' | 'retry'

export interface Refund {
  id: string
  orderId: string | null
  orderNumber: string | null
  store: { id: string | null; name: string | null }
  buyer: { id: string | null; name: string | null }
  items: { productId: string; title: string; quantity: number; unitPrice: number }[]
  amount: number
  currency: string
  reason: string
  reasonLabel: string
  details: string | null
  status: RefundStatus
  statusLabel: string
  respondBy?: string
  sellerResponse: { decision: string; note: string | null; at: string } | null
  settledAt: string | null
  createdAt: string
  updatedAt: string
  allowedActions: RefundAction[]
  vendorAmount?: number
  platformAmount?: number
  provider?: string | null
  providerTransactionId?: string
  providerRefundReference?: string | null
  providerRefundId?: string | null
  providerStatus?: string | null
  lastError?: string | null
  attempts?: number
  shortfalls?: unknown[]
  ledgerTransactionId?: string | null
  history: { status: string; at: string; note?: string | null; role?: string | null; by?: string }[]
}

export interface RefundList {
  refunds: Refund[]
  pagination: Pagination
  counts: { escalated: number; needsReview: number; failed: number }
}

export type SupportStatus = 'open' | 'in_progress' | 'resolved'
export const SUPPORT_STATUSES: SupportStatus[] = ['open', 'in_progress', 'resolved']

export interface SupportRequest {
  _id: string
  reference: string
  firstName: string
  lastName: string
  email: string
  phone: string
  message: string
  user: PersonRef | null
  status: SupportStatus
  response: string | null
  respondedAt: string | null
  respondedBy: PersonRef | null
  resolvedAt: string | null
  createdAt: string
}

export interface SupportList {
  requests: SupportRequest[]
  pagination: Pagination
  counts: { open: number; inProgress: number }
}

export interface AuditLog {
  _id: string
  action: string
  actor?: { userId?: string; email?: string; role?: string; ip?: string; userAgent?: string }
  resource?: { type?: string; id?: string; displayName?: string }
  requestId?: string
  changes?: { before?: unknown; after?: unknown }
  metadata?: unknown
  status: 'success' | 'failed'
  createdAt: string
}

export interface AppLog {
  _id: string
  level: string
  message: string
  timestamp: string
  meta?: Record<string, unknown>
}

export interface Paged<K extends string, T> {
  success: boolean
  data: Record<K, T[]> & { pagination: Pagination }
}

export interface StoreDetail {
  store: Store & { ownerNIN?: string; history?: unknown[]; bankDetails?: { accountName?: string; bankName?: string; accountNumber?: string } }
  products: { total: number; byStatus: { _id: string; count: number }[] }
  orders: { total: number; byStatus: { _id: string; count: number }[] }
}

export interface LedgerEntry {
  _id?: string
  account: string
  userId?: PersonRef | null
  debit: number
  credit: number
  description?: string
}

export interface LedgerTransaction {
  _id: string
  transactionId: string
  reference: string
  type: string
  status: string
  totalAmount: number
  currency: string
  entries: LedgerEntry[]
  relatedEntity?: { type?: string; id?: string }
  payout?: { provider?: string; reference?: string; status?: string; providerStatus?: string; message?: string }
  vat?: { rate?: number; amount?: number }
  commission?: { platformRate?: number; platformAmount?: number; vendorAmount?: number; dispatchAmount?: number }
  audit?: { createdBy?: PersonRef; approvedBy?: PersonRef; approvedAt?: string; reversalReason?: string; reversedAt?: string }
  metadata?: Record<string, unknown>
  createdAt: string
}

export interface LedgerList {
  transactions: LedgerTransaction[]
  pagination: Pagination
  filters: { types: string[]; statuses: string[]; accounts: string[] }
}

export interface LedgerDetail {
  transaction: LedgerTransaction
  related: Pick<LedgerTransaction, '_id' | 'transactionId' | 'type' | 'status' | 'totalAmount' | 'currency' | 'createdAt'>[]
}

export interface BankAccount {
  _id: string
  accountName: string
  accountNumber: string
  bankName: string
  bankCode: string | null
  phoneNumber?: string
  isDefault: boolean
  isVerified: boolean
  verifiedAt: string | null
  verifiedBy: PersonRef | string | null
  verifiedName: string | null
  lastResolvedName: string | null
  lastResolvedAt: string | null
}

export interface WalletDrift {
  _id: string
  wallet: string
  user: PersonRef | null
  walletBalance: number
  ledgerBalance: number
  driftKobo: number
  drift: number
  status: 'open' | 'investigating' | 'resolved' | 'accepted'
  occurrences: number
  firstDetectedAt: string
  lastDetectedAt: string
  resolvedAt?: string
  resolvedBy?: PersonRef | null
  resolutionNotes?: string
}

export interface WalletDetail {
  wallet: Omit<Wallet, 'user'> & {
    user: PersonRef | null
    bankAccounts: BankAccount[]
    withdrawalStats?: {
      dailyWithdrawn?: { amount?: number; date?: string }
      monthlyWithdrawn?: { amount?: number; month?: string }
    }
    metadata?: { totalEarnings?: number; totalWithdrawals?: number; lastTransactionAt?: string }
    updatedAt?: string
  }
  reconciliation: { ledgerBalance: number; driftKobo: number; openDrift: WalletDrift | null }
  pendingWithdrawals: number
}

export type WithdrawalStatus = 'awaiting' | 'in_transit' | 'completed' | 'cancelled' | 'failed' | 'reversed'
export const WITHDRAWAL_STATUSES: WithdrawalStatus[] = ['awaiting', 'in_transit', 'completed', 'cancelled', 'failed', 'reversed']

export interface WithdrawalRow {
  transactionId: string
  reference: string
  user: PersonRef | null
  walletId: string | null
  amount: number
  fee: number
  totalDeduction: number
  currency: string
  status: WithdrawalStatus
  payout: { status?: string; provider?: string; reference?: string; providerStatus?: string; message?: string; initiatedAt?: string } | null
  destination: BankAccount | null
  notes: string | null
  approvedBy: PersonRef | null
  approvedAt: string | null
  createdAt: string
}

export interface VerificationSummary {
  users: { pending: number }
  stores: { pending: number }
  riders: { ready: number; incomplete: number; unverifiedDocuments: number }
  bankAccounts: { total: number; unverified: number; withdrawalsAwaitingToUnverified: number }
}

export type NameCheck = 'match' | 'partial' | 'mismatch' | 'unknown'

export interface BankAccountRow {
  walletId: string
  walletStatus: WalletStatus
  balance: number
  currency: string
  owner: PersonRef | null
  account: BankAccount
  nameCheck: NameCheck
}

export interface BankResolution {
  resolvedName: string
  storedName: string
  ownerName: string | null
  matchesStoredName: NameCheck
  matchesOwner: NameCheck
  resolvedAt: string
}

export interface BillPayment {
  _id: string
  user: PersonRef | null
  requestId: string
  transactionRef: string
  serviceType: string
  serviceProvider: string
  amount: number
  status: 'pending' | 'completed' | 'failed' | 'refunded'
  recipient: string
  units?: string
  createdAt: string
  completedAt?: string
  failedAt?: string
  refundedAt?: string
}

export interface AdminProduct {
  _id: string
  title: string
  slug: string
  sku?: string
  brand?: string
  images?: (string | { url?: string })[]
  price: number
  listedPrice?: number
  quantity: number
  sold?: number
  status: 'active' | 'hidden'
  moderation?: { hidden?: boolean; reason?: string; by?: PersonRef | null; at?: string; previousStatus?: string }
  rating?: { average?: number; count?: number }
  store: { _id: string; name: string; status: StoreStatus; isVisible?: boolean } | null
  category: { _id: string; name: string } | null
  createdAt: string
}

export type ReviewKind = 'product' | 'rider'

export interface AdminReview {
  _id: string
  rating: number
  status: 'active' | 'hidden' | 'reported'
  createdAt: string
  moderationNote?: string
  // product reviews
  comment?: string
  user?: PersonRef
  product?: { _id: string; title: string; slug: string }
  // rider ratings
  review?: string
  customer?: PersonRef
  deliveryAgent?: PersonRef
  reports?: { reporter?: PersonRef; reason?: string; reportedAt?: string }[]
}

export interface AdminCategory {
  _id: string
  name: string
  image: string | null
  parent: string | null
  specSchema: string | null
  productCount: number
  childCount: number
}
