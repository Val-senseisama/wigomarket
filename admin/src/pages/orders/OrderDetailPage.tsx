import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Check, Circle } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { DetailItem, DetailList } from '@/components/common/Detail'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { api } from '@/lib/api'
import { formatDateTime, formatMoney, humanize } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { OrderDetail, OrderStatus } from '@/types/admin'

export default function OrderDetailPage() {
  const { id = '' } = useParams()
  const confirm = useConfirm()
  const [message, setMessage] = useState('')

  const { data: order, isPending, error } = useQuery({
    queryKey: ['admin', 'orders', id],
    queryFn: () => api<{ data: OrderDetail }>(`/api/admin/orders/${id}`).then((r) => r.data),
  })

  const updateStatus = useAdminMutation({
    mutationFn: (v: { status: OrderStatus; reason: string }) =>
      api(`/api/order/${id}/status`, { method: 'PUT', body: { status: v.status, reason: v.reason || undefined } }),
    invalidate: [['admin', 'orders'], ['admin', 'overview']],
    success: 'Order status updated',
  })
  const contact = useAdminMutation({
    mutationFn: (text: string) => api(`/api/admin/orders/${id}/contact`, { method: 'POST', body: { message: text } }),
    success: 'Message sent to the buyer',
    onSuccess: () => setMessage(''),
  })

  if (isPending) return <Skeleton className="h-96" />
  if (error) return <p className="text-sm text-destructive">{errorMessage(error)}</p>

  const { summary } = order
  const money = (n: number) => formatMoney(n, summary.currency)

  return (
    <>
      <Button variant="ghost" size="sm" asChild className="mb-2 -ml-2">
        <Link to="/orders">
          <ArrowLeft />
          Orders
        </Link>
      </Button>
      <PageHeader
        title={`Order ${order.orderNumber}`}
        description={`Placed ${formatDateTime(order.orderDate)}`}
        actions={<StatusBadge status={order.status} label={order.statusLabel} />}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="grid gap-4 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead className="text-right">Unit</TableHead>
                    <TableHead className="text-right">Subtotal</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {order.items.map((item, i) => (
                    <TableRow key={`${item.productId}-${i}`}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          {item.image ? (
                            <img src={item.image} alt="" className="size-10 rounded-md object-cover" />
                          ) : (
                            <div className="size-10 rounded-md bg-muted" />
                          )}
                          {item.title}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{item.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(item.unitPrice)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(item.subtotal)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <DetailList className="mt-4 sm:grid-cols-[1fr_auto] [&_dd]:text-right [&_dd]:tabular-nums">
                <DetailItem label="Items total">{money(summary.itemsTotal)}</DetailItem>
                <DetailItem label="Delivery fee">{money(summary.deliveryFee)}</DetailItem>
                <DetailItem label="Total charged">
                  <span className="font-semibold">{money(summary.total)}</span>
                </DetailItem>
              </DetailList>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="grid gap-3">
                {order.timeline.map((step) => (
                  <li key={step.status} className="flex items-start gap-3 text-sm">
                    {step.completed ? (
                      <Check className={cn('mt-0.5 size-4', step.status === 'cancelled' ? 'text-destructive' : 'text-emerald-600')} />
                    ) : (
                      <Circle className="mt-0.5 size-4 text-muted-foreground" />
                    )}
                    <div>
                      <div className={cn(!step.completed && 'text-muted-foreground')}>{step.label}</div>
                      {step.at && <div className="text-xs text-muted-foreground">{formatDateTime(step.at)}</div>}
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Admin override</CardTitle>
              <CardDescription>Move the order to any status the state machine allows. Cancelling restores stock.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {order.allowedActions.length === 0 && <p className="text-sm text-muted-foreground">No transitions available.</p>}
              {order.allowedActions.map((a) => (
                <Button
                  key={a.status}
                  size="sm"
                  variant={a.status === 'cancelled' ? 'destructive' : 'outline'}
                  onClick={() =>
                    confirm.ask(
                      {
                        title: `Move ${order.orderNumber} to “${a.label}”?`,
                        description: 'This is recorded in the audit log.',
                        destructive: a.status === 'cancelled',
                        reason: a.status === 'cancelled' ? 'required' : 'optional',
                        confirmLabel: a.label,
                      },
                      (reason) => updateStatus.mutateAsync({ status: a.status, reason }),
                    )
                  }
                >
                  {a.label}
                </Button>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Buyer</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <DetailList className="sm:grid-cols-[6rem_1fr]">
                <DetailItem label="Name">
                  {order.buyer.id ? (
                    <Link className="underline-offset-4 hover:underline" to={`/users/${order.buyer.id}`}>
                      {order.buyer.name || 'View user'}
                    </Link>
                  ) : (
                    order.buyer.name
                  )}
                </DetailItem>
                <DetailItem label="Email">{order.buyer.email}</DetailItem>
                <DetailItem label="Phone">{order.buyer.mobile}</DetailItem>
                {order.buyerNote && <DetailItem label="Note">{order.buyerNote}</DetailItem>}
              </DetailList>
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (message.trim()) contact.mutate(message.trim())
                }}
              >
                <Textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Message the buyer (sent as an in-app notification)"
                  rows={3}
                />
                <Button type="submit" size="sm" disabled={!message.trim() || contact.isPending}>
                  {contact.isPending ? 'Sending…' : 'Send message'}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Delivery</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList className="sm:grid-cols-[6rem_1fr]">
                <DetailItem label="Type">{order.delivery.type}</DetailItem>
                <DetailItem label="Address">{order.delivery.address}</DetailItem>
                <DetailItem label="Status">{humanize(order.delivery.deliveryStatus)}</DetailItem>
                <DetailItem label="ETA">{formatDateTime(order.delivery.estimatedDeliveryTime)}</DetailItem>
                <DetailItem label="Rider">
                  {order.delivery.rider
                    ? `${order.delivery.rider.name ?? 'Unnamed'}${order.delivery.rider.mobile ? ` · ${order.delivery.rider.mobile}` : ''}`
                    : '—'}
                </DetailItem>
              </DetailList>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Payment</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList className="sm:grid-cols-[6rem_1fr]">
                <DetailItem label="Method">{humanize(order.payment.method)}</DetailItem>
                <DetailItem label="Status">
                  <StatusBadge status={order.payment.status} />
                </DetailItem>
                <DetailItem label="Payout">{humanize(order.payment.payoutStatus)}</DetailItem>
                <DetailItem label="Ledger">
                  <Link className="underline underline-offset-4" to={`/ledger?orderId=${order.id}`}>
                    Transactions
                  </Link>
                </DetailItem>
                <DetailItem label="Txn ID">
                  {order.payment.transactionId ? <code className="text-xs">{order.payment.transactionId}</code> : '—'}
                </DetailItem>
              </DetailList>
            </CardContent>
          </Card>
        </div>
      </div>
      {confirm.dialog}
    </>
  )
}
