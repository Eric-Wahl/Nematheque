import { signal } from '@preact/signals'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Heart, Pencil, Plus, SlidersHorizontal, Trash2, X } from 'lucide-preact'
import { api, get, type Filament, type Spool } from './api'
import { Checks, NearPicker } from './inventory'
import { Credit, PrintSettings } from './spool'
import { close, facets, isAdmin, kg, loadFacets, num, open, pref, putSpools, racks, smooth, spools, swap, toast, wishFor } from './store'
import { Btn, Chip, Empty, FamilyPicker, Field, finePointer, SearchBox, Segmented, Select, Sheet, Skeletons, Spin, Stepper, Text, Toggle, useBusy, useDebounced } from './ui'

type Query = { q: string; material: string[]; brand: string[]; finish: string[]; family: string[]; near: string; sort: string; discontinued: boolean }
const blank: Query = { q: '', material: [], brand: [], finish: [], family: [], near: '', sort: 'brand', discontinued: false }
const PAGE = 60

/** Pages through the catalog. Results of an older query are dropped. */
function useCatalog(query: Query, enabled = true) {
  const key = useMemo(() => {
    const p = new URLSearchParams()
    if (query.q.trim()) p.set('q', query.q.trim())
    for (const k of ['material', 'brand', 'finish', 'family'] as const) if (query[k].length) p.set(k, query[k].join(','))
    if (query.near) p.set('near', query.near.slice(1))
    if (query.sort !== 'brand') p.set('sort', query.sort)
    if (query.discontinued) p.set('discontinued', 'true')
    return p.toString()
  }, [query])
  const slow = useDebounced(key)
  const [state, set] = useState<{ key: string; items: Filament[]; total: number } | null>(null)
  const loading = useRef('')
  const [stamp, reload] = useState(0)

  const load = (offset: number) => {
    const tag = `${slow}#${offset}#${stamp}`
    if (loading.current === tag) return
    loading.current = tag
    get<{ items: Filament[]; total: number }>(`/catalog?${slow}&limit=${PAGE}&offset=${offset}`)
      .then((r) => {
        if (loading.current !== tag) return
        // The total comes with the rows, so a page past the end has none.
        set((s) => (offset && s ? { key: slow, items: [...s.items, ...r.items], total: r.items.length ? r.total : s.items.length } : { key: slow, ...r }))
        loading.current = ''
      })
      .catch((e) => {
        if (loading.current !== tag) return
        loading.current = ''
        toast(e.message, { bad: true })
      })
  }
  useEffect(() => {
    if (enabled) load(0)
  }, [slow, enabled, stamp])
  return {
    items: state?.items ?? null,
    total: state?.total ?? 0,
    stale: state?.key !== key,
    more: () => state && state.key === slow && state.items.length < state.total && load(state.items.length),
    reload: () => reload((n) => n + 1),
  }
}

function useOwned() {
  const list = spools.value
  return useMemo(() => {
    const n = new Map<number, number>()
    for (const s of list ?? []) n.set(s.filament.id, (n.get(s.filament.id) ?? 0) + 1)
    return n
  }, [list])
}

function Row({ f, owned, onPick }: { f: Filament; owned?: number; onPick: () => void }) {
  return (
    <button type="button" class="pick" onClick={onPick}>
      <Spin colors={f.colors} smooth={smooth(f)} size={40} />
      <span class="info">
        <strong>{f.name}</strong>
        <small>
          {f.brand}, {f.type}
        </small>
      </span>
      {!!owned && <span class="tag">{owned} owned</span>}
      {f.discontinued && <span class="tag">Discontinued</span>}
    </button>
  )
}

// ---- catalog page ----

const changed = signal(0) // bumped after an admin edit, to refresh the list

