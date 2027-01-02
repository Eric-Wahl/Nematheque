import { batch, computed, signal } from '@preact/signals'
import { api, get, whenSignedOut, type Facets, type Instance, type Print, type Rack, type Spool, type User, type Wish } from './api'

// ---- session ----

export const instance = signal<Instance | null>(null)
export const user = signal<User | null>(null)
export const booted = signal(false)
export const bootError = signal('')
export const isAdmin = computed(() => user.value?.role === 'admin')

// ---- data, kept whole in memory so that filters answer instantly ----

export const spools = signal<Spool[] | null>(null)
export const racks = signal<Rack[] | null>(null)
export const wishes = signal<Wish[] | null>(null)
export const prints = signal<Print[] | null>(null) // only loaded once the history is looked at
export const facets = signal<Facets | null>(null)

const CACHE = 'nematheque:data'

function saveCache() {
  if (!user.value || !spools.value) return
  try {
    localStorage.setItem(CACHE, JSON.stringify({ user: user.value.id, spools: spools.value, racks: racks.value, wishes: wishes.value }))
  } catch {
    localStorage.removeItem(CACHE) // full or blocked: the app works without it
  }
}

function loadCache(id: number) {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE) ?? 'null')
    if (c?.user === id) batch(() => ((spools.value = c.spools), (racks.value = c.racks), (wishes.value = c.wishes)))
  } catch {
    localStorage.removeItem(CACHE)
  }
}

// Counts local changes, so that a refresh started before one never undoes it.
let edits = 0

export async function refresh() {
  if (!user.value) return
  const before = edits
  const [s, r, w] = await Promise.all([get<Spool[]>('/spools'), get<Rack[]>('/racks'), get<Wish[]>('/wishlist')])
  if (before !== edits) return refresh()
  batch(() => ((spools.value = s), (racks.value = r), (wishes.value = w)))
  saveCache()
  if (prints.value) await loadPrints()
}

export async function loadPrints() {
  const who = user.value?.id
  const before = edits
  const list = await get<Print[]>('/prints')
  if (who !== user.value?.id) return
  if (before !== edits) return loadPrints()
  prints.value = list
}

export function setPrints(fn: (p: Print[]) => Print[]) {
  edits++
  if (prints.value) prints.value = fn(prints.value).sort((a, b) => Date.parse(b.printed_at) - Date.parse(a.printed_at) || b.id - a.id)
}

export function putSpools(list: Spool[]) {
  edits++
  const byId = new Map(list.map((s) => [s.id, s]))
  const kept = (spools.value ?? []).map((s) => {
    const n = byId.get(s.id)
    byId.delete(s.id)
    return n ?? s
  })
  spools.value = [...byId.values(), ...kept]
  saveCache()
}

export function dropSpools(ids: number[]) {
  edits++
  const gone = new Set(ids)
  spools.value = (spools.value ?? []).filter((s) => !gone.has(s.id))
  saveCache()
}

export function setWishes(fn: (w: Wish[]) => Wish[]) {
  edits++
  wishes.value = fn(wishes.value ?? [])
  saveCache()
}

export function setRacks(fn: (r: Rack[]) => Rack[]) {
  edits++
  racks.value = fn(racks.value ?? [])
  saveCache()
}

export async function loadFacets() {
  facets.value = await get<Facets>('/catalog/facets')
}

export function signedIn(u: User) {
  user.value = u
  loadCache(u.id)
  refresh().catch((e) => toast(e.message, { bad: true }))
  loadFacets().catch(() => {})
}

function forget() {
  localStorage.removeItem(CACHE)
  batch(() => ((user.value = null), (spools.value = null), (racks.value = null), (wishes.value = null), (prints.value = null)))
}

export async function signOut() {
  await api('POST', '/auth/logout')
  forget()
}

whenSignedOut(forget)

export async function boot() {
  bootError.value = ''
  try {
    instance.value = await get<Instance>('/instance')
    if (!instance.value.setup_required) {
      const u = await get<User>('/me').catch((e) => {
        if (e.status === 401) return null
        throw e
      })
      if (u) signedIn(u)
    }
    booted.value = true
  } catch (e) {
    bootError.value = (e as Error).message
  }
}

// Another device may have changed something while this one was in a pocket.
let hiddenAt = 0
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now()
  else if (Date.now() - hiddenAt > 15_000) refresh().catch(() => {})
})

// ---- preferences, per device ----

export function pref<T>(key: string, initial: T) {
  let start = initial
  try {
    start = JSON.parse(localStorage.getItem('nematheque:' + key) ?? 'null') ?? initial
  } catch {
    /* keep the default */
  }
  const s = signal<T>(start)
  s.subscribe((v) => {
    try {
      localStorage.setItem('nematheque:' + key, JSON.stringify(v))
    } catch {
      /* private mode */
    }
  })
  return s
}

// ---- navigation ----

export const path = signal(location.pathname)

export type Sheet =
  | { kind: 'spool'; id: number }
  | { kind: 'print'; id?: number }
  | { kind: 'job'; id: number }
  | { kind: 'scan'; id: number }
  | { kind: 'add' }
  | { kind: 'filament'; filament: import('./api').Filament; adding?: boolean }
  | { kind: 'edit-filament'; filament?: import('./api').Filament; done?: (f: import('./api').Filament) => void }
  | { kind: 'wish'; id: number }
  | { kind: 'filters' }
  | { kind: 'rack'; rack?: Rack }
  | { kind: 'slot'; rack: Rack; slot: number }
  | { kind: 'move'; ids: number[]; done: () => void }
  | { kind: 'labels'; ids: number[] }
  | { kind: 'share'; ids: number[]; title: string; done: () => void }
  | { kind: 'confirm'; title: string; text: string; action: string; ask?: { label: string; hint: string; on: boolean }; run: (yes: boolean) => Promise<unknown> }

