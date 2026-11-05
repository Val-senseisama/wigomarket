import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Star } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDateTime, personName, refId } from '@/lib/format'
import { qs } from '@/lib/query'
import type { AdminReview, Pagination, ReviewKind } from '@/types/admin'

function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-0.5 tabular-nums" aria-label={`${value} out of 5`}>
      <Star className="size-3.5 fill-amber-400 text-amber-400" />
      {value}
    </span>
  )
}

export default function ReviewsPage() {
  const { get, set, page, setPage } = useListParams()
  const confirm = useConfirm()
  const kind = (get('kind') || 'product') as ReviewKind
  const status = get('status')
  const search = get('search')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'reviews', { kind, status, search, page }],
    queryFn: () =>
      api<{ data: { reviews: AdminReview[]; pagination: Pagination; counts: { reported: number } } }>(
        `/api/admin/reviews/${kind}${qs({ status, search, page, limit: 20 })}`,
      ).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const reviews = data?.reviews ?? []

  const setStatus = useAdminMutation({
    mutationFn: (v: { id: string; status: 'active' | 'hidden'; reason: string }) =>
      api(`/api/admin/reviews/${kind}/${v.id}/status`, { method: 'PUT', body: { status: v.status, reason: v.reason || undefined } }),
    invalidate: [['admin', 'reviews'], ['admin', 'dispatch'], ['admin', 'products']],
  })

  return (
    <>
      <PageHeader title="Reviews" description="Product reviews and rider ratings. Hidden reviews drop out of the averages." />
      <Tabs value={kind} onValueChange={(v) => set('kind', v === 'product' ? '' : v)} className="mb-4">
        <TabsList>
          <TabsTrigger value="product">Product reviews</TabsTrigger>
          <TabsTrigger value="rider">Rider ratings</TabsTrigger>
        </TabsList>
      </Tabs>
      <FilterBar>
        <SearchInput value={search} onChange={(v) => set('search', v)} placeholder="Review text" />
        <FilterSelect
          label="Status"
          value={status}
          onChange={(v) => set('status', v)}
          options={[
            { value: 'reported', label: `Reported${data ? ` (${data.counts.reported})` : ''}` },
            { value: 'active', label: 'Active' },
            { value: 'hidden', label: 'Hidden' },
          ]}
          allLabel="All reviews"
        />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{kind === 'product' ? 'Product' : 'Rider'}</TableHead>
              <TableHead>By</TableHead>
              <TableHead>Rating</TableHead>
              <TableHead>Review</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={6} isPending={isPending} error={error} isEmpty={reviews.length === 0} emptyText="No reviews match." />
            {reviews.map((r) => {
              const subjectId = kind === 'rider' ? refId(r.deliveryAgent ?? null) : null
              const text = (kind === 'product' ? r.comment : r.review) || ''
              const author = kind === 'product' ? r.user : r.customer
              return (
                <TableRow key={r._id}>
                  <TableCell className="max-w-48 truncate">
                    {kind === 'product'
                      ? r.product?.title ?? '—'
                      : subjectId ? (
                          <Link className="underline-offset-4 hover:underline" to={`/users/${subjectId}`}>
                            {personName(r.deliveryAgent ?? null)}
                          </Link>
                        ) : (
                          '—'
                        )}
                  </TableCell>
                  <TableCell>
                    {personName(author ?? null)}
                    <div className="text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</div>
                  </TableCell>
                  <TableCell>
                    <Stars value={r.rating} />
                  </TableCell>
                  <TableCell className="max-w-md">
                    <p className="line-clamp-3 text-sm">{text || <span className="text-muted-foreground">No text</span>}</p>
                    {!!r.reports?.length && (
                      <ul className="mt-1 grid gap-0.5 text-xs text-amber-700 dark:text-amber-400">
                        {r.reports.map((rep, i) => (
                          <li key={i}>
                            Reported{rep.reporter ? ` by ${personName(rep.reporter)}` : ''}: {rep.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={r.status === 'reported' ? 'escalated' : r.status === 'hidden' ? 'closed' : 'active'} label={r.status} />
                  </TableCell>
                  <TableCell className="text-right">
                    {r.status === 'hidden' ? (
                      <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: r._id, status: 'active', reason: '' })}>
                        Restore
                      </Button>
                    ) : (
                      <div className="flex justify-end gap-2">
                        {r.status === 'reported' && (
                          <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: r._id, status: 'active', reason: 'Report dismissed' })}>
                            Dismiss report
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() =>
                            confirm.ask(
                              { title: 'Hide this review?', description: "It's removed from the page and the average rating.", destructive: true, reason: 'optional', confirmLabel: 'Hide' },
                              (reason) => setStatus.mutateAsync({ id: r._id, status: 'hidden', reason }),
                            )
                          }
                        >
                          Hide
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}
      {confirm.dialog}
    </>
  )
}
