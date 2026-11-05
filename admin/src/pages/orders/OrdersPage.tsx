import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatCount, formatDateTime, formatMoney, humanize } from '@/lib/format'
import { qs } from '@/lib/query'
import { ORDER_CATEGORIES, ORDER_STATUSES, type OrderCategory, type OrderList, type StoreDetail, type UserDetail } from '@/types/admin'

const STATUS_OPTIONS = ORDER_STATUSES.map((s) => ({
  value: s,
  label: s === 'pickUpReady' ? 'Ready for pickup' : s === 'inTransit' ? 'In transit' : humanize(s),
}))

export default function OrdersPage() {
  const navigate = useNavigate()
  const { get, set, page, setPage } = useListParams()
  const category = (get('category') || 'all') as OrderCategory
  const filters = {
    category,
    search: get('search'),
    status: get('status'),
    orderType: get('orderType'),
    sortBy: get('sortBy') || 'date',
    store: get('store'),
    buyer: get('buyer'),
    page,
  }

  // Names for the scope chips (cached from the detail pages when coming from there).
  const storeName = useQuery({
    queryKey: ['admin', 'stores', filters.store],
    queryFn: () => api<{ data: StoreDetail }>(`/api/admin/stores/${filters.store}`).then((r) => r.data),
    enabled: !!filters.store,
    select: (d) => d.store.name,
  }).data
  const buyerName = useQuery({
    queryKey: ['admin', 'users', filters.buyer],
    queryFn: () => api<{ data: UserDetail }>(`/api/admin/users/${filters.buyer}`).then((r) => r.data),
    enabled: !!filters.buyer,
    select: (d) => d.user.fullName || d.user.email,
  }).data

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'orders', filters],
    queryFn: () => api<{ data: OrderList }>(`/api/admin/orders${qs({ ...filters, limit: 20 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const orders = data?.orders ?? []

  return (
    <>
      <PageHeader title="Orders" description="All orders across every store." />
      {(filters.store || filters.buyer) && (
        <div className="mb-4 flex flex-wrap gap-2">
          {filters.store && (
            <Badge variant="secondary" className="gap-1 py-1">
              Store: {storeName ?? '…'}
              <button type="button" aria-label="Clear store filter" onClick={() => set('store', null)}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
          {filters.buyer && (
            <Badge variant="secondary" className="gap-1 py-1">
              Buyer: {buyerName ?? '…'}
              <button type="button" aria-label="Clear buyer filter" onClick={() => set('buyer', null)}>
                <X className="size-3" />
              </button>
            </Badge>
          )}
        </div>
      )}
      <Tabs value={category} onValueChange={(v) => set('category', v === 'all' ? '' : v)} className="mb-4">
        <TabsList>
          {ORDER_CATEGORIES.map((c) => (
            <TabsTrigger key={c} value={c}>
              {humanize(c)}
              {data && <span className="ml-1 text-muted-foreground tabular-nums">{formatCount(data.counts[c])}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Order # or customer" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={STATUS_OPTIONS} allLabel="All statuses" />
        <FilterSelect
          label="Order type"
          value={filters.orderType}
          onChange={(v) => set('orderType', v)}
          options={[
            { value: 'delivery', label: 'Delivery' },
            { value: 'pickup', label: 'Pick up' },
          ]}
          allLabel="All types"
        />
        <FilterSelect
          label="Sort"
          value={get('sortBy')}
          onChange={(v) => set('sortBy', v)}
          options={[{ value: 'amount', label: 'Sort by amount' }]}
          allLabel="Sort by date"
        />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Items</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Placed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={8} isPending={isPending} error={error} isEmpty={orders.length === 0} emptyText="No orders match these filters." />
            {orders.map((o) => (
              <TableRow key={o.id} className="cursor-pointer" onClick={() => navigate(`/orders/${o.id}`)}>
                <TableCell className="font-medium">{o.orderNumber}</TableCell>
                <TableCell>
                  <div>{o.customer.name || '—'}</div>
                  <div className="text-xs text-muted-foreground">{o.customer.email}</div>
                </TableCell>
                <TableCell className="tabular-nums">{o.itemsCount}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(o.amount, o.currency)}</TableCell>
                <TableCell>{o.deliveryType}</TableCell>
                <TableCell>
                  <StatusBadge status={o.raw.paymentStatus} />
                </TableCell>
                <TableCell>
                  <StatusBadge status={o.status} label={o.statusLabel} />
                </TableCell>
                <TableCell className="whitespace-nowrap">{formatDateTime(o.orderDate)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}
    </>
  )
}
