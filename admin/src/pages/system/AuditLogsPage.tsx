import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { DetailItem, DetailList, JsonBlock } from '@/components/common/Detail'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatCount, formatDateTime } from '@/lib/format'
import { qs } from '@/lib/query'
import type { AuditLog, Paged } from '@/types/admin'
import type { StatusCount } from '@/types/api'

const RESOURCE_TYPES = [
  'order',
  'product',
  'category',
  'store',
  'user',
  'wallet',
  'payment',
  'transaction',
  'dispatch',
  'rating',
  'wishlist',
  'system',
]

interface Summary {
  byAction: StatusCount[]
  byStatus: StatusCount[]
  byResource: StatusCount[]
}

function SummaryCard({ onAction }: { onAction: (action: string) => void }) {
  const { data } = useQuery({
    queryKey: ['admin', 'audit-logs', 'summary'],
    queryFn: () => api<{ data: Summary }>('/api/admin/audit-logs/summary').then((r) => r.data),
  })
  if (!data || data.byAction.length === 0) return null
  const failed = data.byStatus.find((s) => s._id === 'failed')?.count ?? 0
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">
          Last 30 days{failed > 0 && <span className="ml-2 text-sm font-normal text-destructive">{formatCount(failed)} failed</span>}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-1.5">
        {data.byAction.map((a) => (
          <button key={a._id ?? 'unknown'} type="button" onClick={() => a._id && onAction(a._id)}>
            <Badge variant="outline" className="cursor-pointer gap-1.5 hover:bg-muted">
              {a._id} <span className="text-muted-foreground tabular-nums">{formatCount(a.count)}</span>
            </Badge>
          </button>
        ))}
      </CardContent>
    </Card>
  )
}

export default function AuditLogsPage() {
  const { get, set, page, setPage } = useListParams()
  const from = get('from')
  const to = get('to')
  const filters = {
    action: get('action'),
    resourceType: get('resourceType'),
    status: get('status'),
    requestId: get('requestId'),
    // Bare YYYY-MM-DD: the API treats these as whole Africa/Lagos days.
    startDate: from,
    endDate: to,
    page,
  }
  const selectedId = get('log')

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'audit-logs', filters],
    queryFn: () => api<Paged<'logs', AuditLog>>(`/api/admin/audit-logs${qs({ ...filters, limit: 50 })}`),
    placeholderData: keepPreviousData,
  })
  const logs = data?.data.logs ?? []
  const selected = logs.find((l) => l._id === selectedId) ?? null

  return (
    <>
      <PageHeader title="Audit log" description="Who changed what. Entries are kept for 90 days." />
      <SummaryCard onAction={(a) => set('action', a)} />
      <FilterBar>
        <SearchInput value={filters.action} onChange={(v) => set('action', v)} placeholder="Action, e.g. admin.store" />
        <FilterSelect label="Resource" value={filters.resourceType} onChange={(v) => set('resourceType', v)} options={RESOURCE_TYPES} allLabel="All resources" />
        <FilterSelect label="Result" value={filters.status} onChange={(v) => set('status', v)} options={['success', 'failed']} allLabel="Any result" />
        <SearchInput value={filters.requestId} onChange={(v) => set('requestId', v)} placeholder="Request ID" />
        <Input type="date" aria-label="From" className="w-40" value={from} onChange={(e) => set('from', e.target.value)} />
        <Input type="date" aria-label="To" className="w-40" value={to} onChange={(e) => set('to', e.target.value)} />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Actor</TableHead>
              <TableHead>Resource</TableHead>
              <TableHead>Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={5} isPending={isPending} error={error} isEmpty={logs.length === 0} emptyText="No audit entries match these filters." />
            {logs.map((l) => (
              <TableRow key={l._id} className="cursor-pointer" onClick={() => set('log', l._id, { resetPage: false })}>
                <TableCell className="whitespace-nowrap">{formatDateTime(l.createdAt)}</TableCell>
                <TableCell>
                  <code className="text-xs">{l.action}</code>
                </TableCell>
                <TableCell>
                  {l.actor?.email ?? 'System'}
                  {l.actor?.role && <span className="text-muted-foreground"> · {l.actor.role}</span>}
                </TableCell>
                <TableCell>
                  {l.resource?.type}
                  {l.resource?.displayName && <span className="text-muted-foreground"> · {l.resource.displayName}</span>}
                </TableCell>
                <TableCell>
                  <StatusBadge status={l.status} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selected} onOpenChange={(open) => !open && set('log', null, { resetPage: false })}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="font-mono text-base">{selected.action}</SheetTitle>
                <SheetDescription>{formatDateTime(selected.createdAt)}</SheetDescription>
              </SheetHeader>
              <div className="grid gap-6 px-4 pb-6">
                <DetailList className="sm:grid-cols-[7rem_1fr]">
                  <DetailItem label="Result">
                    <StatusBadge status={selected.status} />
                  </DetailItem>
                  <DetailItem label="Actor">{selected.actor?.email ?? 'System'}</DetailItem>
                  <DetailItem label="Role">{selected.actor?.role}</DetailItem>
                  <DetailItem label="IP">{selected.actor?.ip}</DetailItem>
                  <DetailItem label="Resource">
                    {selected.resource?.type} {selected.resource?.displayName && `· ${selected.resource.displayName}`}
                  </DetailItem>
                  <DetailItem label="Resource ID">
                    {selected.resource?.id ? <code className="text-xs">{selected.resource.id}</code> : '—'}
                  </DetailItem>
                  <DetailItem label="Request ID">
                    {selected.requestId ? <code className="text-xs">{selected.requestId}</code> : '—'}
                  </DetailItem>
                </DetailList>
                <section className="grid gap-2">
                  <h3 className="font-medium">Before</h3>
                  <JsonBlock value={selected.changes?.before} />
                  <h3 className="font-medium">After</h3>
                  <JsonBlock value={selected.changes?.after} />
                  <h3 className="font-medium">Metadata</h3>
                  <JsonBlock value={selected.metadata} />
                </section>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}
