import { computed, signal } from '@preact/signals'
import { Check, LayoutGrid, List, Printer, QrCode, Rows3, SlidersHorizontal, Trash2, X } from 'lucide-preact'
import { api, type Spool } from './api'
import { colorKey, distance, FAMILY_SWATCH, hexToLch, isNeutral, lchToHex } from './color'
import { RackView } from './racks'
import { close, g, go, kg, LOW, maker, open, pref, racks, refresh, removeSpools, slotCount, smooth, spools, title, toast, type Sheet as SheetT } from './store'
import { Bar, Btn, Chip, Empty, FamilyPicker, Field, SearchBox, Segmented, Select, Sheet, Skeletons, Spin, useBusy } from './ui'

// ---- filters ----

export type Filters = {
  q: string
  material: string[]
  brand: string[]
  finish: string[]
  family: string[]
  status: string[]
  rack: string[] // rack ids, or "none"
  loaded: boolean
  hue: [number, number] | null // may wrap past 360
  near: string
}
const none: Filters = { q: '', material: [], brand: [], finish: [], family: [], status: [], rack: [], loaded: false, hue: null, near: '' }

export const filters = signal<Filters>(none)
const view = pref<'list' | 'grid' | 'rack'>('view', 'list')
const sort = pref<string>('sort', 'recent')
const group = pref<string>('group', 'material')
const picked = signal<Set<number> | null>(null) // null when not selecting

const set = (f: Partial<Filters>) => (filters.value = { ...filters.value, ...f })
const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

export function resetInventory() {
  filters.value = none
  picked.value = null
}

/** Opens the inventory on a slice of it. */
export function showOnly(f: Partial<Filters>) {
  resetInventory()
  set(f)
  go('/')
}

const activeCount = computed(() => {
  const f = filters.value
  return [f.material, f.brand, f.finish, f.family, f.status, f.rack].filter((l) => l.length).length + (f.loaded ? 1 : 0) + (f.hue ? 1 : 0) + (f.near ? 1 : 0)
})

export const status = (s: Spool) => (s.remaining_g === 0 ? 'Empty' : s.remaining_g >= s.initial_g ? 'Full' : s.remaining_g <= s.initial_g * LOW ? 'Low' : 'Started')
export const STATUSES = ['Full', 'Started', 'Low', 'Empty']

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/gray/g, 'grey')
const haystacks = new WeakMap<Spool, string>()
function haystack(s: Spool) {
  let h = haystacks.get(s)
  if (!h) {
    const f = s.filament
    h = fold([s.label, f.brand, f.brand.replaceAll(' ', ''), f.material, f.type, s.color_name, ...s.families, ...(f.finishes ?? []), s.notes, '#' + s.id].join(' '))
    haystacks.set(s, h)
  }
  return h
}

function inHue(s: Spool, [from, to]: [number, number]) {
  if (isNeutral(s.lch)) return false
  return from <= to ? s.lch.h >= from && s.lch.h <= to : s.lch.h >= from || s.lch.h <= to
}

export function matchText(list: Spool[], q: string) {
  const words = fold(q).split(/\s+/).filter(Boolean)
  return words.length ? list.filter((s) => words.every((w) => haystack(s).includes(w))) : list
}

