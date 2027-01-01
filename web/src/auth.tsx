import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { api, ApiError, type User } from './api'
import { boot, instance, signedIn } from './store'
import { Btn, Text, Toggle } from './ui'

export const Mark = () => (
  <svg viewBox="8 6 48 50" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M21 19.5 32 11l11 8.5" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="32" cy="38.5" r="11" stroke-width="8" />
  </svg>
)

function Gate({ title, text, children }: { title: string; text?: string; children: ComponentChildren }) {
  return (
    <main class="gate">
      <div class="brand">
        <Mark /> Nêmathèque
      </div>
      <h1>{title}</h1>
      {text && <p>{text}</p>}
      {children}
    </main>
  )
}

/** Errors stay next to the button: a toast would be gone before it is read. */
function useForm() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = (fn: () => Promise<unknown>) => async (e: Event) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }
  return { busy, submit, problem: error && <p class="problem" role="alert">{error}</p> }
}

export function SignIn() {
  const [fresh, setFresh] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [asked, setAsked] = useState(false)
  const { busy, submit, problem } = useForm()
  if (asked) return <SecondStep username={username} password={password} back={() => (setAsked(false), setPassword(''))} />
  return (
    <Gate title={fresh ? 'Create your account' : 'Sign in'}>
      <form
        onSubmit={submit(async () => {
          try {
            signedIn(await api<User>('POST', fresh ? '/auth/register' : '/auth/login', { username, password }))
          } catch (e) {
            if (!(e instanceof ApiError) || e.reason !== 'two_factor_required') throw e
            setAsked(true)
          }
        })}
      >
        <Text label="Username" required autoComplete="username" autoCapitalize="none" autoCorrect="off" spellcheck={false} autofocus value={username} onValue={setUsername} />
        <Text label="Password" type="password" required autoComplete={fresh ? 'new-password' : 'current-password'} minLength={fresh ? 10 : undefined} hint={fresh ? 'At least 10 characters.' : undefined} value={password} onValue={setPassword} />
        {problem}
        <Btn kind="main" type="submit" busy={busy}>
          {fresh ? 'Create account' : 'Sign in'}
        </Btn>
      </form>
      {instance.value?.registration_open && (
        <button type="button" class="link" onClick={() => setFresh(!fresh)}>
          {fresh ? 'I already have an account' : 'Create an account'}
        </button>
      )}
    </Gate>
  )
}

function SecondStep({ username, password, back }: { username: string; password: string; back: () => void }) {
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState(false)
  const { busy, submit, problem } = useForm()
  const form = useRef<HTMLFormElement>(null)
  // The sixth digit is enough: no need to press the button.
  useEffect(() => {
    if (!recovery && /^\d{6}$/.test(code)) form.current!.requestSubmit()
  }, [code, recovery])
  return (
    <Gate title="Enter your code" text={recovery ? 'Type one of the recovery codes you saved. It works once.' : 'Open your authenticator app and type the code for Nematheque.'}>
      <form
        ref={form}
        onSubmit={submit(async () => {
          try {
            signedIn(await api<User>('POST', '/auth/login', { username, password, code }))
          } catch (e) {
            if (!recovery) setCode('')
            throw e
          }
        })}
      >
        {recovery ? (
          <Text key="recovery" label="Recovery code" required autofocus autoCapitalize="none" autoCorrect="off" spellcheck={false} value={code} onValue={setCode} placeholder="xxxx-xxxx-xxxx-xxxx" />
        ) : (
          <Text key="code" label="6-digit code" required autofocus inputMode="numeric" autoComplete="one-time-code" value={code} onValue={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))} />
        )}
        {problem}
        <Btn kind="main" type="submit" busy={busy}>
          Sign in
        </Btn>
      </form>
      <button type="button" class="link" onClick={() => (setRecovery(!recovery), setCode(''))}>
        {recovery ? 'Use my authenticator app' : 'I lost my phone'}
      </button>
      <button type="button" class="link" onClick={back}>
        Back
      </button>
    </Gate>
  )
}

export function Setup() {
  const [step, setStep] = useState(0)
  const [code, setCode] = useState('')
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [url, setUrl] = useState(location.origin)
  const [reg, setReg] = useState(false)
  const { busy, submit, problem } = useForm()
  const steps = [
    <Gate key={0} title="Set up your server" text="Enter the setup code printed in the server logs. It proves this server is yours.">
      <form
        onSubmit={submit(async () => {
          await api('POST', '/setup/check', { code })
          setStep(1)
        })}
      >
        <Text label="Setup code" required autofocus autoCapitalize="characters" spellcheck={false} value={code} onValue={setCode} hint="With Docker: docker compose logs app" />
        {problem}
        <Btn kind="main" type="submit" busy={busy}>
          Continue
        </Btn>
      </form>
    </Gate>,
    <Gate key={1} title="Create the admin account" text="The admin manages users, server settings and the catalog.">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setStep(2)
        }}
      >
        <Text label="Username" required autoComplete="username" autoCapitalize="none" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{1,31}" title="2 to 32 letters, digits, dots, dashes or underscores" value={username} onValue={setUsername} />
        <Text label="Password" type="password" required autoComplete="new-password" minLength={10} hint="At least 10 characters." autofocus value={password} onValue={setPassword} />
        <Btn kind="main" type="submit">
          Continue
        </Btn>
      </form>
    </Gate>,
    <Gate key={2} title="How will people reach it?" text="You can change both later in Settings.">
      <form
        onSubmit={submit(async () => {
          const u = await api<User>('POST', '/setup', { code, username, password, base_url: url, registration_open: reg })
          await boot()
          signedIn(u)
        })}
      >
        <Text label="Public URL" type="url" required value={url} onValue={setUrl} hint="Used to build share links." />
        <Toggle label="Let people create an account" hint="When off, only you can add users." on={reg} onChange={setReg} />
        {problem}
        <div class="actions">
          <Btn onClick={() => setStep(1)}>Back</Btn>
          <Btn kind="main" class="grow" type="submit" busy={busy}>
            Finish
          </Btn>
        </div>
      </form>
    </Gate>,
  ]
  return steps[step]
}

export function BootError({ text }: { text: string }) {
  return (
    <Gate title="Cannot connect" text={text}>
      <Btn kind="main" onClick={() => boot()}>
        Try again
      </Btn>
    </Gate>
  )
}
