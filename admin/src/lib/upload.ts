import { api } from './api'

interface Signature {
  timestamp: number
  signature: string
  cloudName: string
  apiKey: string
  folder?: string
}

/** Signed direct upload to Cloudinary (POST /api/upload/signature); returns the secure URL. */
export async function uploadImage(file: File, folder: string): Promise<string> {
  const sig = await api<Signature>('/api/upload/signature', { method: 'POST', body: { folder } })
  const form = new FormData()
  form.append('file', file)
  form.append('api_key', sig.apiKey)
  form.append('timestamp', String(sig.timestamp))
  form.append('signature', sig.signature)
  if (sig.folder) form.append('folder', sig.folder)

  const res = await fetch(`https://api.cloudinary.com/v1_1/${sig.cloudName}/image/upload`, { method: 'POST', body: form })
  const data = (await res.json().catch(() => null)) as { secure_url?: string; error?: { message?: string } } | null
  if (!res.ok || !data?.secure_url) throw new Error(data?.error?.message || `Upload failed (${res.status})`)
  return data.secure_url
}
