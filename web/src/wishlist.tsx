import { useState } from 'preact/hooks'
import { ExternalLink, PackageCheck, Trash2 } from 'lucide-preact'
import { api, type Spool, type Wish } from './api'
import { attempt, CURRENCY, close, go, maker, money, num, open, putSpools, refresh, setWishes, smooth, title, toast, wishes } from './store'
import { Btn, Empty, Sheet, Skeletons, Spin, Stepper, Text, Toggle, useBusy } from './ui'
import { PrintSettings } from './spool'

export async function receive(w: Wish, quantity = w.quantity) {
  const added = await api<Spool[]>('POST', `/wishlist/${w.id}/receive`, { quantity })
  putSpools(added)
  setWishes((l) => (quantity >= w.quantity ? l.filter((x) => x.id !== w.id) : l.map((x) => (x.id === w.id ? { ...x, quantity: x.quantity - quantity } : x))))
  toast(`${added.length} ${added.length === 1 ? 'spool' : 'spools'} added to your inventory`)
}

export function Wishlist() {
  const list = wishes.value?.slice().sort((a, b) => b.priority - a.priority || b.id - a.id)
  const priced = list?.filter((w) => w.price !== null) ?? []
  const count = (l: Wish[]) => l.reduce((n, w) => n + w.quantity, 0)
  const without = count(list ?? []) - count(priced)
  return (
    <main class="page">
      <div class="top">
        <h1>Wishlist</h1>
      </div>
      {!!priced.length && (
        <p class="total">
          <strong>{money(priced.reduce((n, w) => n + w.price! * w.quantity, 0))}</strong>
          <small>
            {count(priced)} {count(priced) === 1 ? 'spool' : 'spools'}
            {without > 0 && `, plus ${without} without a price`}
          </small>
        </p>
      )}
      {!list ? (
        <div class="cards">
          <Skeletons n={5} />
        </div>
      ) : !list.length ? (
        <Empty title="Nothing on your list" text="Open a filament in the catalog and add it here. When it arrives, one tap moves it to your inventory.">
          <Btn kind="main" onClick={() => go('/catalog')}>
            Browse the catalog
          </Btn>
        </Empty>
      ) : (
        <div class="cards">
          {list.map((w) => (
            <div key={w.id} class="card row">
              <button type="button" class="hit" aria-label={`${title(w)}, ${w.color_name}`} onClick={() => open({ kind: 'wish', id: w.id })} />
              <Spin colors={w.colors} smooth={smooth(w.filament)} />
              <div class="info">
                <div class="line">
                  <strong>{title(w)}</strong>
                  {w.price !== null && <span class="left">{money(w.price * w.quantity)}</span>}
                </div>
                <div class="line sub">
                  <span>
                    {w.quantity > 1 && `${w.quantity} × `}
                    {[w.color_name, maker(w)].filter(Boolean).join(', ')}
                  </span>
                  {w.priority > 0 && <span class="tag">Soon</span>}
                </div>
              </div>
              <Btn class="over" onClick={() => attempt(() => receive(w))}>
                <PackageCheck /> Got it
              </Btn>
            </div>
          ))}
        </div>
      )}
    </main>
  )
}

export function WishSheet({ id }: { id: number }) {
  const w = wishes.value?.find((x) => x.id === id)
  const [quantity, setQuantity] = useState(w?.quantity ?? 1)
  const [soon, setSoon] = useState(!!w?.priority)
  const [url, setUrl] = useState(w?.url ?? '')
  const [price, setPrice] = useState(w?.price == null ? '' : String(w.price))
  const [notes, setNotes] = useState(w?.notes ?? '')
  const [busy, run] = useBusy()
  if (!w) return <Sheet title="Wish" side><p class="hint">This is no longer on your list.</p></Sheet>
  const badPrice = price.trim() !== '' && !(num(price) >= 0)
  const save = (e: Event) => {
    e.preventDefault()
    if (badPrice) return
    run(async () => {
      const n = await api<Wish>('PATCH', `/wishlist/${w.id}`, { quantity, priority: soon ? 1 : 0, url, notes, price: price.trim() ? num(price) : null })
      setWishes((l) => l.map((x) => (x.id === n.id ? n : x)))
      await close()
    })
  }
  return (
    <Sheet
      title={title(w)}
      side
      footer={
        <>
          <Btn
            onClick={() =>
              run(async () => {
                await close()
                await receive(w)
                await refresh()
              })
            }
          >
            <PackageCheck /> Got it
          </Btn>
          <Btn kind="main" class="grow" type="submit" form="wish" busy={busy} disabled={badPrice}>
            Save
          </Btn>
        </>
      }
    >
      <div class="hero">
        <Spin colors={w.colors} smooth={smooth(w.filament)} size={96} />
        <div>
          <p class="big">{w.color_name}</p>
          <p>{maker(w)}</p>
          {w.url && (
            <a href={w.url} target="_blank" rel="noreferrer noopener">
              Open the shop <ExternalLink />
            </a>
          )}
        </div>
      </div>
      <form id="wish" onSubmit={save}>
        <div class="two">
          <Stepper label="Spools" value={quantity} onValue={setQuantity} />
          <Text label="Price per spool" unit={CURRENCY.symbol} inputMode="decimal" value={price} onValue={setPrice} placeholder="Optional" />
        </div>
        <Toggle label="Needed soon" hint="Kept at the top of the list." on={soon} onChange={setSoon} />
        <Text label="Shop link" type="url" inputMode="url" value={url} onValue={setUrl} placeholder="https://" maxLength={1000} />
        <div class="field">
          <label for="wish-notes">Notes</label>
          <textarea id="wish-notes" rows={3} maxLength={2000} value={notes} onInput={(e) => setNotes(e.currentTarget.value)} />
        </div>
      </form>
      <PrintSettings f={w.filament} />
      <div class="menu">
        <button
          type="button"
          class="bad"
          onClick={() =>
            attempt(async () => {
              await api('DELETE', `/wishlist/${w.id}`)
              await close()
              setWishes((l) => l.filter((x) => x.id !== w.id))
            })
          }
        >
          <Trash2 /> Remove from the list
        </button>
      </div>
    </Sheet>
  )
}
