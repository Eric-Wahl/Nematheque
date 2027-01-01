import type { ComponentChildren } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { ChevronRight, History, Plus, X } from 'lucide-preact'
import { api, type Spool } from './api'
import { DetailFields, detailsBody, newDetails } from './history'
import { matchText } from './inventory'
import { againBody, attempt, close, g, go, loadPrints, maker, num, open, patchSpool, prints, putSpools, removeSpools, setPrints, smooth, spools, title, toast, user, wishFor } from './store'
import { Bar, Btn, finePointer, focusOnce, SearchBox, Sheet, Skeletons, Spin, useBusy } from './ui'

const used = (s: Spool) => s.last_used_at ?? s.created_at

/** Pick a spool, type the weight, done. Several spools for a multicolor print. */
export function PrintSheet({ id, choice, still }: { id?: number; choice?: ComponentChildren; still?: boolean }) {
  const [rows, setRows] = useState<{ id: number; grams: string }[]>(id ? [{ id, grams: '' }] : [])
  const [picking, setPicking] = useState(!id)
  const [q, setQ] = useState('')
  const [details, setDetails] = useState(newDetails)
  const [more, setMore] = useState(false)
  const keeps = !!user.value?.print_history
  const [busy, run] = useBusy()
  const list = spools.value

  const choices = useMemo(
    () =>
      matchText(list ?? [], q)
        .filter((s) => s.remaining_g > 0 && !rows.some((r) => r.id === s.id))
        .sort((a, b) => +b.loaded - +a.loaded || (used(a) < used(b) ? 1 : -1)),
    [list, q, rows],
  )

  const pick = (s: Spool) => {
    setRows([...rows, { id: s.id, grams: '' }])
    setPicking(false)
    setQ('')
  }

  if (picking)
    return (
      <Sheet
        title={rows.length ? 'Add another spool' : 'Which spool did you use?'}
        footer={
          rows.length ? (
            <Btn class="grow" onClick={() => setPicking(false)}>
              Back
            </Btn>
          ) : undefined
        }
      >
        {keeps && !rows.length && (
          <button type="button" class="jump" onClick={() => go('/history')}>
            <History /> Print history <ChevronRight />
          </button>
        )}
        <SearchBox value={q} onValue={setQ} placeholder="Search your spools" auto={finePointer} />
        <div class="picks">
          {!list ? (
            <Skeletons n={5} class="pick" />
          ) : (
            choices.map((s) => (
              <button key={s.id} type="button" class="pick" onClick={() => pick(s)}>
                <Spin colors={s.colors} finishes={s.filament.finishes} size={36} />
                <span class="info">
                  <strong>{title(s)}</strong>
                  <small>{[s.color_name, maker(s)].filter(Boolean).join(', ')}</small>
                </span>
                {s.loaded && <span class="tag">Loaded</span>}
                <span class="left">{g(s.remaining_g)}</span>
              </button>
            ))
          )}
          {list && !choices.length && <p class="hint">{list.length ? 'No spool matches.' : 'Add a spool to your inventory first.'}</p>}
        </div>
      </Sheet>
    )

  const items = rows.map((r) => ({ ...r, spool: list?.find((s) => s.id === r.id), value: num(r.grams) })).filter((r) => r.spool)
  const ready = items.length > 0 && items.every((r) => r.value > 0 && r.value <= 20000)
  const total = items.reduce((n, r) => n + (r.value > 0 ? r.value : 0), 0)

  const save = (e: Event) => {
    e.preventDefault()
    if (!ready) return
    run(async () => {
      const before = items.map((r) => ({ id: r.id, remaining_g: r.spool!.remaining_g, weighed_at: r.spool!.weighed_at }))
      let saved = 0 // id in the history, when it is kept
      const after = await api<Spool[]>('POST', '/prints', { items: items.map((r) => ({ spool_id: r.id, grams: r.value })), ...(more ? detailsBody(details) : {}) }, (h) => (saved = Number(h.get('Location')?.split('/').pop() ?? 0)))
      putSpools(after)
      if (saved && prints.value) attempt(loadPrints)
      await close()
      const undo = {
        label: 'Undo',
        run: () =>
          attempt(async () => {
            if (!saved) return Promise.all(before.map(({ id, ...was }) => patchSpool(id, was)))
            putSpools(await api<Spool[]>('DELETE', `/prints/${saved}?give_back=all`))
            setPrints((l) => l.filter((p) => p.id !== saved))
          }),
      }
      const actions = saved && !more ? [undo, { label: 'Details', run: () => open({ kind: 'job', id: saved }) }] : [undo]
      const s = after[0]
      if (after.length > 1) toast(`${g(total)} logged on ${after.length} spools`, { actions })
      else if (s.remaining_g > 0) toast(`${title(s)} ${s.color_name}: ${g(s.remaining_g)} left`, { actions })
      else
        toast(`${title(s)} ${s.color_name} is empty`, {
          actions: [
            undo,
            {
              label: 'Buy again',
              run: () =>
                attempt(async () => {
                  await wishFor(againBody(s))
                  await removeSpools([s.id])
                }),
            },
          ],
        })
    })
  }

  return (
    <Sheet
      title={choice ? 'Scanned spool' : 'Log a print'}
      still={still}
      footer={
        <Btn kind="main" class="grow" type="submit" form="print" busy={busy} disabled={!ready}>
          {total > 0 ? `Take ${+total.toFixed(1)} g` : 'Enter the weight'}
        </Btn>
      }
    >
      {choice}
      <form id="print" onSubmit={save}>
        {items.map((r, i) => {
          const s = r.spool!
          const left = s.remaining_g - (r.value > 0 ? r.value : 0)
          return (
            <div key={r.id} class="use">
              <Spin colors={s.colors} finishes={s.filament.finishes} size={44} />
              <div class="info">
                <strong>{title(s)}</strong>
                <small>{[s.color_name, maker(s)].filter(Boolean).join(', ')}</small>
              </div>
              <span class="input grams">
                <input
                  autofocus={i === items.length - 1}
                  ref={i === items.length - 1 ? focusOnce : undefined}
                  inputMode="decimal"
                  enterKeyHint="done"
                  autoComplete="off"
                  aria-label={`Grams used from ${title(s)} ${s.color_name}`}
                  placeholder="0"
                  value={r.grams}
                  onInput={(e) => {
                    const grams = e.currentTarget.value
                    setRows((all) => all.map((x) => (x.id === r.id ? { ...x, grams } : x)))
                  }}
                />
                <span class="unit">g</span>
              </span>
              {items.length > 1 && (
                <button type="button" class="icon" aria-label={`Remove ${s.color_name}`} onClick={() => setRows((all) => all.filter((x) => x.id !== r.id))}>
                  <X />
                </button>
              )}
              <div class="after">
                <Bar colors={s.colors} smooth={smooth(s.filament)} value={Math.max(0, left) / s.initial_g} />
                <small class={left < 0 ? 'low' : ''}>{left < 0 ? `Only ${g(s.remaining_g)} on record. The spool will be marked empty` : `${g(left)} left`}</small>
              </div>
            </div>
          )
        })}
        <button type="button" class="link add" onClick={() => setPicking(true)}>
          <Plus /> Another spool for this print
        </button>
        {keeps &&
          (more ? (
            <DetailFields value={details} onValue={setDetails} />
          ) : (
            <button type="button" class="link add" onClick={() => setMore(true)}>
              <Plus /> Title, link, date or notes
            </button>
          ))}
      </form>
    </Sheet>
  )
}
