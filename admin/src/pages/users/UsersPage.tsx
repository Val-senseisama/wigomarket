import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { FilterBar, FilterSelect, SearchInput } from '@/components/common/Filters'
import { PageHeader } from '@/components/common/PageHeader'
import { PaginationBar } from '@/components/common/PaginationBar'
import { StatusBadge } from '@/components/common/StatusBadge'
import { TableState } from '@/components/common/TableState'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useListParams } from '@/hooks/useListParams'
import { api } from '@/lib/api'
import { formatDate, humanize, personName } from '@/lib/format'
import { qs } from '@/lib/query'
import { ROLES, USER_FILTER_STATUSES, type AdminUser, type Paged } from '@/types/admin'

export default function UsersPage() {
  const navigate = useNavigate()
  const { get, set, page, setPage } = useListParams()
  const filters = { search: get('search'), role: get('role'), status: get('status'), page }

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'users', filters],
    queryFn: () => api<Paged<'users', AdminUser>>(`/api/admin/users${qs({ ...filters, limit: 20 })}`),
    placeholderData: keepPreviousData,
  })
  const users = data?.data.users ?? []

  return (
    <>
      <PageHeader title="Users" description="Every account on the marketplace." />
      <FilterBar>
        <SearchInput value={filters.search} onChange={(v) => set('search', v)} placeholder="Name, email or phone" />
        <FilterSelect label="Role" value={filters.role} onChange={(v) => set('role', v)} options={ROLES} allLabel="All roles" />
        <FilterSelect
          label="Status"
          value={filters.status}
          onChange={(v) => set('status', v)}
          options={USER_FILTER_STATUSES}
          allLabel="All statuses"
        />
      </FilterBar>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Roles</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Joined</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={6} isPending={isPending} error={error} isEmpty={users.length === 0} emptyText="No users match these filters." />
            {users.map((u) => (
              <TableRow key={u._id} className="cursor-pointer" onClick={() => navigate(`/users/${u._id}`)}>
                <TableCell className="font-medium">{personName({ ...u, email: undefined })}</TableCell>
                <TableCell>{u.email}</TableCell>
                <TableCell>{u.mobile || '—'}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {u.role?.map((r) => (
                      <Badge key={r} variant={r === 'admin' ? 'default' : 'outline'}>
                        {humanize(r)}
                      </Badge>
                    ))}
                  </div>
                </TableCell>
                <TableCell>
                  <StatusBadge status={u.status} />
                </TableCell>
                <TableCell>{formatDate(u.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && <PaginationBar {...data.data.pagination} page={page} onPageChange={setPage} />}
    </>
  )
}
