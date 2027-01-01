import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { api, type Spool, type User } from './api'
import { PrintSheet } from './print'
import { WeightForm } from './spool'
import { attempt, close, g, maker, patchSpool, spools, title, toast, user } from './store'
import { Segmented, Sheet, Spin } from './ui'

type Panel = User['scan_opens']
const PANELS: { value: Panel; label: string }[] = [
  { value: 'print', label: 'Log a print' },
  { value: 'weigh', label: 'Weigh' },
]

/** What a scanned label or a tapped tag opens: two panels, the preferred one first. */
export function ScanSheet({ id }: { id: number }) {
  const [panel, setPanel] = useState<Panel>(user.value?.scan_opens ?? 'print')
  const [moved, setMoved] = useState(false)
  const s = spools.value?.find((x) => x.id === id)
  const choice = <Segmented label="What to do with this spool" value={panel} onValue={(v) => (setPanel(v), setMoved(true))} options={PANELS} />
  if (!s) return <Sheet title="Scanned spool"><p class="hint">This spool is no longer in your inventory.</p></Sheet>
  return panel === 'print' ? <PrintSheet id={id} choice={choice} still={moved} /> : <WeighSheet s={s} choice={choice} still={moved} />
}

function WeighSheet({ s, choice, still }: { s: Spool; choice: ComponentChildren; still: boolean }) {
  const [before] = useState({ remaining_g: s.remaining_g, weighed_at: s.weighed_at })
  const done = async (now?: Spool) => {
    await close()
    if (now)
      toast(`${title(now)} ${now.color_name}: ${g(now.remaining_g)} left`, {
        actions: [{ label: 'Undo', run: () => attempt(() => patchSpool(now.id, before)) }],
      })
  }
  return (
    <WeightForm s={s} done={done}>
      {(form, submit) => (
        <Sheet title="Scanned spool" footer={submit} still={still}>
          {choice}
          <div class="use">
            <Spin colors={s.colors} finishes={s.filament.finishes} size={44} />
            <div class="info">
              <strong>{title(s)}</strong>
              <small>{[s.color_name, maker(s)].filter(Boolean).join(', ')}</small>
            </div>
            <span class="left">{g(s.remaining_g)}</span>
          </div>
          {form}
        </Sheet>
      )}
    </WeightForm>
  )
}

/** In Settings. Saved on the account, so a scan does the same on every device. */
export function ScanSetting() {
  const save = (scan_opens: Panel) =>
    attempt(async () => {
      const was = user.value!
      user.value = { ...was, scan_opens }
      try {
        user.value = await api<User>('PATCH', '/me', { scan_opens })
      } catch (e) {
        user.value = was
        throw e
      }
    })
  return (
    <section class="block">
      <div>
        <h2>Labels and tags</h2>
        <p class="hint">What opens first when you scan a QR label or tap an NFC tag. The other one is always a tap away.</p>
      </div>
      <Segmented label="A scan opens" value={user.value?.scan_opens ?? 'print'} onValue={save} options={PANELS} />
    </section>
  )
}
