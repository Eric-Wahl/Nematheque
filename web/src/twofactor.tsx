import { useEffect, useState } from 'preact/hooks'
import { Copy, ExternalLink, Smartphone } from 'lucide-preact'
import { api, get, type RecoveryCodes, type TwoFactor, type TwoFactorSetup } from './api'
import { copy } from './share'
import { isAdmin, toast } from './store'
import { Btn, Text, useBusy } from './ui'

type Step = { at: 'rest' } | { at: 'start' } | { at: 'scan'; setup: TwoFactorSetup } | { at: 'codes'; codes: string[] } | { at: 'confirm'; to: 'disable' | 'recovery-codes' }

export function TwoFactorBlock() {
  const [state, setState] = useState<TwoFactor | null>(null)
  const [step, setStep] = useState<Step>({ at: 'rest' })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, run] = useBusy()

  const load = () => get<TwoFactor>('/me/2fa').then(setState)
  useEffect(() => {
    load().catch((e) => toast(e.message, { bad: true }))
  }, [])
  const go = (s: Step) => {
    setPassword('')
    setCode('')
    setStep(s)
  }
  const submit = (fn: () => Promise<unknown>) => (e: Event) => {
    e.preventDefault()
    run(fn)
  }
  const passwordField = <Text label="Password" type="password" autoComplete="current-password" required autofocus value={password} onValue={setPassword} />

  if (!state || (!state.available && !state.enabled && !isAdmin.value)) return null
  return (
    <>
      <h3>Two-factor sign-in</h3>
      {step.at === 'rest' && !state.enabled && (
        <>
          <p>
            {state.available
              ? 'Ask for a code from an authenticator app, such as Authy, on top of your password.'
              : 'Not available yet: set NEMATHEQUE_SECRET_KEY on the server first. The README explains how.'}
          </p>
          {state.available && (
            <div class="actions">
              <Btn onClick={() => go({ at: 'start' })}>
                <Smartphone /> Set up
              </Btn>
            </div>
          )}
        </>
      )}
      {step.at === 'rest' && state.enabled && (
        <>
          <p>
            On. <span class={state.recovery_codes < 3 ? 'low' : ''}>{state.recovery_codes === 1 ? '1 recovery code' : `${state.recovery_codes} recovery codes`} left.</span>
          </p>
          <div class="actions">
            <Btn onClick={() => go({ at: 'confirm', to: 'recovery-codes' })}>New recovery codes</Btn>
            <Btn onClick={() => go({ at: 'confirm', to: 'disable' })}>Turn off</Btn>
          </div>
        </>
      )}
      {step.at === 'start' && (
        <form onSubmit={submit(async () => go({ at: 'scan', setup: await api<TwoFactorSetup>('POST', '/me/2fa/setup', { password }) }))}>
          {passwordField}
          <div class="actions">
            <Btn onClick={() => go({ at: 'rest' })}>Cancel</Btn>
            <Btn kind="main" type="submit" busy={busy}>
              Continue
            </Btn>
          </div>
        </form>
      )}
      {step.at === 'scan' && (
        <form
          class="panel"
          onSubmit={submit(async () => {
            const r = await api<RecoveryCodes>('POST', '/me/2fa/enable', { code })
            go({ at: 'codes', codes: r.codes })
            await load()
          })}
        >
          <p>Scan this with your authenticator app, then type the code it shows.</p>
          <svg class="qr" viewBox={`-4 -4 ${step.setup.qr_size + 8} ${step.setup.qr_size + 8}`} role="img" aria-label="QR code for your authenticator app" shape-rendering="crispEdges">
            <path d={step.setup.qr_path} />
          </svg>
          <p class="hint">
            On this device? <a href={step.setup.uri}>Open your app <ExternalLink /></a> or copy the key.
          </p>
          <output class="secret">{step.setup.secret.replace(/(.{4})(?=.)/g, '$1 ')}</output>
          <div class="actions">
            <Btn onClick={() => copy(step.setup.secret)}>
              <Copy /> Copy key
            </Btn>
          </div>
          <Text label="6-digit code" required inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onValue={setCode} />
          <div class="actions">
            <Btn onClick={() => go({ at: 'rest' })}>Cancel</Btn>
            <Btn kind="main" type="submit" busy={busy}>
              Turn on
            </Btn>
          </div>
        </form>
      )}
      {step.at === 'codes' && (
        <div class="panel">
          <p>Save these recovery codes somewhere safe, but not only on your phone. Each one signs you in once if you lose it. They will not be shown again.</p>
          <output class="secret codes">{step.codes.join('\n')}</output>
          <div class="actions">
            <Btn kind="main" onClick={() => copy(step.codes.join('\n'))}>
              <Copy /> Copy codes
            </Btn>
            <Btn onClick={() => go({ at: 'rest' })}>I saved them</Btn>
          </div>
        </div>
      )}
      {step.at === 'confirm' && (
        <form
          onSubmit={submit(async () => {
            const r = await api<RecoveryCodes | undefined>('POST', `/me/2fa/${step.to}`, { password, code })
            go(r ? { at: 'codes', codes: r.codes } : { at: 'rest' })
            if (!r) toast('Two-factor sign-in is off')
            await load()
          })}
        >
          <p>{step.to === 'disable' ? 'Your password alone will be enough to sign in.' : 'Your current recovery codes will stop working.'}</p>
          {passwordField}
          <Text label="Code from your app, or a recovery code" required autoComplete="one-time-code" autoCapitalize="none" spellcheck={false} value={code} onValue={setCode} />
          <div class="actions">
            <Btn onClick={() => go({ at: 'rest' })}>Cancel</Btn>
            <Btn kind={step.to === 'disable' ? 'danger' : 'main'} type="submit" busy={busy}>
              {step.to === 'disable' ? 'Turn off' : 'Create new codes'}
            </Btn>
          </div>
        </form>
      )}
    </>
  )
}