export function Catalog() {
  const [query, setQuery] = useState<Query>(blank)
  const [showFilters, setShowFilters] = useState(false)
  const set = (p: Partial<Query>) => setQuery((q) => ({ ...q, ...p }))
  const { items, total, stale, more, reload } = useCatalog(query)
  const owned = useOwned()
  const end = useRef<HTMLDivElement>(null)
  const latest = useRef(more)
  latest.current = more
  const n = changed.value
  useEffect(() => {
    if (n) reload()
  }, [n])
  useEffect(() => {
    const o = new IntersectionObserver((e) => e[0].isIntersecting && latest.current(), { rootMargin: '900px' })
    o.observe(end.current!)
    return () => o.disconnect()
  }, [items])
  const active = [query.brand, query.finish, query.family].filter((l) => l.length).length + (query.near ? 1 : 0) + (query.discontinued ? 1 : 0)
  const f = facets.value
  return (
    <main class="page">
      <div class="top">
        <h1>Catalog</h1>
        {isAdmin.value && (
          <Btn onClick={() => open({ kind: 'edit-filament', done: () => changed.value++ })}>
            <Plus /> New filament
          </Btn>
        )}
      </div>
      <div class="tools">
        <SearchBox value={query.q} onValue={(q) => set({ q })} placeholder="Brand, type or color" auto={finePointer} />
        <button type="button" class={active ? 'btn plain filter on' : 'btn plain filter'} aria-expanded={showFilters} aria-label={`Filter${active ? `, ${active} active` : ''}`} onClick={() => setShowFilters(!showFilters)}>
          {showFilters ? <X /> : <SlidersHorizontal />}
          <span>Filter</span>
          {active > 0 && <b>{active}</b>}
        </button>
      </div>
      <div class="chips">
        {f
          ? f.materials.slice(0, 14).map((m) => (
              <Chip key={m} on={query.material.includes(m)} onClick={() => set({ material: query.material.includes(m) ? query.material.filter((x) => x !== m) : [...query.material, m] })}>
                {m}
              </Chip>
            ))
          : Array.from({ length: 6 }, (_, i) => <span key={i} class="chip skeleton" />)}
      </div>
      {showFilters && (
        <div class="panel filters">
          <fieldset>
            <legend>Color</legend>
            <FamilyPicker value={query.family} onValue={(family) => set({ family })} />
          </fieldset>
          <Checks label="Finish" options={(f?.finishes ?? []).map((x) => [x, null])} value={query.finish} onValue={(finish) => set({ finish })} />
          <div class="two">
            <Select label="Brand" value={query.brand[0] ?? ''} onValue={(v) => set({ brand: v ? [v] : [] })} options={[['', 'All brands'], ...(f?.brands ?? []).map((b): [string, string] => [b, b])]} />
            <Select
              label="Sort by"
              value={query.sort}
              onValue={(sort) => set({ sort })}
              options={[
                ['brand', 'Brand, yours first'],
                ['color', 'Color'],
              ]}
            />
          </div>
          <NearPicker value={query.near} onValue={(near) => set({ near })} />
          <Toggle label="Show discontinued" on={query.discontinued} onChange={(discontinued) => set({ discontinued })} />
          {active > 0 && <Btn onClick={() => setQuery({ ...blank, q: query.q, material: query.material })}>Clear filters</Btn>}
        </div>
      )}
      <div class="summary">
        <span>{items ? `${total.toLocaleString('en')} filaments` : 'Loading'}</span>
      </div>
      {items && !items.length && !stale ? (
        <Empty title="Not in the catalog" text="Add it as a generic filament, with your own name and color.">
          <Btn kind="main" onClick={() => open({ kind: 'add' })}>
            Use a generic
          </Btn>
        </Empty>
      ) : (
        <div class={stale && items ? 'picks wide stale' : 'picks wide'}>
          {items ? items.map((x) => <Row key={x.id} f={x} owned={owned.get(x.id)} onPick={() => open({ kind: 'filament', filament: x })} />) : <Skeletons n={12} class="pick" />}
          {items && items.length < total && <Skeletons n={3} class="pick" />}
        </div>
      )}
      <div ref={end} />
      <Credit />
    </main>
  )
}

// ---- add to the inventory ----

const generics = signal<Filament[] | null>(null)

