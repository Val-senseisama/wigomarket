import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { JsonBlock } from '@/components/common/Detail'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { qs } from '@/lib/query'
import type { AppLog, Paged } from '@/types/admin'

const LEVELS = [
  { value: 'error', label: 'Errors only' },
  { value: 'warn', label: 'Warnings and up' },
  { value: 'http', label: 'HTTP and up' },
  { value: 'debug', label: 'Everything' },
]

const LEVEL_STATUS: Record<string, string> = { error: 'failed', warn: 'pending', info: 'in_progress', http: 'closed', debug: 'closed' }

export default function AppLogsPage() {
  const { get, set, page, setPage } = useListParams()
  const filters = { level: get('level') || 'info', search: get('search'), requestId: get('requestId'), page }
  const selectedId = get('entry')

  const { data, isPending, isFetching, error, refetch } = useQuery({
    queryKey: ['admin', 'app-logs', filters],
    queryFn: () => api<Paged<'logs', AppLog>>(`/api/admin/app-logs${qs({ ...filters, limit: 100 })}`),
    placeholderData: keepPreviousData,
  })
  const logs = data?.data.logs ?? []
  const selected = logs.find((l) => l._id === selectedId) ?? null

  return (
    <>
      <PageHeader
        title="App logs"
        description="Server logs from the MongoDB transport, kept for 30 days."
        actions={
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={isFetching ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        }
      />
      <FilterBar>
        <FilterSelect
          label="Level"
          value={filters.level === 'info' ? '' : filters.level}
          onChange={(v) => set('level', v)}
          options={LEVELS}
          allLabel="Info and up"
        />
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Message contains…" />
        <SearchInput value={filters.requestId} onChange={(v) => set('requestId', v)} placeholder="Request ID" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-44">Time</TableHead>
              <TableHead className="w-24">Level</TableHead>
              <TableHead>Message</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={3} isPending={isPending} error={error} isEmpty={logs.length === 0} emptyText="No log entries match these filters." />
            {logs.map((l) => (
              <TableRow key={l._id} className="cursor-pointer" onClick={() => set('entry', l._id, { resetPage: false })}>
                <TableCell className="whitespace-nowrap text-xs">{formatDateTime(l.timestamp)}</TableCell>
                <TableCell>
                  <StatusBadge status={LEVEL_STATUS[l.level] ?? 'closed'} label={l.level} />
                </TableCell>
                <TableCell className="max-w-2xl truncate font-mono text-xs">{l.message}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.data.pagination} page={page} onPageChange={setPage} />}

      <Sheet open={!!selected} onOpenChange={(open) => !open && set('entry', null, { resetPage: false })}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <StatusBadge status={LEVEL_STATUS[selected.level] ?? 'closed'} label={selected.level} />
                  {formatDateTime(selected.timestamp)}
                </SheetTitle>
                <SheetDescription className="font-mono text-xs break-all whitespace-pre-wrap">{selected.message}</SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-6">
                <JsonBlock value={selected.meta} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}
