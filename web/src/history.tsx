import { useEffect, useMemo, useState } from 'preact/hooks'
import { ExternalLink, Trash2 } from 'lucide-preact'
import { api, type Print, type PrintedFrom, type Spool, type User } from './api'
import { paint } from './color'
import { attempt, closeTop, g, close, kg, loadPrints, num, open, prints, putSpools, setPrints, spools, toast, user } from './store'
import { Figure, More } from './stats'
import { Btn, Chip, Empty, SearchBox, Sheet, Skeletons, Spin, Text, Toggle, useBusy } from './ui'

const sum = <T,>(list: T[], of: (x: T) => number) => list.reduce((n, x) => n + of(x), 0)
const weight = (p: Print) => sum(p.spools, (s) => s.grams)
const exact = (n: number) => `${+n.toFixed(1)} g`
const printsText = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'print' : 'prints'}`
const month = (s: string) => new Date(s).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
const day = (s: string) => {
  const d = new Date(s)
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}
const site = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return 'the model'
  }
}
const made = (s: PrintedFrom) => [s.color_name, s.name].filter(Boolean).join(' ')
const from = (p: Print) => (p.spools.length > 2 ? `${p.spools.length} spools` : p.spools.map(made).join(' and '))

// ---- the optional fields, shared with the sheet that logs a print ----

export type Details = { title: string; url: string; description: string; day: string; failed: boolean }

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const newDetails = (p?: Print): Details => ({
  title: p?.title ?? '',
  url: p?.url ?? '',
  description: p?.description ?? '',
  day: localDay(p ? new Date(p.printed_at) : new Date()),
  failed: !!p?.failed,
})

/** What the API expects. The time of day is kept when only the date changes. */
export function detailsBody(d: Details, was = new Date()) {
  const url = d.url.trim()
  const at = new Date(was)
  if (d.day && d.day !== localDay(was)) {
    const [y, m, n] = d.day.split('-').map(Number)
    at.setFullYear(y, m - 1, n)
  }
  return { title: d.title, description: d.description, failed: d.failed, url: url && !/^https?:\/\//i.test(url) ? `https://${url}` : url, printed_at: at.toISOString() }
}

export function DetailFields({ value, onValue }: { value: Details; onValue: (fn: (d: Details) => Details) => void }) {
  const set = (part: Partial<Details>) => onValue((all) => ({ ...all, ...part }))
  return (
    <>
      <Text label="Title" value={value.title} onValue={(title) => set({ title })} placeholder="Optional" maxLength={120} />
      <Text label="Link to the model" inputMode="url" autoCapitalize="off" spellcheck={false} value={value.url} onValue={(url) => set({ url })} placeholder="Optional" maxLength={990} />
      <div class="field">
        <label for="print-description">Description</label>
        <textarea id="print-description" rows={3} maxLength={4000} placeholder="Optional" value={value.description} onInput={(e) => set({ description: e.currentTarget.value })} />
      </div>
      <Text label="Date" type="date" required max={localDay(new Date())} value={value.day} onValue={(d) => set({ day: d })} />
      <Toggle label="The print failed" on={value.failed} onChange={(failed) => set({ failed })} />
    </>
  )
}

// ---- the page ----

function Spins({ of, size }: { of: PrintedFrom[]; size: number }) {
  return (
    <span class="spins">
      {of.slice(0, 3).map((s) => (
        <Spin key={s.id} colors={s.colors} finishes={s.finishes} size={of.length > 1 ? Math.round(size * 0.75) : size} />
      ))}
    </span>
  )
}

/** The filament of a month, in its own colors. */
function Strip({ list }: { list: Print[] }) {
  const used = new Map<string, { s: PrintedFrom; grams: number }>()
  for (const s of list.flatMap((p) => p.spools)) {
    const key = s.colors.join()
    used.set(key, { s, grams: (used.get(key)?.grams ?? 0) + s.grams })
  }
  return (
    <div class="stack" aria-hidden="true">
      {[...used.values()]
        .sort((a, b) => b.grams - a.grams)
        .map(({ s, grams }) => (
          <i key={s.colors.join()} title={`${s.color_name}: ${g(grams)}`} style={{ flexGrow: grams, background: paint(s.colors, s.finishes.includes('gradient'), true) }} />
        ))}
    </div>
  )
}

