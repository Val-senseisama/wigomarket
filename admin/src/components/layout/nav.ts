import {
  ArrowDownToLine,
  BadgeCheck,
  FolderTree,
  MessageSquareWarning,
  Package,
  Receipt,
  Scale,
  Bike,
  FileClock,
  LayoutDashboard,
  LifeBuoy,
  type LucideIcon,
  ReceiptText,
  RotateCcw,
  ScrollText,
  ShoppingBag,
  Store,
  Users,
  Wallet,
} from 'lucide-react'

export interface NavItem {
  label: string
  to: string
  icon: LucideIcon
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

// Each section maps to a group of endpoints in routes/adminRouter.js.
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'General',
    items: [
      { label: 'Overview', to: '/', icon: LayoutDashboard },
      { label: 'Verification', to: '/verification', icon: BadgeCheck },
    ],
  },
  {
    label: 'Marketplace',
    items: [
      { label: 'Users', to: '/users', icon: Users },
      { label: 'Stores', to: '/stores', icon: Store },
      { label: 'Orders', to: '/orders', icon: ShoppingBag },
      { label: 'Dispatch riders', to: '/dispatch', icon: Bike },
    ],
  },
  {
    label: 'Catalogue',
    items: [
      { label: 'Products', to: '/products', icon: Package },
      { label: 'Categories', to: '/categories', icon: FolderTree },
      { label: 'Reviews', to: '/reviews', icon: MessageSquareWarning },
    ],
  },
  {
    label: 'Finance',
    items: [
      { label: 'Wallets', to: '/wallets', icon: Wallet },
      { label: 'Withdrawals', to: '/withdrawals', icon: ArrowDownToLine },
      { label: 'Refund requests', to: '/refunds', icon: RotateCcw },
      { label: 'Ledger', to: '/ledger', icon: ReceiptText },
      { label: 'Wallet drift', to: '/drifts', icon: Scale },
      { label: 'Bill payments', to: '/bill-payments', icon: Receipt },
    ],
  },
  {
    label: 'Support',
    items: [{ label: 'Support requests', to: '/support', icon: LifeBuoy }],
  },
  {
    label: 'System',
    items: [
      { label: 'Audit log', to: '/audit-logs', icon: FileClock },
      { label: 'App logs', to: '/app-logs', icon: ScrollText },
    ],
  },
]

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items)
