import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export interface ConfirmOptions {
  title: string
  description?: ReactNode
  confirmLabel?: string
  destructive?: boolean
  /** Show a free-text field (sent as `reason`/`note` by the caller). */
  reason?: 'optional' | 'required'
  reasonLabel?: string
}

/**
 * Confirmation dialog with an optional reason field. `onConfirm` may be async;
 * the dialog stays open (with the button disabled) until it settles, and only
 * closes on success.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  options,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  options: ConfirmOptions | null
  onConfirm: (reason: string) => Promise<unknown> | void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  if (!options) return null
  const needsReason = options.reason === 'required' && !reason.trim()

  async function handleConfirm() {
    setBusy(true)
    try {
      await onConfirm(reason.trim())
      setReason('')
      onOpenChange(false)
    } catch {
      // The caller surfaces the error (toast); keep the dialog open.
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        if (!next) setReason('')
        onOpenChange(next)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{options.title}</DialogTitle>
          {options.description && <DialogDescription>{options.description}</DialogDescription>}
        </DialogHeader>
        {options.reason && (
          <div className="grid gap-2">
            <Label htmlFor="confirm-reason">
              {options.reasonLabel ?? 'Reason'}
              {options.reason === 'optional' && <span className="text-muted-foreground"> (optional)</span>}
            </Label>
            <Textarea
              id="confirm-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
            />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={options.destructive ? 'destructive' : 'default'}
            onClick={handleConfirm}
            disabled={busy || needsReason}
          >
            {busy ? 'Working…' : (options.confirmLabel ?? 'Confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
