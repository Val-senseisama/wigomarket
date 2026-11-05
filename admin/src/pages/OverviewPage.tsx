import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { formatCount, formatNaira, humanize } from '@/lib/format'
import type { OverviewResponse, StatusCount } from '@/types/api'

const total = (rows: StatusCount[]) => rows.reduce((sum, r) => sum + r.count, 0)
const countOf = (rows: StatusCount[], status: string) => rows.find((r) => r._id === status)?.count ?? 0

function QueueLink({ to, label, count }: { to: string; label: string; count: number }) {
  return (
    <Link
      to={to}
      className="flex items-center justify-between gap-4 rounded-lg border bg-card p-4 transition-colors hover:bg-muted/50"
    >
      <div>
        <div className="text-sm text-muted-foreground">{label}</div>
        <div className={count > 0 ? 'text-2xl font-semibold tabular-nums' : 'text-2xl font-semibold text-muted-foreground tabular-nums'}>
          {formatCount(count)}
        </div>
      </div>
      <ChevronRight className="size-4 text-muted-foreground" />
    </Link>
  )
}

function StatCard({ title, value, hint }: { title: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {hint && <CardContent className="text-sm text-muted-foreground">{hint}</CardContent>}
    </Card>
  )
}

function Breakdown({ title, rows }: { title: string; rows: StatusCount[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{formatCount(total(rows))} total</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="grid gap-2">
            {[...rows]
              .sort((a, b) => b.count - a.count)
              .map((r) => (
                <li key={r._id ?? 'unknown'} className="flex items-center justify-between text-sm">
                  <Badge variant="secondary">{humanize(r._id)}</Badge>
                  <span className="tabular-nums">{formatCount(r.count)}</span>
                </li>
              ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export default function OverviewPage() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'overview'],
    queryFn: () => api<OverviewResponse>('/api/admin/overview').then((r) => r.data),
  })

  if (isPending) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-32" />
        ))}
      </div>
    )
  }

  if (error) {
    return <p className="text-sm text-destructive">Couldn't load the overview: {error.message}</p>
  }

  const { users, stores, orders, dispatchProfiles, withdrawals } = data

  return (
    <div className="grid gap-6">
      <section className="grid gap-3">
        <h2 className="text-sm font-medium text-muted-foreground">Needs attention</h2>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <QueueLink to="/stores?status=pending" label="Stores awaiting approval" count={countOf(stores.byStatus, 'pending')} />
          <QueueLink to="/dispatch?status=pending" label="Riders awaiting review" count={countOf(dispatchProfiles.byStatus, 'pending')} />
          <QueueLink to="/withdrawals" label="Withdrawals awaiting decision" count={withdrawals.pending} />
          <QueueLink to="/orders?category=pending" label="Orders not yet confirmed" count={countOf(orders.byStatus, 'pending')} />
        </div>
      </section>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Users" value={formatCount(total(users.byStatus))} />
        <StatCard title="Stores" value={formatCount(total(stores.byStatus))} />
        <StatCard
          title="Orders today"
          value={formatCount(orders.today)}
          hint={`${formatCount(total(orders.byStatus))} all time`}
        />
        <StatCard
          title="Withdrawals pending"
          value={formatNaira(withdrawals.pendingAmount)}
          hint={`${formatCount(withdrawals.inTransit)} payouts in transit (${formatNaira(withdrawals.inTransitAmount)})`}
        />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Breakdown title="Orders by status" rows={orders.byStatus} />
        <Breakdown title="Users by role" rows={users.byRole} />
        <Breakdown title="Users by status" rows={users.byStatus} />
        <Breakdown title="Stores by status" rows={stores.byStatus} />
        <Breakdown title="Dispatch profiles by status" rows={dispatchProfiles.byStatus} />
      </div>
    </div>
  )
}
