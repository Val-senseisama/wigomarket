import { clearSession, loadSession, saveSession } from './session'

const BASE_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '')

export class ApiError extends Error {
  status: number
  requestId?: string
  /** The response's `data` field, when an error carries details (e.g. 409 blockers). */
  data?: unknown

  constructor(status: number, message: string, requestId?: string, data?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.requestId = requestId
    this.data = data
  }
}

type Json = Record<string, unknown> | unknown[]

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: Json
  /** Skip the Authorization header and the refresh-on-401 retry. */
  anonymous?: boolean
}

/** Called when the session can't be refreshed, so the app can redirect to login. */
let onUnauthorized: (() => void) | null = null
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn
}

let refreshing: Promise<boolean> | null = null

async function refreshAccessToken(): Promise<boolean> {
  const session = loadSession()
  if (!session) return false

  // Share one in-flight refresh between concurrent 401s.
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE_URL}/api/user/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: session.refreshToken }),
      })
      if (!res.ok) return false
      const data = (await res.json()) as {
        token: string
        tokenExpiresAt: string
        refreshToken: string | null
      }
      // The refresh token rotates on every refresh; null means a concurrent
      // refresh already rotated it, so keep the one we have.
      saveSession({
        token: data.token,
        tokenExpiresAt: data.tokenExpiresAt,
        refreshToken: data.refreshToken ?? session.refreshToken,
      })
      return true
    } catch {
      return false
    } finally {
      refreshing = null
    }
  })()

  return refreshing
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const { body, anonymous, headers, ...init } = opts
  const session = anonymous ? null : loadSession()

  return fetch(`${BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await send(path, opts)

  if (res.status === 401 && !opts.anonymous) {
    if (await refreshAccessToken()) {
      res = await send(path, opts)
    }
    if (res.status === 401) {
      clearSession()
      onUnauthorized?.()
    }
  }

  const data = res.status === 204 ? null : await res.json().catch(() => null)

  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && 'message' in data && String(data.message)) ||
      `Request failed (${res.status})`
    const requestId =
      data && typeof data === 'object' && 'requestId' in data ? String(data.requestId) : undefined
    const details = data && typeof data === 'object' && 'data' in data ? (data as { data: unknown }).data : undefined
    throw new ApiError(res.status, message, requestId, details)
  }

  return data as T
}

/** Authenticated file download (e.g. a PDF report); saves it in the browser. */
export async function downloadFile(path: string, fallbackName: string) {
  const session = loadSession()
  const res = await fetch(`${BASE_URL}${path}`, {
    credentials: 'include',
    headers: session ? { Authorization: `Bearer ${session.token}` } : {},
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new ApiError(res.status, (data && typeof data === 'object' && 'message' in data && String(data.message)) || `Download failed (${res.status})`)
  }
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const name = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? fallbackName
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}
