import { useEffect, useRef, useState } from 'react'
import { getConfig } from '../matrix/config'
import type { ResetResult } from '../matrix/encryption'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

interface Props {
  /** Lance la réinitialisation. Ne doit être appelé que depuis un clic de la personne. */
  onReset: () => Promise<ResetResult>
  onLogout: () => void
}

type Step =
  | { kind: 'intro'; error?: string }
  | { kind: 'working' }
  | { kind: 'approval'; url: string; error?: string }

const GENERIC_ERROR = 'Une erreur est survenue. Vous pouvez réessayer.'
const STILL_REFUSED =
  'La confirmation n’a pas encore été reçue. Cliquez sur le bouton rouge « Terminer la réinitialisation » sur la page qui s’est ouverte, puis revenez ici.'

/**
 * Compte déjà chiffré, mais aucune clé de récupération : cet appareil ne peut pas relire l'ancien historique.
 * Remplace la conversation tant que la personne n'a pas choisi (pas de « Plus tard » : sans réinitialisation,
 * cet appareil n'est pas reconnu par les autres membres et ne reçoit pas les nouveaux messages).
 */
export function ResetEncryptionScreen({ onReset, onLogout }: Props) {
  const organization = getConfig().organization
  const [step, setStep] = useState<Step>({ kind: 'intro' })
  const title = useRef<HTMLHeadingElement>(null)
  const mounted = useRef(true)
  const running = useRef(false)
  const stepKind = step.kind

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // Le titre prend le focus à chaque changement d'étape, pour que les lecteurs d'écran l'annoncent.
  useEffect(() => {
    if (stepKind !== 'working') title.current?.focus()
  }, [stepKind])

  const run = async (retry: boolean) => {
    if (running.current) return
    running.current = true
    setStep({ kind: 'working' })
    let result: ResetResult
    try {
      result = await onReset()
    } catch (e) {
      console.error(e)
      result = { status: 'failed' }
    }
    running.current = false
    if (!mounted.current || result.status === 'ready') return // l'appli bascule d'elle-même sur la conversation
    if (result.status === 'needs-approval') {
      setStep({ kind: 'approval', url: result.url, error: retry ? STILL_REFUSED : undefined })
    } else {
      setStep({ kind: 'intro', error: GENERIC_ERROR })
    }
  }

  const heading =
    step.kind === 'approval'
      ? 'Dernière étape : confirmez sur la page qui va s’ouvrir.'
      : 'Vos anciens messages ne pourront pas être relus sur cet appareil.'

  return (
    <main className="center welcome" aria-labelledby="reset-title" aria-busy={step.kind === 'working'}>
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
      <h1 id="reset-title" className="reset-title" ref={title} tabIndex={-1}>
        {heading}
      </h1>
      {step.kind === 'intro' && <p>Les nouveaux fonctionneront normalement.</p>}
      {step.kind === 'approval' && (
        <p>
          Elle utilise des mots techniques : cliquez simplement sur le bouton rouge « Terminer la réinitialisation »,
          puis revenez ici.
        </p>
      )}
      {step.kind !== 'working' && step.error && (
        <p className="error" role="alert">
          {step.error}
        </p>
      )}
      {step.kind === 'working' && (
        <>
          <div className="spinner" aria-hidden />
          <p role="status">Un instant…</p>
        </>
      )}
      {step.kind === 'intro' && (
        <>
          <button className="primary big" onClick={() => void run(false)}>
            Continuer
          </button>
          <button className="secondary big" onClick={onLogout}>
            Se déconnecter
          </button>
        </>
      )}
      {step.kind === 'approval' && (
        <>
          <a className="primary big button-link" href={step.url} target="_blank" rel="noopener noreferrer">
            Ouvrir la page de confirmation
          </a>
          <button className="secondary big" onClick={() => void run(true)}>
            C’est fait
          </button>
        </>
      )}
    </main>
  )
}
