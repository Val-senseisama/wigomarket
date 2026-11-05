import { Skeleton } from '@/components/ui/skeleton'
import { TableCell, TableRow } from '@/components/ui/table'
import { errorMessage } from '@/hooks/useAdminMutation'

/** Loading / error / empty rows for a table body. Returns null when there is data. */
export function TableState({
  colSpan,
  isPending,
  error,
  isEmpty,
  emptyText = 'Nothing here yet.',
}: {
  colSpan: number
  isPending: boolean
  error: unknown
  isEmpty: boolean
  emptyText?: string
}) {
  if (isPending) {
    return (
      <>
        {Array.from({ length: 5 }, (_, i) => (
          <TableRow key={i}>
            <TableCell colSpan={colSpan}>
              <Skeleton className="h-5 w-full" />
            </TableCell>
          </TableRow>
        ))}
      </>
    )
  }
  if (error) {
    return (
      <TableRow>
        <TableCell colSpan={colSpan} className="py-8 text-center text-destructive">
          {errorMessage(error)}
        </TableCell>
      </TableRow>
    )
  }
  if (isEmpty) {
    return (
      <TableRow>
        <TableCell colSpan={colSpan} className="py-8 text-center text-muted-foreground">
          {emptyText}
        </TableCell>
      </TableRow>
    )
  }
  return null
}