export const sheets = signal<Sheet[]>([])

// Each open sheet is one history entry: the phone's back button closes it.
export function open(sheet: Sheet) {
  sheets.value = [...sheets.value, sheet]
  history.pushState({ depth: sheets.value.length }, '')
}

export function swap(sheet: Sheet) {
  sheets.value = [...sheets.value.slice(0, -1), sheet]
}

let settle: (() => void) | null = null

/** Closes n sheets, or all of them, and resolves once the history has caught up. */
export function close(n = sheets.value.length): Promise<void> {
  n = Math.min(n, sheets.value.length)
  if (!n) return Promise.resolve()
  sheets.value = sheets.value.slice(0, -n)
  return new Promise((done) => {
    settle = done
    history.go(-n)
  })
}

export const closeTop = () => close(1)

export async function go(to: string) {
  await close()
  if (to !== location.pathname) history.pushState({ depth: 0 }, '', to)
  path.value = location.pathname
  scrollTo(0, 0)
}

addEventListener('popstate', (e) => {
  const depth = e.state?.depth ?? 0
  if (depth < sheets.value.length) sheets.value = sheets.value.slice(0, depth)
  path.value = location.pathname
  settle?.()
  settle = null
})
// A reload keeps the history entry of a sheet that is no longer open.
history.replaceState({ depth: 0 }, '')

// ---- messages ----

export type Toast = { id: number; text: string; bad?: boolean; actions: { label: string; run: () => void }[] }
export const toasts = signal<Toast[]>([])
let toastId = 0

export function toast(text: string, opts: { bad?: boolean; actions?: Toast['actions'] } = {}) {
  const id = ++toastId
  toasts.value = [...toasts.value.slice(-1), { id, text, bad: opts.bad, actions: opts.actions ?? [] }]
  setTimeout(() => dismiss(id), opts.actions ? 7000 : 4000)
}
export const dismiss = (id: number) => (toasts.value = toasts.value.filter((t) => t.id !== id))

/** Runs an action and shows its error, if any. Resolves to undefined on failure. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn()
  } catch (e) {
    toast((e as Error).message, { bad: true })
  }
}

// ---- actions shared by several screens ----

export const LOW = 0.2
export const title = (x: { label: string; filament: Filament_ }) => x.label || x.filament.type
export const maker = (x: { filament: Filament_ }) => (x.filament.brand === 'Generic' ? '' : x.filament.brand)
type Filament_ = import('./api').Filament
export const g = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' g'
export const kg = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + ' kg' : g(n))
export const CURRENCY = { code: 'EUR', symbol: '€' }
export const money = (n: number) => n.toLocaleString('en', { style: 'currency', currency: CURRENCY.code })
/** Accepts "12,5" as well as "12.5". Returns NaN when it is not a number. */
export const num = (s: string) => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')))

export const smooth = (f: { finishes?: string[] }) => !!f.finishes?.includes('gradient')

export async function patchSpool(id: number, body: Record<string, unknown>) {
  const s = await api<Spool>('PATCH', `/spools/${id}`, body)
  putSpools([s])
  return s
}

export async function wishFor(body: Record<string, unknown>) {
  const w = await api<Wish>('POST', '/wishlist', body)
  setWishes((l) => [w, ...l.filter((x) => x.id !== w.id)])
  toast(w.quantity > 1 ? `On your wishlist: ${w.quantity} spools` : 'Added to your wishlist')
}

/** Wishlist body for one more of an owned spool, keeping its custom color. */
export function againBody(s: Spool) {
  const custom = s.colors[0] !== s.filament.colors[0] || s.filament.brand === 'Generic'
  return { filament_id: s.filament.id, label: s.label, color_name: custom ? s.color_name : '', color_hex: custom ? s.colors[0] : '' }
}

/** Opens the spool whose label was scanned, ready to log a print or weigh it. */
export async function openScanned(code: string) {
  const find = () => spools.value?.find((s) => s.code === code)
  try {
    if (!find()) await refresh() // added from another device, or nothing in memory yet
  } catch (e) {
    return toast((e as Error).message, { bad: true })
  }
  const s = find()
  if (!s) return toast('This label is not for a spool in your inventory', { bad: true })
  open({ kind: 'spool', id: s.id })
  if (s.remaining_g > 0 || user.value?.scan_opens === 'weigh') open({ kind: 'scan', id: s.id })
}

export async function removeSpools(ids: number[]) {
  await api('POST', '/spools/bulk', { ids, action: 'delete' })
  dropSpools(ids)
}

export function rackPlace(s: { rack_id: number | null; slot: number | null }): string {
  const r = racks.value?.find((r) => r.id === s.rack_id)
  if (!r || s.slot === null) return ''
  return `${r.name}, ${slotName(r, s.slot)}`
}

export const slotCount = (r: Rack) => r.rows * r.cols - (r.hidden?.length ?? 0)

/** Hidden slots do not count: slot 3 is the third one you see in the row. */
export function slotName(r: Rack, slot: number): string {
  const start = slot - (slot % r.cols)
  return `row ${start / r.cols + 1}, slot ${slot - start + 1 - (r.hidden ?? []).filter((h) => h >= start && h < slot).length}`
}
