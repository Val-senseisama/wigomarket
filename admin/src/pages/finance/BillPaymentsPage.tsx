import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDateTime, formatMoney, humanize, personName, refId } from '@/lib/format'
import { qs } from '@/lib/query'
import type { BillPayment, Pagination } from '@/types/admin'

interface ListResponse {
  payments: BillPayment[]
  pagination: Pagination
  filters: { statuses: string[]; serviceTypes: string[] }
}

export default function BillPaymentsPage() {
  const { get, set, page, setPage } = useListParams()
  const filters = { status: get('status'), serviceType: get('serviceType'), search: get('search'), page }

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'bill-payments', filters],
    queryFn: () => api<{ data: ListResponse }>(`/api/admin/bill-payments${qs({ ...filters, limit: 25 })}`).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
  const rows = data?.payments ?? []

  return (
    <>
      <PageHeader title="Bill payments" description="Airtime, data, electricity and TV paid from wallets. PINs and meter tokens are not shown." />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Name, email or phone" />
        <FilterSelect label="Service" value={filters.serviceType} onChange={(v) => set('serviceType', v)} options={data?.filters.serviceTypes ?? []} allLabel="All services" />
        <FilterSelect label="Status" value={filters.status} onChange={(v) => set('status', v)} options={data?.filters.statuses ?? []} allLabel="All statuses" />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Paid by</TableHead>
              <TableHead>Service</TableHead>
              <TableHead>Recipient</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Reference</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={7} isPending={isPending} error={error} isEmpty={rows.length === 0} emptyText="No bill payments match." />
            {rows.map((b) => {
              const uid = refId(b.user)
              return (
                <TableRow key={b._id}>
                  <TableCell className="whitespace-nowrap">{formatDateTime(b.createdAt)}</TableCell>
                  <TableCell>
                    {uid ? (
                      <Link className="underline-offset-4 hover:underline" to={`/users/${uid}`}>
                        {personName(b.user)}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    {humanize(b.serviceType)}
                    <div className="text-xs text-muted-foreground">{b.serviceProvider}</div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{b.recipient}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(b.amount)}</TableCell>
                  <TableCell>
                    <StatusBadge status={b.status} />
                  </TableCell>
                  <TableCell>
                    <Link className="font-mono text-xs underline-offset-4 hover:underline" to={`/ledger?search=${encodeURIComponent(b.transactionRef)}`}>
                      {b.requestId}
                    </Link>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.pagination} page={page} onPageChange={setPage} />}
    </>
  )
}
