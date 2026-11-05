import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDate, formatMoney, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import type { AdminProduct, Pagination } from '@/types/admin'

const imageOf = (p: AdminProduct) => {
  const img = p.images?.[0]
  return typeof img === 'string' ? img : img?.url
}

export default function ProductsPage() {
  const { get, set, page, setPage } = useListParams()
  const confirm = useConfirm()
  const filters = { search: get('search'), status: get('status'), moderated: get('moderated'), store: get('store'), page }

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'products', filters],
    queryFn: () =>
      api<{ data: { products: AdminProduct[]; pagination: Pagination; counts: { moderated: number } } }>(
        `/api/admin/products${qs({ ...filters, limit: 20 })}`,
      ).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const products = data?.products ?? []

  const moderate = useAdminMutation({
    mutationFn: (v: { id: string; hidden: boolean; reason: string }) =>
      api(`/api/admin/products/${v.id}/moderation`, { method: 'PUT', body: { hidden: v.hidden, reason: v.reason || undefined } }),
    invalidate: [['admin', 'products'], ['admin', 'stores']],
  })

  return (
    <>
      <PageHeader
        title="Products"
        description={data ? `Every listing on the platform. ${data.counts.moderated} taken down by WigoMarket.` : 'Every listing on the platform.'}
      />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Title, SKU or brand" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={['active', 'hidden']} allLabel="Any status" />
        <FilterSelect
          label="Takedowns"
          value={filters.moderated}
          onChange={(v) => set('moderated', v)}
          options={[
            { value: 'true', label: 'Taken down' },
            { value: 'false', label: 'Not taken down' },
          ]}
          allLabel="All products"
        />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead>Store</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead className="text-right">Stock</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Listed</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={products.length === 0} emptyText="No products match." />
            {products.map((p) => (
              <TableRow key={p._id}>
                <TableCell>
                  <div className="flex items-center gap-3">
                    {imageOf(p) ? <img src={imageOf(p)} alt="" className="size-10 rounded-md object-cover" /> : <div className="size-10 rounded-md bg-muted" />}
                    <div className="min-w-0">
                      <div className="max-w-64 truncate font-medium">{p.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {[p.category?.name, p.brand, p.sku].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  {p.store ? (
                    <Link className="underline-offset-4 hover:underline" to={`/stores/${p.store._id}`}>
                      {p.store.name}
                    </Link>
                  ) : (
                    '—'
                  )}
                  {p.store && p.store.status !== 'active' && <div><StatusBadge status={p.store.status} /></div>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(p.listedPrice ?? p.price)}</TableCell>
                <TableCell className="text-right tabular-nums">{p.quantity}</TableCell>
                <TableCell>
                  {p.moderation?.hidden ? (
                    <div className="grid gap-1">
                      <Badge variant="destructive">Taken down</Badge>
                      <span className="max-w-48 truncate text-xs text-muted-foreground" title={p.moderation.reason}>
                        {p.moderation.reason}
                        {p.moderation.by ? ` · ${personName(p.moderation.by)}` : ''}
                      </span>
                    </div>
                  ) : (
                    <StatusBadge status={p.status === 'hidden' ? 'closed' : 'active'} label={p.status === 'hidden' ? 'Hidden by seller' : 'Active'} />
                  )}
                </TableCell>
                <TableCell>{formatDate(p.createdAt)}</TableCell>
                <TableCell className="text-right">
                  {p.moderation?.hidden ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        confirm.ask(
                          { title: `Restore “${p.title}”?`, description: `It goes back to ${p.moderation?.previousStatus === 'hidden' ? 'hidden (as the seller had it)' : 'active'} and the seller can manage it again.`, confirmLabel: 'Restore' },
                          () => moderate.mutateAsync({ id: p._id, hidden: false, reason: '' }),
                        )
                      }
                    >
                      Restore
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() =>
                        confirm.ask(
                          {
                            title: `Take down “${p.title}”?`,
                            description: "It disappears from listings and checkout, and the seller can't unhide it until you restore it.",
                            destructive: true,
                            reason: 'required',
                            reasonLabel: 'Reason (shown to the seller)',
                            confirmLabel: 'Take down',
                          },
                          (reason) => moderate.mutateAsync({ id: p._id, hidden: true, reason }),
                        )
                      }
                    >
                      Take down
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}
      {confirm.dialog}
    </>
  )
}
