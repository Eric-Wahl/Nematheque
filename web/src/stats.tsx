import type { ComponentChildren } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import type { Filament, Spool } from './api'
import { FAMILY_SWATCH } from './color'
import { showOnly, status, STATUSES, type Filters } from './inventory'
import { g, kg, maker, open, racks, slotCount, spools, title } from './store'
import { Bar, Btn, date, Empty, Skeletons, Spin } from './ui'
import { Wheel } from './wheel'

const sum = <T,>(list: T[], of: (x: T) => number) => list.reduce((n, x) => n + of(x), 0)
const spoolsText = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'spool' : 'spools'}`

/** Length of a weight of filament, in meters. PLA stands in when the density is unknown. */
function meters(grams: number, f: Filament) {
  const radius = (f.diameter || 1.75) / 20 // cm
  return grams / (f.density || 1.24) / (Math.PI * radius * radius) / 100
}
const length = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 100_000 ? 0 : 1)} km` : `${Math.round(m)} m`)

const LANDMARKS: [number, string][] = [
  [40_075_000, 'around the Earth'],
  [42_195, 'the length of a marathon'],
  [8_849, 'the height of Everest'],
  [330, 'the height of the Eiffel Tower'],
]
function compare(m: number) {
  const [size, name] = LANDMARKS.find(([x]) => m >= x) ?? [0, '']
  if (!size) return ''
  const n = m / size
  return `${n >= 10 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, '')} times ${name}`
}

const BENCHY = 12 // grams

export function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        <small>{note}</small>
      </dd>
    </div>
  )
}

export function More({ hidden, show }: { hidden: number; show: () => void }) {
  if (hidden <= 0) return null
  return (
    <button type="button" class="link more" onClick={show}>
      Show {hidden} more
    </button>
  )
}

type Row = { name: string; size: number; of?: number; value: string; note?: string; filter?: Partial<Filters> }

/** Longest bar first. Each row opens its spools in the inventory. */
function Bars({ title, rows }: { title: string; rows: Row[] }) {
  const [max, setMax] = useState(6)
  if (!rows.length) return null
  const top = Math.max(...rows.map((r) => r.size), 1)
  return (
    <section class="panel">
      <h2>{title}</h2>
      <ul class="bars">
        {rows.slice(0, max).map((r) => (
          <li key={r.name}>
            <button type="button" onClick={() => showOnly(r.filter ?? {})}>
              <span class="name">{r.name}</span>
              <span>
                {r.value} {r.note && <small>{r.note}</small>}
              </span>
              <i style={{ '--part': r.size / (r.of ?? top) }} />
            </button>
          </li>
        ))}
      </ul>
      <More hidden={rows.length - max} show={() => setMax(Infinity)} />
    </section>
  )
}

function tally(list: Spool[], of: (s: Spool) => string[]) {
  const out = new Map<string, Spool[]>()
  for (const s of list) for (const k of of(s)) out.set(k, [...(out.get(k) ?? []), s])
  return [...out]
}

function Shelf({ list }: { list: Spool[] }) {
  const parts = STATUSES.map((name) => [name, list.filter((s) => status(s) === name).length] as const)
  return (
    <section class="panel">
      <h2>How full they are</h2>
      <div class="stack" aria-hidden="true">
        {parts.map(([name, n]) => n > 0 && <i key={name} class={name.toLowerCase()} style={{ flexGrow: n }} />)}
      </div>
      <div class="legend">
        {parts.map(([name, n]) => (
          <button key={name} type="button" disabled={!n} onClick={() => showOnly({ status: [name] })}>
            <i class={name.toLowerCase()} /> {name} <strong>{n}</strong>
          </button>
        ))}
      </div>
    </section>
  )
}

function Families({ list }: { list: Spool[] }) {
  const names = Object.keys(FAMILY_SWATCH)
  const counts = names.map((f) => list.filter((s) => s.families.includes(f)).length)
  const top = Math.max(...counts, 1)
  const missing = names.filter((_, i) => !counts[i])
  return (
    <section class="panel">
      <h2>Colors</h2>
      <div class="columns">
        {names.map((f, i) => (
          <button key={f} type="button" disabled={!counts[i]} aria-label={`${f}: ${spoolsText(counts[i])}`} onClick={() => showOnly({ family: [f] })}>
            <span>{counts[i] || ''}</span>
            <i style={{ '--part': counts[i] / top, background: FAMILY_SWATCH[f] }} />
            <small>{f}</small>
          </button>
        ))}
      </div>
      <p class="hint">{missing.length ? `Nothing yet in ${missing.join(', ')}.` : 'You have every color family.'} A multicolor spool counts in each of its colors.</p>
    </section>
  )
}

function Strip({ title: heading, hint, list, note }: { title: string; hint: string; list: Spool[]; note: (s: Spool) => string }) {
  const [max, setMax] = useState(4)
  if (!list.length) return null
  return (
    <section class="panel">
      <div>
        <h2>{heading}</h2>
        <p class="hint">{hint}</p>
      </div>
      <ul class="picks">
        {list.slice(0, max).map((s) => (
          <li key={s.id}>
            <button type="button" class="pick" onClick={() => open({ kind: 'spool', id: s.id })}>
              <Spin colors={s.colors} finishes={s.filament.finishes} size={36} />
              <span class="info">
                <strong>{s.color_name}</strong>
                <small>{[title(s), maker(s)].filter(Boolean).join(', ')}</small>
              </span>
              <span class="left">{note(s)}</span>
            </button>
          </li>
        ))}
      </ul>
      <More hidden={list.length - max} show={() => setMax(Infinity)} />
    </section>
  )
}

const DAY = 86_400_000
const same = (s: Spool) => [s.filament.id, s.label, s.colors.join()].join('|')