const shown = computed(() => {
  const f = filters.value
  const list = matchText(spools.value ?? [], f.q).filter(
    (s) =>
      (!f.material.length || f.material.includes(s.filament.material)) &&
      (!f.brand.length || f.brand.includes(s.filament.brand)) &&
      (!f.finish.length || f.finish.some((x) => s.filament.finishes?.includes(x))) &&
      (!f.family.length || f.family.some((x) => s.families.includes(x))) &&
      (!f.status.length || f.status.includes(status(s))) &&
      (!f.rack.length || f.rack.includes(String(s.rack_id ?? 'none'))) &&
      (!f.loaded || s.loaded) &&
      (!f.hue || inHue(s, f.hue)),
  )
  const used = (s: Spool) => s.last_used_at ?? s.created_at
  const text = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })
  const by: Record<string, (a: Spool, b: Spool) => number> = {
    recent: (a, b) => +b.loaded - +a.loaded || (used(a) < used(b) ? 1 : -1),
    color: (a, b) => colorKey(a.lch) - colorKey(b.lch),
    least: (a, b) => a.remaining_g - b.remaining_g,
    most: (a, b) => b.remaining_g - a.remaining_g,
    percent: (a, b) => a.remaining_g / a.initial_g - b.remaining_g / b.initial_g,
    brand: (a, b) => text(maker(a) || title(a), maker(b) || title(b)) || colorKey(a.lch) - colorKey(b.lch),
    type: (a, b) => text(a.filament.type, b.filament.type) || colorKey(a.lch) - colorKey(b.lch),
    name: (a, b) => text(a.color_name, b.color_name),
    newest: (a, b) => (a.created_at < b.created_at ? 1 : -1),
  }
  if (f.near) {
    const target = hexToLch(f.near)
    return list.sort((a, b) => distance(a.lch, target) - distance(b.lch, target))
  }
  return list.slice().sort(by[sort.value] ?? by.recent)
})

const groups = computed<[string, Spool[]][]>(() => {
  if (group.value === 'none' || filters.value.near) return [['', shown.value]]
  const names = new Map(racks.value?.map((r) => [r.id, r.name]))
  const key: Record<string, (s: Spool) => string> = {
    material: (s) => s.filament.material,
    type: (s) => s.filament.type,
    brand: (s) => (s.filament.brand === 'Generic' ? 'Other brands' : s.filament.brand),
    color: (s) => (s.colors.length > 1 ? 'multicolor' : s.families[0]),
    rack: (s) => names.get(s.rack_id ?? 0) ?? 'Not in a rack',
  }
  const out = new Map<string, Spool[]>()
  for (const s of shown.value) {
    const k = (key[group.value] ?? key.material)(s)
    const l = out.get(k)
    if (l) l.push(s)
    else out.set(k, [s])
  }
  // Fixed order, except for colors, which follow the spectrum.
  const families = [...Object.keys(FAMILY_SWATCH), 'multicolor']
  return [...out].sort(([a, x], [b, y]) => (group.value === 'color' ? families.indexOf(a) - families.indexOf(b) : y.length - x.length || a.localeCompare(b)))
})

