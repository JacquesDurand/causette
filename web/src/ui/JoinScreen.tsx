import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isDeadLink, JoinError, redeemInvitation, verifyInvitation, type JoinErrorCode } from '../accueil/join'
import { startLogin } from '../matrix/auth'
import { APP_NAME, getConfig } from '../matrix/config'
import { organizationDomain } from '../native/organization'
import { IS_NATIVE } from '../native/platform'
import { forgetJoinToken, loginHintFor, rememberDisplayName, takeJoinToken } from './joinLink'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

type Step =
  | { kind: 'checking' }
  | { kind: 'dead' }
  | { kind: 'unreachable' }
  | { kind: 'form' }
  | { kind: 'done' }

type Field = 'name' | 'username' | 'password'

const DEAD_LINK = 'Ce lien n’est plus valable. Demandez-en un nouveau à la personne qui vous a invité·e.'
const GENERIC_ERROR = 'Une erreur est survenue. Vérifiez votre connexion et réessayez.'
const FIELD_ERRORS: Record<Field, Partial<Record<JoinErrorCode | 'empty', string>>> = {
  name: { empty: 'Indiquez votre prénom.' },
  username: {
    empty: 'Choisissez un identifiant.',
    username_taken: 'Cet identifiant est déjà pris. Essayez-en un autre.',
    invalid_username:
      'Utilisez seulement des lettres sans accent, des chiffres, des points, des tirets ou des tirets bas.',
  },
  password: {
    empty: 'Choisissez un mot de passe.',
    weak_password: 'Ce mot de passe est trop simple. Choisissez-en un plus long, avec des lettres et des chiffres.',
  },
}

/** Page « Rejoindre » : ouverte depuis le lien d'invitation, elle crée le compte puis enchaîne la connexion. */
export function JoinScreen() {
  const organization = getConfig().organization
  // Hameçonnage : le domaine de l'organisation est affiché en toutes lettres, pas seulement son nom.
  const [domain] = useState(() => organizationDomain(IS_NATIVE))
  const [token] = useState(takeJoinToken) // lu une fois, puis retiré de l'adresse
  const [step, setStep] = useState<Step>(token ? { kind: 'checking' } : { kind: 'dead' })
  const [attempt, setAttempt] = useState(0)
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
  const [formError, setFormError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  const inputs = useRef<Record<Field, HTMLInputElement | null>>({ name: null, username: null, password: null })
  const stepKind = step.kind

  useEffect(() => {
    if (!token) return
    let cancelled = false
    verifyInvitation(token).then(
      () => !cancelled && setStep({ kind: 'form' }),
      (e) => {
        if (cancelled) return
        if (e instanceof JoinError && isDeadLink(e.code)) {
          forgetJoinToken()
          setStep({ kind: 'dead' })
        } else {
          setStep({ kind: 'unreachable' })
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [token, attempt])

  // Le titre prend le focus à chaque changement d'étape, pour que les lecteurs d'écran l'annoncent.
  useEffect(() => {
    if (stepKind !== 'checking') title.current?.focus()
  }, [stepKind])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !token) return
    const values = { name: name.trim(), username: username.trim().toLowerCase(), password }
    const missing = (['name', 'username', 'password'] as Field[]).filter((f) => !values[f])
    if (missing.length > 0) {
      setErrors(Object.fromEntries(missing.map((f) => [f, FIELD_ERRORS[f].empty])))
      setFormError(undefined)
      inputs.current[missing[0]]?.focus()
      return
    }
    setErrors({})
    setFormError(undefined)
    setBusy(true)
    try {
      const created = await redeemInvitation(token, values.username, values.password)
      forgetJoinToken()
      rememberDisplayName(created, values.name)
      setStep({ kind: 'done' })
      await startLogin(loginHintFor(created))
    } catch (e) {
      setBusy(false)
      const code = e instanceof JoinError ? e.code : 'unknown'
      if (isDeadLink(code)) {
        forgetJoinToken()
        return setStep({ kind: 'dead' })
      }
      const field: Field | null =
        code === 'username_taken' || code === 'invalid_username' ? 'username' : code === 'weak_password' ? 'password' : null
      if (field) {
        setErrors({ [field]: FIELD_ERRORS[field][code] })
        inputs.current[field]?.focus()
      } else {
        console.error(code)
        setFormError(GENERIC_ERROR)
      }
    }
  }

  const heading =
    step.kind === 'dead' ? 'Ce lien n’est plus valable' : `Bienvenue${organization ? ` chez ${organization.name}` : ''}`

  const field = (id: Field, label: string, props: Record<string, string>, value: string, set: (v: string) => void, hint?: string) => (
    <div className="join-field">
      <label htmlFor={`join-${id}`}>{label}</label>
      {hint && (
        <p id={`join-${id}-hint`} className="join-hint">
          {hint}
        </p>
      )}
      <input
        id={`join-${id}`}
        ref={(el) => {
          inputs.current[id] = el
        }}
        value={value}
        onChange={(e) => set(e.target.value)}
        aria-invalid={errors[id] ? true : undefined}
        aria-describedby={[hint && `join-${id}-hint`, errors[id] && `join-${id}-error`].filter(Boolean).join(' ') || undefined}
        {...props}
      />
      {errors[id] && (
        <p id={`join-${id}-error`} className="error" role="alert">
          {errors[id]}
        </p>
      )}
    </div>
  )

  return (
    <main className="center welcome" aria-labelledby="join-title" aria-busy={step.kind === 'checking' || busy}>
      {organization?.logoUrl && (
        <img
          className="logo logo-welcome"
          src={organization.logoUrl}
          alt=""
          onError={(e) => {
            e.currentTarget.hidden = true
          }}
        />
      )}
      <h1 id="join-title" className="reset-title" ref={title} tabIndex={-1}>
        {step.kind === 'checking' ? APP_NAME : heading}
      </h1>
      {step.kind !== 'dead' && (
        <p className="join-domain">
          Organisation : <strong>{organization?.name ?? domain}</strong> ({domain})
        </p>
      )}
      {step.kind === 'checking' && (
        <>
          <div className="spinner" aria-hidden />
          <p role="status">Vérification de votre invitation…</p>
        </>
      )}
      {step.kind === 'dead' && <p>{DEAD_LINK}</p>}
      {step.kind === 'unreachable' && (
        <>
          <p className="error" role="alert">
            {GENERIC_ERROR}
          </p>
          <button
            className="primary big"
            onClick={() => {
              setStep({ kind: 'checking' })
              setAttempt((n) => n + 1)
            }}
          >
            Réessayer
          </button>
        </>
      )}
      {step.kind === 'done' && (
        <>
          <div className="spinner" aria-hidden />
          <p role="status">Votre compte est créé. Connexion en cours…</p>
        </>
      )}
      {step.kind === 'form' && (
        <form className="join-form" onSubmit={submit} noValidate>
          <p>Créez votre compte : trois informations suffisent.</p>
          {field('name', 'Votre prénom', { autoComplete: 'given-name' }, name, setName)}
          {field(
            'username',
            'Votre identifiant',
            { autoComplete: 'username', autoCapitalize: 'none', spellCheck: 'false' },
            username,
            setUsername,
            'Des lettres sans accent, des chiffres, des points ou des tirets.',
          )}
          {field('password', 'Votre mot de passe', { type: 'password', autoComplete: 'new-password' }, password, setPassword)}
          {formError && (
            <p className="error" role="alert">
              {formError}
            </p>
          )}
          <button className="primary big" type="submit" disabled={busy}>
            Créer mon compte
          </button>
        </form>
      )}
    </main>
  )
}