function Row({ p }: { p: Print }) {
  return (
    <div class="card row printed">
      <button type="button" class="hit" aria-label={`${p.title || 'Untitled print'}, ${day(p.printed_at)}`} onClick={() => open({ kind: 'job', id: p.id })} />
      <Spins of={p.spools} size={44} />
      <div class="info">
        <div class="line">
          <strong class={p.title ? '' : 'untitled'}>{p.title || 'Untitled'}</strong>
        </div>
        <div class="line sub">
          <span>{[new Date(p.printed_at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }), from(p)].filter(Boolean).join(', ')}</span>
          {p.failed && <span class="tag failed">Failed</span>}
        </div>
        {p.description && <small class="about">{p.description}</small>}
      </div>
      {p.url && (
        <a class="icon over" href={p.url} target="_blank" rel="noreferrer noopener" aria-label={`Open on ${site(p.url)}`} title={site(p.url)}>
          <ExternalLink />
        </a>
      )}
      <span class="left">{g(weight(p))}</span>
    </div>
  )
}

const STEP = 120

export function History() {
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'' | 'failed' | 'untitled'>('')
  const [max, setMax] = useState(STEP)
  const list = prints.value
  useEffect(() => {
    attempt(loadPrints)
  }, [])

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return (list ?? []).filter((p) => {
      if ((only === 'failed' && !p.failed) || (only === 'untitled' && p.title)) return false
      if (!words.length) return true
      const all = [p.title, p.description, p.url, ...p.spools.flatMap((s) => [s.name, s.brand, s.color_name])].join(' ').toLowerCase()
      return words.every((w) => all.includes(w))
    })
  }, [list, q, only])

  const months = new Map<string, Print[]>()
  for (const p of shown) {
    const m = month(p.printed_at)
    months.set(m, [...(months.get(m) ?? []), p])
  }

  const failed = list?.filter((p) => p.failed) ?? []
  const untitled = list?.filter((p) => !p.title) ?? []
  const now = list?.filter((p) => month(p.printed_at) === month(new Date().toISOString())) ?? []
  const biggest = list?.reduce<Print | null>((a, p) => (!a || weight(p) > weight(a) ? p : a), null)
  let room = max

  return (
    <main class="page">
      <div class="top">
        <h1>Print history</h1>
      </div>
      {!list ? (
        <div class="cards">
          <Skeletons n={6} />
        </div>
      ) : !list.length ? (
        <Empty title="No prints yet" text="Every print you log from now on is kept here. The weight is enough, the rest can wait.">
          <Btn kind="main" onClick={() => open({ kind: 'print' })}>
            Log a print
          </Btn>
        </Empty>
      ) : (
        <>
          <dl class="figures">
            <Figure label="Printed" value={kg(sum(list, weight))} note={`in ${printsText(list.length)}`} />
            <Figure label="This month" value={kg(sum(now, weight))} note={`in ${printsText(now.length)}`} />
            <Figure label="Success rate" value={`${Math.floor((1 - failed.length / list.length) * 100)}%`} note={failed.length ? `${failed.length} failed, ${kg(sum(failed, weight))} lost` : 'none failed'} />
            <Figure label="Biggest print" value={kg(weight(biggest!))} note={biggest!.title || day(biggest!.printed_at)} />
          </dl>
          <SearchBox value={q} onValue={setQ} placeholder="Search your prints" />
          {(!!failed.length || !!untitled.length) && (
            <div class="chips">
              {!!failed.length && (
                <Chip on={only === 'failed'} onClick={() => setOnly(only === 'failed' ? '' : 'failed')}>
                  Failed <small>{failed.length}</small>
                </Chip>
              )}
              {!!untitled.length && (
                <Chip on={only === 'untitled'} onClick={() => setOnly(only === 'untitled' ? '' : 'untitled')}>
                  Untitled <small>{untitled.length}</small>
                </Chip>
              )}
            </div>
          )}
          {[...months].map(([name, all]) => {
            const rows = all.slice(0, Math.max(0, room))
            room -= rows.length
            return (
              rows.length > 0 && (
                <section key={name} class="month">
                  <header>
                    <h2>{name}</h2>
                    <small>
                      {kg(sum(all, weight))} in {printsText(all.length)}
                    </small>
                  </header>
                  <Strip list={all} />
                  <div class="cards">
                    {rows.map((p) => (
                      <Row key={p.id} p={p} />
                    ))}
                  </div>
                </section>
              )
            )
          })}
          {!shown.length && <p class="hint nothing">No print matches.</p>}
          <More hidden={shown.length - max} show={() => setMax(max + STEP)} />
        </>
      )}
    </main>
  )
}

