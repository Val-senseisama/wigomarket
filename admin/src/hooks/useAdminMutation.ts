import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'

interface Options<TVars, TData> {
  mutationFn: (vars: TVars) => Promise<TData>
  /** Query keys (prefixes) to refetch on success. */
  invalidate?: QueryKey[]
  /** Toast text on success; the backend's `message` is used when omitted. */
  success?: string | ((data: TData) => string)
  onSuccess?: (data: TData) => void
}

export function errorMessage(err: unknown) {
  if (err instanceof ApiError) {
    return err.requestId ? `${err.message} (ref ${err.requestId})` : err.message
  }
  return err instanceof Error ? err.message : 'Something went wrong'
}

/** useMutation with toasts and cache invalidation wired in. */
export function useAdminMutation<TVars = void, TData = { message?: string }>({
  mutationFn,
  invalidate = [],
  success,
  onSuccess,
}: Options<TVars, TData>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: async (data) => {
      const text =
        typeof success === 'function'
          ? success(data)
          : (success ??
            (data && typeof data === 'object' && 'message' in data ? String(data.message) : 'Saved'))
      toast.success(text)
      await Promise.all(invalidate.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
      onSuccess?.(data)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
}
