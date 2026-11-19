import { useQuery } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { PageHeader } from '@/components/common/PageHeader'
import { TableState } from '@/components/common/TableState'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { errorMessage, useAdminMutation } from '@/hooks/useAdminMutation'
import { useConfirm } from '@/hooks/useConfirm'
import { api } from '@/lib/api'
import { formatCount } from '@/lib/format'
import { uploadImage } from '@/lib/upload'
import type { AdminCategory } from '@/types/admin'

const NONE = '__none__'

interface Draft {
  id?: string
  name: string
  image: string | null
  parent: string | null
  specSchema: string | null
}

function CategoryDialog({
  draft,
  categories,
  schemas,
  onClose,
}: {
  draft: Draft | null
  categories: AdminCategory[]
  schemas: { key: string; label: string }[]
  onClose: () => void
}) {
  const [form, setForm] = useState<Draft | null>(draft)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const save = useAdminMutation({
    mutationFn: (d: Draft) =>
      d.id
        ? api('/api/product/update-category', { method: 'PUT', body: { id: d.id, name: d.name.trim(), image: d.image, parent: d.parent, specSchema: d.specSchema } })
        : api('/api/product/create-category', {
            method: 'POST',
            body: { name: d.name.trim(), ...(d.image ? { image: d.image } : {}), ...(d.parent ? { parent: d.parent } : {}), ...(d.specSchema ? { specSchema: d.specSchema } : {}) },
          }),
    invalidate: [['admin', 'categories']],
    success: draft?.id ? 'Category updated' : 'Category created',
    onSuccess: onClose,
  })

  if (!form) return null
  // A category can't be its own parent; only top-level categories can be parents.
  const parentOptions = categories.filter((c) => c._id !== form.id && !c.parent)

  async function onFile(file: File | undefined) {
    if (!file) return
    setUploading(true)
    setUploadError(null)
    try {
      const url = await uploadImage(file, 'categories')
      setForm((f) => (f ? { ...f, image: url } : f))
    } catch (err) {
      setUploadError(errorMessage(err))
    } finally {
      setUploading(false)
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (form?.name.trim()) save.mutate(form)
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{form.id ? 'Edit category' : 'New category'}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="cat-name">Name</Label>
            <Input id="cat-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </div>
          <div className="grid gap-2">
            <Label>Parent</Label>
            <Select value={form.parent ?? NONE} onValueChange={(v) => setForm({ ...form, parent: v === NONE ? null : v })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None (top level)</SelectItem>
                {parentOptions.map((c) => (
                  <SelectItem key={c._id} value={c._id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label>Specification form</Label>
            <Select value={form.specSchema ?? NONE} onValueChange={(v) => setForm({ ...form, specSchema: v === NONE ? null : v })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None{form.parent ? ' (inherit from parent)' : ''}</SelectItem>
                {schemas.map((s) => (
                  <SelectItem key={s.key} value={s.key}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cat-image">Image</Label>
            <div className="flex items-center gap-3">
              {form.image ? <img src={form.image} alt="" className="size-14 rounded-md object-cover" /> : <div className="size-14 rounded-md bg-muted" />}
              <Input id="cat-image" type="file" accept="image/*" disabled={uploading} onChange={(e) => onFile(e.target.files?.[0])} />
              {form.image && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setForm({ ...form, image: null })}>
                  Remove
                </Button>
              )}
            </div>
            {uploading && <p className="text-xs text-muted-foreground">Uploading…</p>}
            {uploadError && <p className="text-xs text-destructive">{uploadError}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!form.name.trim() || uploading || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function CategoriesPage() {
  const confirm = useConfirm()
  const [draft, setDraft] = useState<Draft | null>(null)

  const { data: categories = [], isPending, error } = useQuery({
    queryKey: ['admin', 'categories'],
    queryFn: () => api<{ data: AdminCategory[] }>('/api/admin/categories').then((r) => r.data),
  })
  const schemas =
    useQuery({
      queryKey: ['spec-schemas'],
      queryFn: () =>
        api<{ data: { specSchemas: { key: string; label: string }[] } }>('/api/product/spec-schemas').then((r) => r.data.specSchemas),
      staleTime: Infinity,
    }).data ?? []

  const remove = useAdminMutation({
    mutationFn: (id: string) => api('/api/product/category', { method: 'DELETE', body: { id } }),
    invalidate: [['admin', 'categories']],
    success: 'Category deleted',
  })

  // Parents first, each followed by its children.
  const byParent = new Map<string, AdminCategory[]>()
  for (const c of categories) if (c.parent) byParent.set(c.parent, [...(byParent.get(c.parent) ?? []), c])
  const ordered = categories.filter((c) => !c.parent || !categories.some((p) => p._id === c.parent)).flatMap((c) => [c, ...(byParent.get(c._id) ?? [])])
  const nameOf = (id: string | null) => categories.find((c) => c._id === id)?.name
  const schemaLabel = (key: string | null) => schemas.find((s) => s.key === key)?.label ?? key

  return (
    <>
      <PageHeader
        title="Categories"
        description="The catalogue tree sellers list products under."
        actions={
          <Button onClick={() => setDraft({ name: '', image: null, parent: null, specSchema: null })}>
            <Plus />
            New category
          </Button>
        }
      />
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Category</TableHead>
              <TableHead>Specification form</TableHead>
              <TableHead className="text-right">Products</TableHead>
              <TableHead className="text-right">Subcategories</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableState colSpan={5} isPending={isPending} error={error} isEmpty={categories.length === 0} emptyText="No categories yet." />
            {ordered.map((c) => (
              <TableRow key={c._id}>
                <TableCell>
                  <div className={c.parent ? 'flex items-center gap-3 pl-8' : 'flex items-center gap-3'}>
                    {c.image ? <img src={c.image} alt="" className="size-8 rounded-md object-cover" /> : <div className="size-8 rounded-md bg-muted" />}
                    <div>
                      <div className="font-medium">{c.name}</div>
                      {c.parent && <div className="text-xs text-muted-foreground">in {nameOf(c.parent)}</div>}
                    </div>
                  </div>
                </TableCell>
                <TableCell>{schemaLabel(c.specSchema) ?? <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(c.productCount)}</TableCell>
                <TableCell className="text-right tabular-nums">{c.childCount}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setDraft({ id: c._id, name: c.name, image: c.image, parent: c.parent, specSchema: c.specSchema })}>
                      <Pencil />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${c.name}`}
                      disabled={c.productCount > 0 || c.childCount > 0}
                      title={c.productCount > 0 || c.childCount > 0 ? 'Move its products and subcategories first' : undefined}
                      onClick={() =>
                        confirm.ask({ title: `Delete “${c.name}”?`, destructive: true, confirmLabel: 'Delete' }, () => remove.mutateAsync(c._id))
                      }
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {draft && <CategoryDialog key={draft.id ?? 'new'} draft={draft} categories={categories} schemas={schemas} onClose={() => setDraft(null)} />}
      {confirm.dialog}
    </>
  )
}
