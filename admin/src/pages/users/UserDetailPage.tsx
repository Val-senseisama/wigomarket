import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useConfirm } from '@/hooks/useConfirm'
import { DetailItem, DetailList } from '@/components/common/Detail'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/auth/AuthProvider'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { api } from '@/lib/api'
import { formatDateTime, formatMoney, humanize, personName } from '@/lib/format'
import { ROLES, USER_STATUSES, type Role, type UserDetail, type UserStatus } from '@/types/admin'

export default function UserDetailPage() {
  const { id = '' } = useParams()
  const { user: me } = useAuth()
  const confirm = useConfirm()

  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'users', id],
    queryFn: () => api<{ data: UserDetail }>(`/api/admin/users/${id}`).then((r) => r.data),
  })

  // Unsaved role edits; null means "show what the server has".
  const [draftRoles, setDraftRoles] = useState<Role[] | null>(null)

  const invalidate = [['admin', 'users']]
  const saveRoles = useAdminMutation({
    mutationFn: (next: Role[]) => api(`/api/admin/users/${id}/roles`, { method: 'PUT', body: { roles: next } }),
    invalidate,
    onSuccess: () => setDraftRoles(null),
  })
  const setStatus = useAdminMutation({
    mutationFn: (vars: { status: UserStatus; reason: string }) =>
      api(`/api/admin/users/${id}/status`, { method: 'PUT', body: { status: vars.status, reason: vars.reason || undefined } }),
    invalidate,
  })

  if (isPending) return <Skeleton className="h-96" />
  if (error) return <p className="text-sm text-destructive">{errorMessage(error)}</p>

  const { user, wallet } = data
  const roles = draftRoles ?? user.role ?? []
  const isSelf = me?._id === user._id
  const rolesChanged = [...roles].sort().join() !== [...(user.role ?? [])].sort().join()

  return (
    <>
      <Button variant="ghost" size="sm" asChild className="mb-2 -ml-2">
        <Link to="/users">
          <ArrowLeft />
          Users
        </Link>
      </Button>
      <PageHeader
        title={personName({ ...user, email: undefined }) === '—' ? user.email : personName({ ...user, email: undefined })}
        description={user.email}
        actions={<StatusBadge status={user.status} />}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList>
              <DetailItem label="Email">{user.email}</DetailItem>
              <DetailItem label="Phone">{user.mobile || '—'}</DetailItem>
              <DetailItem label="Active role">{humanize(user.activeRole)}</DetailItem>
              <DetailItem label="Joined">{formatDateTime(user.createdAt)}</DetailItem>
              <DetailItem label="User ID">
                <code className="text-xs">{user._id}</code>
              </DetailItem>
            </DetailList>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Account status</CardTitle>
            <CardDescription>Blocking signs the user out of every action until reactivated.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {USER_STATUSES.filter((s) => s !== user.status).map((s) => (
              <Button
                key={s}
                variant={s === 'blocked' ? 'destructive' : 'outline'}
                disabled={isSelf}
                onClick={() =>
                  confirm.ask(
                    {
                      title: `Set status to ${humanize(s)}?`,
                      description: `${user.email} will be ${s}.`,
                      destructive: s === 'blocked',
                      reason: 'optional',
                      confirmLabel: `Set ${humanize(s)}`,
                    },
                    (reason) => setStatus.mutateAsync({ status: s, reason }),
                  )
                }
              >
                {s === 'blocked' ? 'Block' : s === 'active' ? 'Activate' : 'Mark pending'}
              </Button>
            ))}
            {isSelf && <p className="w-full text-sm text-muted-foreground">You can't change your own status.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Roles</CardTitle>
            <CardDescription>At least one role is required.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {ROLES.map((r) => {
              const lockedAdmin = isSelf && r === 'admin'
              return (
                <div key={r} className="flex items-center gap-2">
                  <Checkbox
                    id={`role-${r}`}
                    checked={roles.includes(r)}
                    disabled={lockedAdmin}
                    onCheckedChange={(checked) =>
                      setDraftRoles(checked ? [...roles, r] : roles.filter((x) => x !== r))
                    }
                  />
                  <Label htmlFor={`role-${r}`}>
                    {humanize(r)}
                    {lockedAdmin && <span className="text-muted-foreground"> (can't remove your own)</span>}
                  </Label>
                </div>
              )
            })}
            <div>
              <Button
                disabled={!rolesChanged || roles.length === 0 || saveRoles.isPending}
                onClick={() => saveRoles.mutate(roles)}
              >
                {saveRoles.isPending ? 'Saving…' : 'Save roles'}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Linked accounts</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList>
              <DetailItem label="Store">
                {user.store ? (
                  <Link className="flex items-center gap-2 underline-offset-4 hover:underline" to={`/stores/${user.store._id}`}>
                    {user.store.name} <StatusBadge status={user.store.status} />
                  </Link>
                ) : (
                  '—'
                )}
              </DetailItem>
              <DetailItem label="Dispatch profile">
                {user.dispatchProfile ? (
                  <Link className="underline underline-offset-4" to={`/dispatch?profile=${user.dispatchProfile._id}`}>
                    <StatusBadge status={user.dispatchProfile.status} />
                  </Link>
                ) : (
                  '—'
                )}
              </DetailItem>
              <DetailItem label="Orders">
                <Link className="underline underline-offset-4" to={`/orders?buyer=${user._id}`}>
                  Orders placed
                </Link>
              </DetailItem>
              <DetailItem label="Ledger">
                <Link className="underline underline-offset-4" to={`/ledger?userId=${user._id}`}>
                  Transactions
                </Link>
              </DetailItem>
              <DetailItem label="Wallet">
                {wallet ? (
                  <span className="flex items-center gap-2">
                    {formatMoney(wallet.balance, wallet.currency)} <StatusBadge status={wallet.status} />
                  </span>
                ) : (
                  '—'
                )}
              </DetailItem>
            </DetailList>
          </CardContent>
        </Card>
      </div>
      {confirm.dialog}
    </>
  )
}