export function AddSheet() {
  const [q, setQ] = useState('')
  const query = useMemo<Query>(() => ({ ...blank, q }), [q])
  const typed = q.trim() !== ''
  const { items, stale, total } = useCatalog(query, typed)
  const owned = useOwned()
  useEffect(() => {
    if (!generics.value) get<{ items: Filament[] }>('/catalog?brand=Generic&limit=100').then((r) => (generics.value = r.items)).catch((e) => toast(e.message, { bad: true }))
  }, [])
  const recent = useMemo(() => {
    const seen = new Map<number, Filament>()
    for (const s of spools.value ?? []) if (s.filament.brand !== 'Generic') seen.set(s.filament.id, s.filament)
    return [...seen.values()].slice(0, 6)
  }, [spools.value])
  const pick = (f: Filament) => swap({ kind: 'filament', filament: f, adding: true })
  const list = items?.filter((f) => f.brand !== 'Generic')
  return (
    <Sheet title="Add a spool">
      <SearchBox value={q} onValue={setQ} placeholder="Brand, type or color" auto />
      <div class="picks">
        {typed && (
          <div class={stale && list ? 'picks stale' : 'picks'}>
            {list ? list.map((f) => <Row key={f.id} f={f} owned={owned.get(f.id)} onPick={() => pick(f)} />) : <Skeletons n={6} class="pick" />}
            {list && !list.length && !stale && <p class="hint">Not in the catalog. Pick a generic below and give it a name and color.</p>}
            {total > PAGE && <p class="hint">{(total - PAGE).toLocaleString('en')} more. Add a word to narrow it down.</p>}
          </div>
        )}
        {!typed && !!recent.length && (
          <>
            <h3>Same as last time</h3>
            {recent.map((f) => (
              <Row key={f.id} f={f} owned={owned.get(f.id)} onPick={() => pick(f)} />
            ))}
          </>
        )}
        <h3>Any other brand</h3>
        <div class="wrap">{generics.value ? generics.value.slice().sort((a, b) => a.id - b.id).map((f) => <Chip key={f.id} onClick={() => pick(f)}>{f.type}</Chip>) : Array.from({ length: 8 }, (_, i) => <span key={i} class="chip skeleton" />)}</div>
      </div>
    </Sheet>
  )
}

const PRESETS: [string, string][] = [
  ['Black', '#1a1a1a'], ['White', '#ffffff'], ['Grey', '#9a9a9a'], ['Silver', '#c4c7ca'], ['Red', '#d32f2f'], ['Orange', '#f57c00'], ['Yellow', '#fdd835'], ['Green', '#388e3c'],
  ['Teal', '#1c9c9c'], ['Light blue', '#64b5f6'], ['Blue', '#1e56d6'], ['Purple', '#7b3fc4'], ['Pink', '#f06fa8'], ['Beige', '#e0cfae'], ['Brown', '#6d4329'], ['Gold', '#c9a23c'],
]
const lastRack = pref<number | null>('last-rack', null)

