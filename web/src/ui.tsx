import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Check, Minus, Plus, Search, X } from 'lucide-preact'
import { FAMILY_SWATCH, paint } from './color'
import { finishLayers } from './finish'
import { attempt, closeTop, dismiss, smooth, toasts } from './store'

// Browsers honor autofocus on page load and when a dialog opens, not when content changes.
export const focusOnce = (el: HTMLInputElement | null) => {
  if (el && !el.dataset.seen) {
    el.dataset.seen = '1'
    el.focus()
  }
}

export function Spin({ colors, finishes, size = 44 }: { colors: string[]; finishes?: string[]; size?: number }) {
  return <span class="spin" style={{ background: finishLayers(finishes, colors) + paint(colors, smooth({ finishes })), width: `${size}px`, height: `${size}px` }} aria-hidden="true" />
}

export function Bar({ colors, smooth: blend, value }: { colors: string[]; smooth?: boolean; value: number }) {
  const pct = Math.min(100, Math.max(0, value * 100))
  return (
    <span class="bar" aria-hidden="true">
      <span style={{ width: `${pct}%`, background: paint(colors, !!blend, true) }} />
    </span>
  )
}

export function Sheet({ title, children, side, footer, still }: { title: string; children: ComponentChildren; side?: boolean; footer?: ComponentChildren; still?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      class={`sheet ${side ? 'side' : ''} ${still ? 'still' : ''}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        closeTop()
      }}
      onPointerDown={(e) => e.target === ref.current && closeTop()}
    >
      <div class="sheet-in">
        <header>
          <h2>{title}</h2>
          <button type="button" class="icon" aria-label="Close" onClick={closeTop}>
            <X />
          </button>
        </header>
        <div class="sheet-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>
  )
}

/** Submits once at a time and shows progress on the button. */
export function useBusy(): [boolean, (fn: () => Promise<unknown>) => Promise<void>] {
  const [busy, set] = useState(false)
  const lock = useRef(false)
  return [
    busy,
    async (fn) => {
      if (lock.current) return
      lock.current = true
      set(true)
      await attempt(fn)
      lock.current = false
      set(false)
    },
  ]
}

type BtnProps = JSX.IntrinsicElements['button'] & { kind?: 'main' | 'plain' | 'danger' | 'ghost'; busy?: boolean }
export function Btn({ kind = 'plain', busy, children, class: cls, disabled, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} class={`btn ${kind} ${cls ?? ''}`} disabled={disabled || busy} aria-busy={busy}>
      {children}
    </button>
  )
}

export function Chip({ on, children, ...rest }: JSX.IntrinsicElements['button'] & { on?: boolean }) {
  return (
    <button type="button" {...rest} class={on ? 'chip on' : 'chip'} aria-pressed={!!on}>
      {children}
    </button>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ComponentChildren }) {
  const id = useId()
  return (
    <div class="field">
      <label for={id}>{label}</label>
      {children(id)}
      {hint && <p class="hint">{hint}</p>}
    </div>
  )
}

export function Text({ label, hint, value, onValue, unit, ...rest }: Omit<JSX.IntrinsicElements['input'], 'label'> & { label: string; hint?: string; value: string; onValue: (v: string) => void; unit?: string; list?: string }) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <span class="input">
          <input id={id} ref={rest.autofocus ? focusOnce : undefined} autoComplete="off" {...(rest as object)} value={value} onInput={(e) => onValue(e.currentTarget.value)} />
          {unit && <span class="unit">{unit}</span>}
        </span>
      )}
    </Field>
  )
}

export function Select({ label, value, onValue, options }: { label: string; value: string; onValue: (v: string) => void; options: [string, string][] }) {
  return (
    <Field label={label}>
      {(id) => (
        <span class="input select">
          <select id={id} value={value} onChange={(e) => onValue(e.currentTarget.value)}>
            {options.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </span>
      )}
    </Field>
  )
}

export function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="toggle">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.currentTarget.checked)} />
    </label>
  )
}

export function Stepper({ label, value, onValue, min = 1, max = 50 }: { label: string; value: number; onValue: (v: number) => void; min?: number; max?: number }) {
  return (
    <div class="field">
      <span class="label">{label}</span>
      <div class="stepper" role="group" aria-label={label}>
        <button type="button" aria-label="Less" disabled={value <= min} onClick={() => onValue(value - 1)}>
          <Minus />
        </button>
        <output>{value}</output>
        <button type="button" aria-label="More" disabled={value >= max} onClick={() => onValue(value + 1)}>
          <Plus />
        </button>
      </div>
    </div>
  )
}

export function Segmented<T extends string>({ label, value, onValue, options }: { label: string; value: T; onValue: (v: T) => void; options: { value: T; label: string; icon?: ComponentChildren }[] }) {
  return (
    <div class="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} aria-label={o.icon ? o.label : undefined} title={o.icon ? o.label : undefined} onClick={() => onValue(o.value)}>
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  )
}

export function SearchBox({ value, onValue, placeholder, auto }: { value: string; onValue: (v: string) => void; placeholder: string; auto?: boolean }) {
  return (
    <div class="search">
      <Search />
      <input type="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" spellcheck={false} autofocus={auto} ref={auto ? focusOnce : undefined} placeholder={placeholder} aria-label={placeholder} value={value} onInput={(e) => onValue(e.currentTarget.value)} />
      {value && (
        <button type="button" class="icon" aria-label="Clear search" onClick={() => onValue('')}>
          <X />
        </button>
      )}
    </div>
  )
}

export function FamilyPicker({ value, onValue }: { value: string[]; onValue: (v: string[]) => void }) {
  return (
    <div class="families">
      {Object.entries(FAMILY_SWATCH).map(([name, color]) => {
        const on = value.includes(name)
        return (
          <button key={name} type="button" aria-pressed={on} class={on ? 'on' : ''} onClick={() => onValue(on ? value.filter((x) => x !== name) : [...value, name])}>
            <i style={{ background: color }}>{on && <Check style={{ color: ['white', 'yellow', 'beige'].includes(name) ? '#000' : '#fff' }} />}</i>
            {name}
          </button>
        )
      })}
    </div>
  )
}

export function Skeletons({ n = 8, class: cls = 'card row' }: { n?: number; class?: string }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} class={`${cls} skeleton`} aria-hidden="true">
          <span class="spin" />
          <span class="lines">
            <span />
            <span />
          </span>
        </div>
      ))}
    </>
  )
}

export function Empty({ title, text, children }: { title: string; text: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <h2>{title}</h2>
      <p>{text}</p>
      {children && <div class="actions">{children}</div>}
    </div>
  )
}

export function Toasts() {
  const ref = useRef<HTMLDivElement>(null)
  const list = toasts.value
  useEffect(() => {
    // Showing it again puts it above any dialog opened since.
    const el = ref.current!
    if (el.matches(':popover-open')) el.hidePopover()
    if (list.length) el.showPopover()
  }, [list])
  return (
    <div ref={ref} class="toasts" popover="manual" role="status">
      {list.map((t) => (
        <div key={t.id} class={t.bad ? 'toast bad' : 'toast'}>
          <span>{t.text}</span>
          {t.actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={() => {
                dismiss(t.id)
                a.run()
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

/** Value that only follows its input after a pause in typing. */
export function useDebounced<T>(value: T, ms = 160): T {
  const [v, set] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => set(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export const finePointer = matchMedia('(pointer: fine)').matches
export const date = (s: string) => new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