/** On the page of a spool. */
export function SpoolPrints({ id }: { id: number }) {
  const on = !!user.value?.print_history
  useEffect(() => {
    if (on && !prints.value) attempt(loadPrints)
  }, [on])
  const list = prints.value?.filter((p) => p.spools.some((s) => s.spool_id === id)) ?? []
  if (!on || !list.length) return null
  return (
    <section>
      <h3>Latest prints</h3>
      <div class="picks">
        {list.slice(0, 4).map((p) => (
          <button key={p.id} type="button" class="pick" onClick={() => open({ kind: 'job', id: p.id })}>
            <span class="info">
              <strong class={p.title ? '' : 'untitled'}>{p.title || 'Untitled'}</strong>
              <small>
                {day(p.printed_at)}
                {p.failed && ', failed'}
              </small>
            </span>
            <span class="left">{g(sum(p.spools.filter((s) => s.spool_id === id), (s) => s.grams))}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

// ---- one print ----

/** True when the weight of the spool was set by hand after the print: it already accounts for it. */
const weighedSince = (p: Print, s?: Spool) => !!s?.weighed_at && Date.parse(s.weighed_at) > Date.parse(p.created_at)
const live = (s: PrintedFrom) => spools.value?.find((x) => x.id === s.spool_id)

export function JobSheet({ id }: { id: number }) {
  const p = prints.value?.find((x) => x.id === id)
  useEffect(() => {
    if (!p) attempt(loadPrints)
  }, [])
  if (!p) return <Sheet title="Print" side>{prints.value ? <p class="hint">This print is no longer in your history.</p> : <Skeletons n={3} class="pick" />}</Sheet>
  return <JobForm key={p.id} p={p} />
}

function JobForm({ p }: { p: Print }) {
  const [details, setDetails] = useState(() => newDetails(p))
  const [typed, setTyped] = useState<Record<number, string>>({})
  const [choice, setChoice] = useState<Record<number, boolean>>({})
  const [busy, run] = useBusy()

  const rows = p.spools.map((s) => {
    const text = typed[s.id] ?? String(s.grams)
    const value = Math.round(num(text) * 10) / 10
    const ok = value > 0 && value <= 20000
    const changed = ok && value !== s.grams
    const spool = live(s)
    const left = spool ? Math.max(0, Math.round((spool.remaining_g + s.taken_g - value) * 10) / 10) : 0
    const ask = changed && !!spool && left !== spool.remaining_g
    const since = weighedSince(p, spool)
    return { s, text, value, ok, changed, spool, left, ask, since, update: choice[s.id] ?? !since }
  })
  const ready = rows.every((r) => r.ok) && !!details.day

  const save = (e: Event) => {
    e.preventDefault()
    if (!ready) return
    run(async () => {
      const r = await api<{ print: Print; spools: Spool[] }>('PATCH', `/prints/${p.id}`, {
        ...detailsBody(details, new Date(p.printed_at)),
        items: rows.filter((r) => r.changed).map((r) => ({ id: r.s.id, grams: r.value, update_spool: r.update })),
      })
      putSpools(r.spools)
      await closeTop()
      setPrints((l) => l.map((x) => (x.id === p.id ? r.print : x)))
      if (r.spools.length === 1) toast(`Saved. ${r.spools[0].color_name}: ${g(r.spools[0].remaining_g)} left`)
      else if (r.spools.length) toast(`Saved. ${r.spools.length} spools updated`)
    })
  }

  const remove = () => {
    const here = p.spools.filter((s) => live(s) && s.taken_g > 0)
    const fresh = here.filter((s) => !weighedSince(p, live(s)))
    const back = fresh.length ? fresh : here
    const many = new Set(back.map((s) => s.spool_id)).size > 1
    open({
      kind: 'confirm',
      title: 'Delete this print?',
      text: `${p.title || 'Untitled print'}, ${day(p.printed_at)}. This cannot be undone.`,
      action: 'Delete',
      ask: back.length
        ? {
            label: `Put ${exact(sum(back, (s) => s.taken_g))} back on the ${many ? 'spools' : 'spool'}`,
            hint: !fresh.length ? `Weighed after this print, so the weight is probably right already.` : fresh.length < here.length ? 'Only on the spools you have not weighed since.' : 'For a print logged by mistake.',
            on: fresh.length > 0,
          }
        : undefined,
      run: async (giveBack) => {
        putSpools(await api<Spool[]>('DELETE', `/prints/${p.id}` + (giveBack && back.length ? `?give_back=${back.map((s) => s.id).join(',')}` : '')))
        await close()
        setPrints((l) => l.filter((x) => x.id !== p.id))
      },
    })
  }

  return (
    <Sheet
      title={p.title || 'Untitled print'}
      side
      footer={
        <Btn kind="main" class="grow" type="submit" form="job" busy={busy} disabled={!ready}>
          Save
        </Btn>
      }
    >
      <div class="hero">
        <Spins of={p.spools} size={80} />
        <div>
          <p class="big">{g(weight(p))}</p>
          <p>
            {day(p.printed_at)}
            {p.failed && ', failed'}
          </p>
          {p.url && (
            <a href={p.url} target="_blank" rel="noreferrer noopener">
              Open on {site(p.url)} <ExternalLink />
            </a>
          )}
        </div>
      </div>
      <form id="job" onSubmit={save}>
        {rows.map((r) => (
          <div key={r.s.id} class="use">
            <Spin colors={r.s.colors} finishes={r.s.finishes} size={44} />
            <div class="info">
              <strong>{r.s.name}</strong>
              <small>{[r.s.color_name, r.s.brand === 'Generic' ? '' : r.s.brand].filter(Boolean).join(', ')}</small>
            </div>
            <span class="input grams">
              <input inputMode="decimal" autoComplete="off" aria-label={`Grams used from ${r.s.name} ${r.s.color_name}`} value={r.text} onInput={(e) => {
                  const text = e.currentTarget.value
                  setTyped((all) => ({ ...all, [r.s.id]: text }))
                }} />
              <span class="unit">g</span>
            </span>
            {r.ask && (
              <div class="after ask">
                <Toggle
                  label="Update the spool too"
                  hint={
                    (r.since ? `You set its weight on ${day(r.spool!.weighed_at!)}, after this print, so it is probably right already. ` : '') +
                    (r.update ? `${exact(r.spool!.remaining_g)} left becomes ${exact(r.left)}.` : `It stays at ${exact(r.spool!.remaining_g)}.`)
                  }
                  on={r.update}
                  onChange={(v) => setChoice((all) => ({ ...all, [r.s.id]: v }))}
                />
              </div>
            )}
            {r.changed && !r.spool && <small class="after">This spool is no longer in your inventory. Only the history changes.</small>}
          </div>
        ))}
        <DetailFields value={details} onValue={setDetails} />
      </form>
      <div class="menu">
        <button type="button" class="bad" onClick={remove}>
          <Trash2 /> Delete this print
        </button>
      </div>
    </Sheet>
  )
}

/** In Settings. Saved on the account, like the scan preference. */
export function HistorySetting() {
  const save = (print_history: boolean) =>
    attempt(async () => {
      const was = user.value!
      user.value = { ...was, print_history }
      try {
        user.value = await api<User>('PATCH', '/me', { print_history })
      } catch (e) {
        user.value = was
        throw e
      }
    })
  return (
    <section class="block">
      <h2>Print history</h2>
      <Toggle
        label="Keep my prints"
        hint="Logging stays as fast. Each print is also saved with its date, and you can add a title, a link and notes, right away or later. Turning it off hides the history without deleting it."
        on={!!user.value?.print_history}
        onChange={save}
      />
    </section>
  )
}