export function FilamentSheet({ f, adding: start }: { f: Filament; adding?: boolean }) {
  const [adding, setAdding] = useState(!!start)
  const generic = f.brand === 'Generic'
  const [label, setLabel] = useState('')
  const [color, setColor] = useState(PRESETS[0])
  const [quantity, setQuantity] = useState(1)
  const [weight, setWeight] = useState(String(f.weight_g ?? 1000))
  const [used, setUsed] = useState<'full' | 'open'>('full')
  const [left, setLeft] = useState('')
  const [rack, setRack] = useState(racks.value?.some((r) => r.id === lastRack.value) ? String(lastRack.value) : '')
  const [loaded, setLoaded] = useState(false)
  const [busy, run] = useBusy()
  const owned = (spools.value ?? []).filter((s) => s.filament.id === f.id)
  const custom = generic ? { label, color_name: color[0], color_hex: color[1] } : {}
  const shown = generic ? [color[1]] : f.colors
  const full = num(weight)
  const ok = full > 0 && (used === 'full' || num(left) >= 0)

  const save = (e: Event) => {
    e.preventDefault()
    if (!ok) return
    run(async () => {
      const added = await api<Spool[]>('POST', '/spools', {
        filament_id: f.id, quantity, ...custom, initial_g: full, remaining_g: used === 'full' ? full : num(left), rack_id: rack ? Number(rack) : null, loaded,
      })
      putSpools(added)
      lastRack.value = rack ? Number(rack) : null
      await close()
      toast(quantity > 1 ? `${quantity} spools added` : `${label || f.type} ${added[0].color_name} added`, { actions: [{ label: 'Add another', run: () => open({ kind: 'add' }) }] })
    })
  }

  return (
    <Sheet
      title={generic ? `Generic ${f.type}` : f.type}
      side={!start}
      footer={
        adding ? (
          <Btn kind="main" class="grow" type="submit" form="add" busy={busy} disabled={!ok}>
            {quantity > 1 ? `Add ${quantity} spools` : 'Add to inventory'}
          </Btn>
        ) : (
          <>
            <Btn busy={busy} onClick={() => run(() => wishFor({ filament_id: f.id, ...custom }))}>
              <Heart /> Wishlist
            </Btn>
            <Btn kind="main" class="grow" onClick={() => setAdding(true)}>
              <Plus /> Add to inventory
            </Btn>
          </>
        )
      }
    >
      <div class="hero">
        <Spin colors={shown} smooth={smooth(f)} size={start ? 64 : 96} />
        <div>
          <p class="big">{generic ? color[0] : f.name}</p>
          <p>{generic ? label || 'Any brand' : f.brand}</p>
          {owned.length > 0 && !generic && (
            <p class="hint">
              You have {owned.length}, {kg(owned.reduce((n, s) => n + s.remaining_g, 0))} in total
            </p>
          )}
        </div>
      </div>
      {(adding || generic) && (
        <form id="add" onSubmit={save}>
          {generic && (
            <>
              <Text label="Name" value={label} onValue={setLabel} maxLength={80} placeholder={`Slic3d ${f.type}`} hint="Brand and type, as you want to see it." />
              <Field label="Color">
                {(id) => (
                  <div class="palette">
                    {PRESETS.map((p) => (
                      <button key={p[0]} type="button" aria-label={p[0]} title={p[0]} aria-pressed={p[1] === color[1]} style={{ background: p[1] }} onClick={() => setColor(p)} />
                    ))}
                    <input id={id} type="color" aria-label="Custom color" title="Custom color" value={color[1]} onInput={(e) => setColor([PRESETS.some((p) => p[0] === color[0]) ? 'Custom' : color[0], e.currentTarget.value])} />
                  </div>
                )}
              </Field>
              <Text label="Color name" value={color[0]} onValue={(v) => setColor([v, color[1]])} maxLength={60} />
            </>
          )}
          {adding && (
            <>
              <div class="two">
                <Stepper label="Quantity" value={quantity} onValue={setQuantity} />
                <Text label="Full weight" unit="g" inputMode="decimal" value={weight} onValue={setWeight} />
              </div>
              <Segmented
                label="Condition"
                value={used}
                onValue={setUsed}
                options={[
                  { value: 'full', label: 'New' },
                  { value: 'open', label: 'Already started' },
                ]}
              />
              {used === 'open' && <Text label="Filament left" unit="g" inputMode="decimal" value={left} onValue={setLeft} autofocus />}
              {!!racks.value?.length && <Select label="Rack" value={rack} onValue={setRack} options={[['', 'Not in a rack'], ...racks.value.map((r): [string, string] => [String(r.id), r.name])]} />}
              <Toggle label="Loaded in a printer" on={loaded} onChange={setLoaded} />
            </>
          )}
        </form>
      )}
      {!start && <PrintSettings f={f} />}
      {!start && isAdmin.value && (
        <div class="menu">
          <button type="button" onClick={() => open({ kind: 'edit-filament', filament: f, done: (n) => ((changed.value += 1), swap({ kind: 'filament', filament: n })) })}>
            <Pencil /> Edit in the catalog
          </button>
          <button
            type="button"
            class="bad"
            onClick={() =>
              open({
                kind: 'confirm',
                title: 'Remove from the catalog?',
                text: 'Nobody can pick it anymore. Spools that already use it are kept.',
                action: 'Remove',
                run: async () => {
                  await api('DELETE', `/catalog/${f.id}`)
                  changed.value++
                },
              })
            }
          >
            <Trash2 /> Remove from the catalog
          </button>
        </div>
      )}
    </Sheet>
  )
}

// ---- admin editor ----

const NUMBERS: [keyof Filament, string, string][] = [
  ['nozzle_min', 'Nozzle min', '°C'], ['nozzle_max', 'Nozzle max', '°C'], ['bed_min', 'Bed min', '°C'], ['bed_max', 'Bed max', '°C'],
  ['dry_temp', 'Drying', '°C'], ['dry_hours', 'Drying time', 'h'], ['fan_min', 'Fan min', '%'], ['fan_max', 'Fan max', '%'],
  ['flow_max', 'Max flow', 'mm³/s'], ['speed_max', 'Max speed', 'mm/s'], ['chamber_min', 'Chamber min', '°C'], ['chamber_max', 'Chamber max', '°C'],
  ['density', 'Density', 'g/cm³'], ['td', 'Transmission', 'mm'], ['weight_g', 'Net weight', 'g'], ['spool_g', 'Empty spool', 'g'],
]
const DECIMAL = ['density', 'td', 'flow_max']

