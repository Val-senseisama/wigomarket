import { useState } from 'react'
import { ConfirmDialog, type ConfirmOptions } from '@/components/common/ConfirmDialog'

/** State helper: `confirm.ask(options, action)` opens the dialog for that action. */
export function useConfirm() {
  const [state, setState] = useState<{
    options: ConfirmOptions
    action: (reason: string) => Promise<unknown> | void
  } | null>(null)
  const [open, setOpen] = useState(false)

  return {
    ask(options: ConfirmOptions, action: (reason: string) => Promise<unknown> | void) {
      setState({ options, action })
      setOpen(true)
    },
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        options={state?.options ?? null}
        onConfirm={(reason) => state?.action(reason)}
      />
    ),
  }
}