/** Distinct values with how many spools have each, most common first. */
function count(of: (s: Spool) => string[]) {
  const n = new Map<string, number>()
  for (const s of spools.value ?? []) for (const v of of(s)) n.set(v, (n.get(v) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}
const materials = computed(() => count((s) => [s.filament.material]))
const brands = computed(() => count((s) => [s.filament.brand]))
const finishes = computed(() => count((s) => s.filament.finishes ?? []))

// ---- cards ----

function toggle(id: number) {
  const n = new Set(picked.value)
  if (!n.delete(id)) n.add(id)
  picked.value = n
}

function Card({ s, grid }: { s: Spool; grid?: boolean }) {
  const sel = picked.value
  const st = status(s)
  const label = [title(s), s.color_name, maker(s)].filter(Boolean).join(', ')
  return (
    <div class={`card ${grid ? 'tile' : 'row'} ${sel?.has(s.id) ? 'picked' : ''}`}>
      <button type="button" class="hit" aria-label={`${label}, ${g(s.remaining_g)} left`} aria-pressed={sel ? sel.has(s.id) : undefined} onClick={() => (sel ? toggle(s.id) : open({ kind: 'spool', id: s.id }))} />
      <Spin colors={s.colors} finishes={s.filament.finishes} size={grid ? 72 : 44} />
      <div class="info">
        <div class="line">
          <strong>{title(s)}</strong>
          <span class={`left ${st === 'Low' || st === 'Empty' ? 'low' : ''}`}>{g(s.remaining_g)}</span>
        </div>
        <Bar colors={s.colors} smooth={smooth(s.filament)} value={s.remaining_g / s.initial_g} />
        <div class="line sub">
          <span>{[s.color_name, maker(s)].filter(Boolean).join(', ')}</span>
          {s.loaded && <span class="tag">Loaded</span>}
        </div>
      </div>
      {sel ? (
        <span class="tick">{sel.has(s.id) && <Check />}</span>
      ) : (
        <button type="button" class="icon log" aria-label={`Log a print with ${label}`} title="Log a print" onClick={() => open({ kind: 'print', id: s.id })}>
          <Printer />
        </button>
      )}
    </div>
  )
}

// ---- page ----

export function Inventory() {
  const all = spools.value
  const f = filters.value
  const list = shown.value
  const sel = picked.value
  const total = list.reduce((n, s) => n + s.remaining_g, 0)
  const filtered = activeCount.value > 0 || f.q !== ''
  return (
    <main class={sel ? 'page selecting' : 'page'}>
      <div class="top">
        <h1>Inventory</h1>
        <Segmented
          label="View"
          value={view.value}
          onValue={(v) => {
            view.value = v
            if (v === 'rack') picked.value = null
          }}
          options={[
            { value: 'list', label: 'List', icon: <List /> },
            { value: 'grid', label: 'Grid', icon: <LayoutGrid /> },
            { value: 'rack', label: 'Racks', icon: <Rows3 /> },
          ]}
        />
      </div>
      <div class="tools">
        <SearchBox value={f.q} onValue={(q) => set({ q })} placeholder="Search your spools" />
        <button type="button" class={activeCount.value ? 'btn plain filter on' : 'btn plain filter'} aria-label={`Filter and sort${activeCount.value ? `, ${activeCount.value} active` : ''}`} onClick={() => open({ kind: 'filters' })}>
          <SlidersHorizontal />
          <span>Filter</span>
          {activeCount.value > 0 && <b>{activeCount.value}</b>}
        </button>
      </div>
      {!!all?.length && (
        <div class="chips">
          {all.some((s) => s.loaded) && (
            <Chip on={f.loaded} onClick={() => set({ loaded: !f.loaded })}>
              Loaded
            </Chip>
          )}
          {all.some((s) => status(s) === 'Low') && (
            <Chip on={f.status.includes('Low')} onClick={() => set({ status: flip(f.status, 'Low') })}>
              Low
            </Chip>
          )}
          {materials.value.map(([m, n]) => (
            <Chip key={m} on={f.material.includes(m)} onClick={() => set({ material: flip(f.material, m) })}>
              {m} <small>{n}</small>
            </Chip>
          ))}
        </div>
      )}
      {!!all?.length && (
        <div class="summary">
          <span>
            {list.length === all.length ? `${all.length} ${all.length === 1 ? 'spool' : 'spools'}` : `${list.length} of ${all.length} spools`}, {kg(total)}
          </span>
          {filtered && (
            <button type="button" class="link" onClick={() => (filters.value = none)}>
              Clear filters
            </button>
          )}
          <i />
          {view.value !== 'rack' && (
            <button type="button" class="link" onClick={() => (picked.value = sel ? null : new Set())}>
              {sel ? 'Cancel' : 'Select'}
            </button>
          )}
        </div>
      )}

      {!all ? (
        <div class="cards">
          <Skeletons />
        </div>
      ) : !all.length && view.value !== 'rack' ? (
        <Empty title="No spools yet" text="Search the catalog for the ones on your shelf. It takes a few seconds each.">
          <Btn kind="main" onClick={() => open({ kind: 'add' })}>
            Add your first spool
          </Btn>
        </Empty>
      ) : view.value === 'rack' ? (
        <RackView shown={filtered ? new Set(list.map((s) => s.id)) : null} />
      ) : !list.length ? (
        <Empty title="No match" text="No spool matches these filters.">
          <Btn onClick={() => (filters.value = none)}>Clear filters</Btn>
        </Empty>
      ) : (
        groups.value.map(([name, items]) => (
          <section key={name}>
            {name && (
              <h2 class="group">
                {name}
                <small>
                  {items.length}, {kg(items.reduce((n, s) => n + s.remaining_g, 0))}
                </small>
              </h2>
            )}
            <div key={view.value} class={view.value === 'grid' ? 'tiles' : 'cards'}>
              {items.map((s) => (
                <Card key={s.id} s={s} grid={view.value === 'grid'} />
              ))}
            </div>
          </section>
        ))
      )}
      {sel && <SelectionBar sel={sel} list={list} />}
    </main>
  )
}

function SelectionBar({ sel, list }: { sel: Set<number>; list: Spool[] }) {
  // The order on screen is the order the reader of a share gets.
  const ids = groups.value.flatMap(([, l]) => l.map((s) => s.id)).filter((id) => sel.has(id))
  const all = list.length > 0 && list.every((s) => sel.has(s.id))
  const done = () => (picked.value = null)
  const f = filters.value
  const name = f.material.length === 1 ? `${f.material[0]} filament` : 'Filament'
  return (
    <div class="selbar" role="toolbar" aria-label="Selection">
      <button type="button" class="icon" aria-label="Cancel selection" onClick={done}>
        <X />
      </button>
      <span>
        {ids.length} <span class="word">selected</span>
      </span>
      <Btn kind="ghost" onClick={() => (picked.value = new Set(all ? [] : list.map((s) => s.id)))}>
        {all ? 'None' : 'All'}
      </Btn>
      <i />
      <button type="button" class="icon" aria-label="QR labels and NFC tags" title="QR labels and NFC tags" disabled={!ids.length} onClick={() => open({ kind: 'labels', ids })}>
        <QrCode />
      </button>
      <button type="button" class="icon" aria-label="Move to a rack" title="Move to a rack" disabled={!ids.length} onClick={() => open({ kind: 'move', ids, done })}>
        <Rows3 />
      </button>
      <button
        type="button"
        class="icon"
        aria-label="Delete"
        title="Delete"
        disabled={!ids.length}
        onClick={() =>
          open({
            kind: 'confirm',
            title: `Delete ${ids.length} ${ids.length === 1 ? 'spool' : 'spools'}?`,
            text: 'They leave your inventory and any share link. This cannot be undone.',
            action: 'Delete',
            run: async () => {
              await removeSpools(ids)
              done()
            },
          })
        }
      >
        <Trash2 />
      </button>
      <Btn kind="main" disabled={!ids.length} onClick={() => open({ kind: 'share', ids, title: name, done })}>
        Share
      </Btn>
    </div>
  )
}

export function MoveSheet({ sheet }: { sheet: Extract<SheetT, { kind: 'move' }> }) {
  const [busy, run] = useBusy()
  const move = (rack_id: number | null) =>
    run(async () => {
      await api('POST', '/spools/bulk', { ids: sheet.ids, action: 'move', rack_id })
      await refresh()
      await close()
      sheet.done()
      toast(`${sheet.ids.length} ${sheet.ids.length === 1 ? 'spool' : 'spools'} moved`)
    })
  return (
    <Sheet title="Move to">
      <div class="menu">
        {racks.value?.map((r) => {
          const free = slotCount(r) - (spools.value ?? []).filter((s) => s.rack_id === r.id && !sheet.ids.includes(s.id)).length
          return (
            <button key={r.id} type="button" disabled={busy || free < sheet.ids.length} onClick={() => move(r.id)}>
              {r.name}
              <small>{free} free</small>
            </button>
          )
        })}
        <button type="button" disabled={busy} onClick={() => move(null)}>
          Out of the rack
        </button>
      </div>
    </Sheet>
  )
}

// ---- filter sheet ----

export function Checks({ label, options, value, onValue }: { label: string; options: [string, number | null, string?][]; value: string[]; onValue: (v: string[]) => void }) {
  if (!options.length) return null
  return (
    <fieldset>
      <legend>{label}</legend>
      <div class="wrap">
        {options.map(([v, n, text]) => (
          <Chip key={v} on={value.includes(v)} onClick={() => onValue(flip(value, v))}>
            {text ?? v} {n !== null && <small>{n}</small>}
          </Chip>
        ))}
      </div>
    </fieldset>
  )
}

const spectrum = `linear-gradient(90deg, ${Array.from({ length: 25 }, (_, i) => lchToHex({ l: 0.72, c: 0.17, h: i * 15 })).join(',')})`

function HueRange() {
  const hue = filters.value.hue
  const [from, to] = hue ?? [0, 360]
  const wraps = from > to
  const change = (a: number, b: number) => set({ hue: a === 0 && b === 360 ? null : [a, b] })
  const shade = wraps
    ? `linear-gradient(90deg, transparent ${to / 3.6}%, rgb(12 12 12 / .82) ${to / 3.6}% ${from / 3.6}%, transparent ${from / 3.6}%)`
    : `linear-gradient(90deg, rgb(12 12 12 / .82) ${from / 3.6}%, transparent ${from / 3.6}% ${to / 3.6}%, rgb(12 12 12 / .82) ${to / 3.6}%)`
  return (
    <fieldset>
      <legend>Spectrum</legend>
      <div class="hue" style={{ background: `${shade}, ${spectrum}` }}>
        <input type="range" min="0" max="360" step="3" value={from} aria-label="Spectrum start" onInput={(e) => change(+e.currentTarget.value, to)} />
        <input type="range" min="0" max="360" step="3" value={to} aria-label="Spectrum end" onInput={(e) => change(from, +e.currentTarget.value)} />
      </div>
      <p class="hint">Drag both ends to keep a slice of the spectrum. Cross them to go around through red.</p>
    </fieldset>
  )
}

export function NearPicker({ value, onValue }: { value: string; onValue: (v: string) => void }) {
  return (
    <Field label="Closest to a color" hint={value ? 'Sorted from the closest match.' : 'Pick any color to sort by how close each spool is.'}>
      {(id) => (
        <div class="near">
          <input id={id} type="color" value={value || '#2f62d9'} onChange={(e) => onValue(e.currentTarget.value)} />
          <span>{value ? value.toUpperCase() : 'Off'}</span>
          {value && (
            <button type="button" class="link" onClick={() => onValue('')}>
              Clear
            </button>
          )}
        </div>
      )}
    </Field>
  )
}

export function FilterSheet() {
  const f = filters.value
  const list = spools.value ?? []
  return (
    <Sheet
      title="Filter and sort"
      side
      footer={
        <>
          <Btn onClick={() => (filters.value = none)}>Clear</Btn>
          <Btn kind="main" class="grow" onClick={() => close()}>
            Show {shown.value.length} {shown.value.length === 1 ? 'spool' : 'spools'}
          </Btn>
        </>
      }
    >
      <div class="two">
        <Select
          label="Sort by"
          value={sort.value}
          onValue={(v) => (sort.value = v)}
          options={[
            ['recent', 'Recently used'],
            ['color', 'Color'],
            ['least', 'Least left'],
            ['most', 'Most left'],
            ['percent', 'Percent left'],
            ['type', 'Type'],
            ['brand', 'Brand'],
            ['name', 'Color name'],
            ['newest', 'Newest'],
          ]}
        />
        <Select
          label="Group by"
          value={group.value}
          onValue={(v) => (group.value = v)}
          options={[
            ['material', 'Material'],
            ['type', 'Type'],
            ['brand', 'Brand'],
            ['color', 'Color'],
            ['rack', 'Rack'],
            ['none', 'Nothing'],
          ]}
        />
      </div>
      <fieldset>
        <legend>Color</legend>
        <FamilyPicker value={f.family} onValue={(family) => set({ family })} />
      </fieldset>
      <HueRange />
      <NearPicker value={f.near} onValue={(near) => set({ near })} />
      <Checks label="Status" options={STATUSES.map((s) => [s, list.filter((x) => status(x) === s).length])} value={f.status} onValue={(status) => set({ status })} />
      <Checks label="Material" options={materials.value} value={f.material} onValue={(material) => set({ material })} />
      <Checks label="Finish" options={finishes.value} value={f.finish} onValue={(finish) => set({ finish })} />
      <Checks label="Brand" options={brands.value} value={f.brand} onValue={(brand) => set({ brand })} />
      {!!racks.value?.length && (
        <Checks
          label="Rack"
          options={[...racks.value.map((r): [string, number, string] => [String(r.id), list.filter((s) => s.rack_id === r.id).length, r.name]), ['none', list.filter((s) => !s.rack_id).length, 'Not in a rack']]}
          value={f.rack}
          onValue={(rack) => set({ rack })}
        />
      )}
    </Sheet>
  )
}