export function EditFilamentSheet({ f, done }: { f?: Filament; done?: (f: Filament) => void }) {
  const [text, setText] = useState({ brand: f?.brand ?? '', material: f?.material ?? 'PLA', type: f?.type ?? '', name: f?.name ?? '' })
  const [colors, setColors] = useState(f?.colors.map((c) => c.toLowerCase()) ?? ['#1e56d6'])
  const [finishes, setFinishes] = useState(f?.finishes ?? [])
  const [discontinued, setDiscontinued] = useState(!!f?.discontinued)
  const [n, setN] = useState<Record<string, string>>(() => Object.fromEntries(NUMBERS.map(([k]) => [k, f?.[k] ? String(f[k]) : k === 'weight_g' ? '1000' : ''])))
  const [busy, run] = useBusy()
  const save = (e: Event) => {
    e.preventDefault()
    run(async () => {
      const body: Record<string, unknown> = { ...text, colors, finishes, discontinued, diameter: f?.diameter ?? 1.75 }
      for (const [k, label] of NUMBERS) {
        if (!n[k].trim()) continue
        const v = num(n[k])
        if (!(v >= 0)) throw new Error(`${label} is not a number`)
        body[k] = DECIMAL.includes(k) ? v : Math.round(v)
      }
      const saved = await api<Filament>(f ? 'PUT' : 'POST', f ? `/catalog/${f.id}` : '/catalog', body)
      await close(1)
      done?.(saved)
      loadFacets().catch(() => {})
      toast(f ? 'Filament saved' : 'Filament added to the catalog')
    })
  }
  const set = (k: keyof typeof text) => (v: string) => setText({ ...text, [k]: v })
  return (
    <Sheet
      title={f ? 'Edit filament' : 'New filament'}
      footer={
        <Btn kind="main" class="grow" type="submit" form="edit-filament" busy={busy}>
          Save
        </Btn>
      }
    >
      <form id="edit-filament" onSubmit={save}>
        <div class="two">
          <Text label="Brand" required maxLength={60} value={text.brand} onValue={set('brand')} list="brands" />
          <Text label="Material" required maxLength={20} value={text.material} onValue={set('material')} list="materials" />
        </div>
        <datalist id="brands">{facets.value?.brands.map((b) => <option key={b} value={b} />)}</datalist>
        <datalist id="materials">{facets.value?.materials.map((b) => <option key={b} value={b} />)}</datalist>
        <div class="two">
          <Text label="Type" required maxLength={80} value={text.type} onValue={set('type')} placeholder="PLA Matte" />
          <Text label="Color name" required maxLength={100} value={text.name} onValue={set('name')} />
        </div>
        <Field label="Colors" hint="Several for multicolor or gradient filament.">
          {(id) => (
            <div class="palette">
              {colors.map((c, i) => (
                <input key={i} id={i ? undefined : id} aria-label={`Color ${i + 1}`} type="color" value={c} onInput={(e) => setColors(colors.map((x, j) => (j === i ? e.currentTarget.value : x)))} />
              ))}
              {colors.length < 8 && (
                <button type="button" class="round" aria-label="Add a color" onClick={() => setColors([...colors, '#ffffff'])}>
                  <Plus />
                </button>
              )}
              {colors.length > 1 && (
                <button type="button" class="round" aria-label="Remove the last color" onClick={() => setColors(colors.slice(0, -1))}>
                  <X />
                </button>
              )}
            </div>
          )}
        </Field>
        <Checks label="Finish" options={(facets.value?.finishes ?? []).map((x) => [x, null])} value={finishes} onValue={setFinishes} />
        <div class="two">
          {NUMBERS.map(([k, label, unit]) => (
            <Text key={k} label={label} unit={unit} inputMode="decimal" value={n[k]} onValue={(v) => setN({ ...n, [k]: v })} />
          ))}
        </div>
        <Toggle label="Discontinued" on={discontinued} onChange={setDiscontinued} />
      </form>
    </Sheet>
  )
}