function useful(list: Spool[]) {
  const twins = new Map(tally(list, (s) => [same(s)]))
  const started = (s: Spool) => ['Started', 'Low'].includes(status(s))
  const since = (s: Spool) => s.last_used_at ?? s.created_at
  return {
    noSpare: list
      .filter((s) => status(s) === 'Low' && twins.get(same(s))!.every((t) => ['Low', 'Empty'].includes(status(t))))
      .sort((a, b) => a.remaining_g - b.remaining_g),
    forgotten: list.filter((s) => started(s) && Date.now() - Date.parse(since(s)) > 90 * DAY).sort((a, b) => (since(a) < since(b) ? -1 : 1)),
    twice: [...twins.values()]
      .map((l) => l.filter(started).sort((a, b) => a.remaining_g - b.remaining_g))
      .filter((l) => l.length > 1)
      .map((l) => ({ spool: l[0], n: l.length })),
    since,
    twins,
  }
}

function MostUsed({ twins }: { twins: Map<string, Spool[]> }) {
  const rows = [...twins.values()]
    .map((l) => ({ s: l[0], used: sum(l, (s) => s.initial_g - s.remaining_g), n: l.length }))
    .filter((r) => r.used > 0)
    .sort((a, b) => b.used - a.used)
    .slice(0, 5)
  if (!rows.length) return null
  return (
    <section class="panel">
      <h2>Most used</h2>
      <ol class="picks">
        {rows.map(({ s, used, n }) => (
          <li key={s.id}>
            <button type="button" class="pick" onClick={() => open({ kind: 'spool', id: s.id })}>
              <Spin colors={s.colors} finishes={s.filament.finishes} size={36} />
              <span class="info">
                <strong>{s.color_name}</strong>
                <small>{[title(s), maker(s), n > 1 && spoolsText(n)].filter(Boolean).join(', ')}</small>
                <Bar colors={s.colors} value={used / rows[0].used} />
              </span>
              <span class="left">{kg(used)}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}

const Page = ({ children }: { children: ComponentChildren }) => (
  <main class="page stats">
    <div class="top">
      <h1>Stats</h1>
    </div>
    {children}
  </main>
)

export function Stats() {
  const list = spools.value
  const extra = useMemo(() => useful(list ?? []), [list])
  if (!list)
    return (
      <Page>
        <div class="cards">
          <Skeletons n={6} />
        </div>
      </Page>
    )
  if (!list.length)
    return (
      <Page>
        <Empty title="Nothing to count yet" text="Your stats appear here once you have added a few spools.">
          <Btn kind="main" onClick={() => open({ kind: 'add' })}>
            Add a spool
          </Btn>
        </Empty>
      </Page>
    )

  const left = sum(list, (s) => s.remaining_g)
  const used = sum(list, (s) => s.initial_g - s.remaining_g)
  const long = sum(list, (s) => meters(s.remaining_g, s.filament))
  const byWeight = (key: 'material', of: (s: Spool) => string): Row[] =>
    tally(list, (s) => [of(s)])
      .map(([name, l]) => ({ name, size: sum(l, (s) => s.remaining_g), value: kg(sum(l, (s) => s.remaining_g)), note: spoolsText(l.length), filter: { [key]: [name] } }))
      .sort((a, b) => b.size - a.size)
  const byCount = (key: 'brand' | 'finish', of: (s: Spool) => string[]): Row[] =>
    tally(list, of)
      .map(([name, l]) => ({ name: name === 'Generic' ? 'Other brands' : key === 'finish' ? name[0].toUpperCase() + name.slice(1) : name, size: l.length, value: spoolsText(l.length), note: kg(sum(l, (s) => s.remaining_g)), filter: { [key]: [name] } }))
      .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))

  return (
    <Page>
      <dl class="figures">
        <Figure label="On the shelf" value={kg(left)} note={`in ${spoolsText(list.length)}`} />
        <Figure label="Length of filament" value={length(long)} note={compare(long) || 'still on the spools'} />
        <Figure label="Benchies to go" value={Math.floor(left / BENCHY).toLocaleString('en')} note={`at ${BENCHY} g each`} />
        <Figure label="Already printed" value={kg(used)} note={`${length(sum(list, (s) => meters(s.initial_g - s.remaining_g, s.filament)))}, from these spools`} />
      </dl>
      <Shelf list={list} />
      <div class="pair">
        <Bars title="Materials" rows={byWeight('material', (s) => s.filament.material)} />
        <Bars title="Top brands" rows={byCount('brand', (s) => [s.filament.brand])} />
      </div>
      <Families list={list} />
      <div class="pair">
        <Strip title="Almost gone, no spare" hint="Buy these again before a long print." list={extra.noSpare} note={(s) => g(s.remaining_g)} />
        <Strip title="Forgotten" hint="Open, but not used for over 3 months. Worth drying first." list={extra.forgotten} note={(s) => date(extra.since(s))} />
        <Strip title="Open more than once" hint="Finish one before starting another." list={extra.twice.map((t) => t.spool)} note={(s) => `${extra.twice.find((t) => t.spool === s)!.n} open`} />
        <MostUsed twins={extra.twins} />
        <Bars title="Finishes" rows={byCount('finish', (s) => s.filament.finishes ?? [])} />
        <Bars
          title="Racks"
          rows={(racks.value ?? []).map((r) => {
            const n = list.filter((s) => s.rack_id === r.id).length
            return { name: r.name, size: n, of: slotCount(r), value: `${n} of ${slotCount(r)}`, filter: { rack: [String(r.id)] } }
          })}
        />
      </div>
      {left > 0 && (
        <section class="finale">
          <h2>The whole collection</h2>
          <Wheel spools={list} />
        </section>
      )}
    </Page>
  )
}
