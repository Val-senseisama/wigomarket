import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { MoreHorizontal } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAdminMutation } from '@/hooks/useAdminMutation'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDate, humanize, personName, refId } from '@/lib/format'
import { qs } from '@/lib/query'
import { STORE_STATUSES, type Paged, type Store, type StoreStatus } from '@/types/admin'

const ACTION_LABEL: Record<StoreStatus, string> = {
  active: 'Activate',
  pending: 'Mark pending',
  suspended: 'Suspend',
}

export default function StoresPage() {
  const { get, set, page, setPage } = useListParams()
  const confirm = useConfirm()
  const filters = { search: get('search'), status: get('status'), page }

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'stores', filters],
    queryFn: () => api<Paged<'stores', Store>>(`/api/admin/stores${qs({ ...filters, limit: 20 })}`),
    placeholderData: keepPreviousData,
  })
  const stores = data?.data.stores ?? []

  const setStatus = useAdminMutation({
    mutationFn: (v: { id: string; status: StoreStatus; reason: string }) =>
      api(`/api/admin/stores/${v.id}/status`, { method: 'PUT', body: { status: v.status, reason: v.reason || undefined } }),
    invalidate: [['admin', 'stores'], ['admin', 'overview']],
  })

  return (
    <>
      <PageHeader title="Stores" description="Approve new shops and suspend ones that break the rules." />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Store name" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={STORE_STATUSES} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Store</TableHead>
              <TableHead>Owner</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Rating</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Created</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={stores.length === 0} emptyText="No stores match these filters." />
            {stores.map((s) => {
              const ownerId = refId(s.owner as never)
              return (
                <TableRow key={s._id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      {s.image ? (
                        <img src={s.image} alt="" className="size-8 rounded-md object-cover" />
                      ) : (
                        <div className="size-8 rounded-md bg-muted" />
                      )}
                      <div className="min-w-0">
                        <Link to={`/stores/${s._id}`} className="font-medium underline-offset-4 hover:underline">
                          {s.name}
                        </Link>
                        {!s.isVisible && <div className="text-xs text-muted-foreground">Hidden by seller</div>}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {ownerId ? (
                      <Link className="underline-offset-4 hover:underline" to={`/users/${ownerId}`}>
                        {personName(s.owner as never)}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>{[s.city, s.state].filter(Boolean).join(', ') || '—'}</TableCell>
                  <TableCell className="tabular-nums">{s.rating ? s.rating.toFixed(1) : '—'}</TableCell>
                  <TableCell>
                    <StatusBadge status={s.status} />
                  </TableCell>
                  <TableCell>{formatDate(s.createdAt)}</TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" aria-label={`Actions for ${s.name}`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>Set status</DropdownMenuLabel>
                        {STORE_STATUSES.filter((st) => st !== s.status).map((st) => (
                          <DropdownMenuItem
                            key={st}
                            variant={st === 'suspended' ? 'destructive' : 'default'}
                            onSelect={() =>
                              confirm.ask(
                                {
                                  title: `${ACTION_LABEL[st]} ${s.name}?`,
                                  description:
                                    st === 'suspended'
                                      ? 'A suspended store and its products disappear from every public listing.'
                                      : `The store will be ${humanize(st).toLowerCase()}.`,
                                  destructive: st === 'suspended',
                                  reason: 'optional',
                                  confirmLabel: ACTION_LABEL[st],
                                },
                                (reason) => setStatus.mutateAsync({ id: s._id, status: st, reason }),
                              )
                            }
                          >
                            {ACTION_LABEL[st]}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.data.pagination} page={page} onPageChange={setPage} />}
      {confirm.dialog}
    </>
  )
}
