import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { DetailItem, DetailList } from '@/components/common/Detail'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { api } from '@/lib/api'
import { formatCount, formatDateTime, humanize, personName, refId } from '@/lib/format'
import { STORE_STATUSES, type PersonRef, type StoreDetail, type StoreStatus } from '@/types/admin'

const ACTION_LABEL: Record<StoreStatus, string> = { active: 'Activate', pending: 'Mark pending', suspended: 'Suspend' }

function addressText(address: unknown) {
  if (!address) return '—'
  if (typeof address === 'string') return address
  if (typeof address === 'object') {
    const a = address as Record<string, unknown>
    return (a.formattedAddress as string) || Object.values(a).filter((v) => typeof v === 'string').join(', ') || '—'
  }
  return '—'
}

export default function StoreDetailPage() {
  const { id = '' } = useParams()
  const confirm = useConfirm()
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'stores', id],
    queryFn: () => api<{ data: StoreDetail }>(`/api/admin/stores/${id}`).then((r) => r.data),
  })

  const setStatus = useAdminMutation({
    mutationFn: (v: { status: StoreStatus; reason: string }) =>
      api(`/api/admin/stores/${id}/status`, { method: 'PUT', body: { status: v.status, reason: v.reason || undefined } }),
    invalidate: [['admin', 'stores'], ['admin', 'overview']],
  })

  if (isPending) return <Skeleton className="h-96" />
  if (error) return <p className="text-sm text-destructive">{errorMessage(error)}</p>

  const { store, products, orders } = data
  const owner = store.owner as PersonRef | null
  const ownerId = refId(owner)
  const nin = store.ownerNIN
  const ninIsLink = typeof nin === 'string' && /^https?:\/\//.test(nin)

  return (
    <>
      <Button variant="ghost" size="sm" asChild className="mb-2 -ml-2">
        <Link to="/stores">
          <ArrowLeft />
          Stores
        </Link>
      </Button>
      <PageHeader
        title={store.name}
        description={[store.city, store.state].filter(Boolean).join(', ') || undefined}
        actions={
          <>
            <StatusBadge status={store.status} />
            {STORE_STATUSES.filter((s) => s !== store.status).map((s) => (
              <Button
                key={s}
                size="sm"
                variant={s === 'suspended' ? 'destructive' : 'outline'}
                onClick={() =>
                  confirm.ask(
                    {
                      title: `${ACTION_LABEL[s]} ${store.name}?`,
                      description:
                        s === 'suspended'
                          ? 'A suspended store and its products disappear from every public listing.'
                          : `The store will be ${humanize(s).toLowerCase()}.`,
                      destructive: s === 'suspended',
                      reason: 'optional',
                      confirmLabel: ACTION_LABEL[s],
                    },
                    (reason) => setStatus.mutateAsync({ status: s, reason }),
                  )
                }
              >
                {ACTION_LABEL[s]}
              </Button>
            ))}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Store</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            {store.image && <img src={store.image} alt="" className="h-32 w-32 rounded-lg object-cover" />}
            <DetailList>
              <DetailItem label="Owner">
                {ownerId ? (
                  <Link className="underline underline-offset-4" to={`/users/${ownerId}`}>
                    {personName(owner)}
                  </Link>
                ) : (
                  '—'
                )}
              </DetailItem>
              <DetailItem label="Store email">{store.email}</DetailItem>
              <DetailItem label="Store phone">{store.mobile}</DetailItem>
              <DetailItem label="Address">{addressText(store.address)}</DetailItem>
              <DetailItem label="Business type">{humanize(store.businessType)}</DetailItem>
              <DetailItem label="Description">{store.description}</DetailItem>
              <DetailItem label="Visibility">{store.isVisible === false ? 'Hidden by seller' : 'Visible'}</DetailItem>
              <DetailItem label="Rating">{store.rating ? store.rating.toFixed(1) : '—'}</DetailItem>
              <DetailItem label="Owner NIN">
                {ninIsLink ? (
                  <a href={nin} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">
                    View document <ExternalLink className="size-3" />
                  </a>
                ) : (
                  (nin ?? '—')
                )}
              </DetailItem>
              <DetailItem label="Payout account">
                {store.bankDetails?.accountNumber
                  ? [store.bankDetails.accountName, store.bankDetails.bankName, store.bankDetails.accountNumber].filter(Boolean).join(' · ')
                  : '—'}
              </DetailItem>
              <DetailItem label="Created">{formatDateTime(store.createdAt)}</DetailItem>
            </DetailList>
          </CardContent>
        </Card>

        <div className="grid content-start gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Orders</CardTitle>
              <CardDescription>{formatCount(orders.total)} containing this store's items</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <ul className="grid gap-2 text-sm">
                {orders.byStatus.map((s) => (
                  <li key={s._id} className="flex items-center justify-between">
                    <StatusBadge status={s._id} />
                    <span className="tabular-nums">{formatCount(s.count)}</span>
                  </li>
                ))}
              </ul>
              <Button variant="outline" size="sm" asChild>
                <Link to={`/orders?store=${store._id}`}>View orders</Link>
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Products</CardTitle>
              <CardDescription>{formatCount(products.total)} listed</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="grid gap-2 text-sm">
                {products.byStatus.map((s) => (
                  <li key={s._id} className="flex items-center justify-between">
                    <span>{humanize(s._id)}</span>
                    <span className="tabular-nums">{formatCount(s.count)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
      {confirm.dialog}
    </>
  )
}
