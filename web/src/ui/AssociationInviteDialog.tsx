import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import {
  AccueilError,
  cancelInvitation,
  createInvitation,
  invitationLink,
  listInvitations,
  type Invitation,
} from '../accueil/admin'

interface Props {
  open: boolean
  onClose: () => void
  /** Jeton d'accès Matrix de la personne connectée. */
  getToken: () => string | null
}

interface Created {
  id: string
  link: string
  expiresAt: number
}

const dayFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' })
const formatDay = (seconds: number) => dayFormat.format(new Date(seconds * 1000))

function describeError(e: unknown): string {
  if (e instanceof AccueilError && e.status === 403) return 'Seuls les administrateurs peuvent faire cela.'
  if (e instanceof AccueilError && e.status !== 0) return 'Le service d’invitations a rencontré un problème. Réessayez dans un instant.'
  return 'Impossible de joindre le service d’invitations. Vérifiez votre connexion et réessayez.'
}

/** QR code en SVG : un seul tracé pour les modules sombres, fond blanc et marge réglementaire (4 modules). */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    const margin = 4
    let d = ''
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) d += `M${col + margin} ${row + margin}h1v1h-1z`
      }
    }
    return { size: count + margin * 2, path: d }
  }, [text])
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="QR code : à scanner avec l’appareil photo d’un téléphone"
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  )
}

export function AssociationInviteDialog({ open, onClose, getToken }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const linkInput = useRef<HTMLInputElement>(null)
  const session = useRef(0)
  const [invitations, setInvitations] = useState<Invitation[] | null>(null)
  const [created, setCreated] = useState<Created | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle')
  const [confirming, setConfirming] = useState<string | null>(null)

  const refresh = useCallback(async (current: number) => {
    const token = getToken()
    if (!token) return
    try {
      const list = await listInvitations(token)
      if (current === session.current) setInvitations(list)
    } catch (e) {
      if (current === session.current) setError(describeError(e))
    }
  }, [getToken])

  useEffect(() => {
    if (open && !dialog.current?.open) {
      session.current++
      dialog.current?.showModal()
      void refresh(session.current)
    } else if (!open && dialog.current?.open) {
      dialog.current.close()
    }
  }, [open, refresh])

  const close = () => {
    session.current++
    setInvitations(null)
    setCreated(null)
    setError(null)
    setBusy(false)
    setCopy('idle')
    setConfirming(null)
    dialog.current?.close()
    onClose()
  }

  const create = async () => {
    const token = getToken()
    if (!token) return
    const current = session.current
    setBusy(true)
    setError(null)
    setCopy('idle')
    try {
      const invitation = await createInvitation(token)
      if (current !== session.current) return
      setCreated({ id: invitation.id, link: invitationLink(invitation.token), expiresAt: invitation.expiresAt })
      await refresh(current)
    } catch (e) {
      if (current === session.current) setError(describeError(e))
    } finally {
      if (current === session.current) setBusy(false)
    }
  }

  const copyLink = async () => {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.link)
      setCopy('done')
    } catch {
      // Presse-papiers indisponible (page non sécurisée, refus) : on sélectionne le lien pour un Ctrl+C manuel.
      linkInput.current?.focus()
      linkInput.current?.select()
      setCopy('failed')
    }
  }

  const cancel = async (id: string) => {
    const token = getToken()
    if (!token) return
    const current = session.current
    setError(null)
    try {
      await cancelInvitation(token, id)
      if (current !== session.current) return
      setConfirming(null)
      setCreated((c) => (c?.id === id ? null : c))
      await refresh(current)
    } catch (e) {
      if (current === session.current) setError(describeError(e))
    }
  }

  return (
    <dialog
      ref={dialog}
      className="group-dialog"
      aria-labelledby="association-invite-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <h2 id="association-invite-title">Inviter quelqu’un dans l’association</h2>
      <div className="invite-body">
        {!created && (
          <button type="button" className="primary" onClick={create} disabled={busy}>
            Créer un lien d’invitation
          </button>
        )}
        {created && (
          <section className="invite-link" aria-label="Nouveau lien">
            <p className="warning">Copiez le lien maintenant : il ne pourra plus être affiché.</p>
            <div className="dialog-field">
              <label htmlFor="association-invite-link">Lien d’invitation</label>
              <input
                ref={linkInput}
                id="association-invite-link"
                readOnly
                value={created.link}
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
            <div className="dialog-actions start">
              <button type="button" className="primary" onClick={copyLink}>
                Copier le lien
              </button>
              <button type="button" className="secondary" onClick={create} disabled={busy}>
                Créer un autre lien
              </button>
            </div>
            <p role="status" className={copy === 'failed' ? 'error' : undefined}>
              {copy === 'done' && 'Lien copié.'}
              {copy === 'failed' && 'La copie n’a pas fonctionné. Le lien est sélectionné : copiez-le avec Ctrl+C.'}
            </p>
            <p>Valable jusqu’au {formatDay(created.expiresAt)}.</p>
            <QrCode text={created.link} />
          </section>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <h3>Invitations en cours</h3>
        {invitations === null && !error && <p className="empty">Chargement…</p>}
        {invitations?.length === 0 && <p className="empty">Aucune invitation en cours.</p>}
        {invitations && invitations.length > 0 && (
          <ul className="invitations">
            {invitations.map((i) => (
              <li key={i.id}>
                <span>
                  Créée le {formatDay(i.createdAt)}, valable jusqu’au {formatDay(i.expiresAt)}
                </span>
                {confirming === i.id ? (
                  <span className="confirm" role="group" aria-label="Confirmer l’annulation">
                    <span>Annuler cette invitation ?</span>
                    <button type="button" className="primary" onClick={() => cancel(i.id)}>
                      Oui, annuler
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirming(null)}>
                      Non, garder
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Annuler l’invitation créée le ${formatDay(i.createdAt)}`}
                    onClick={() => setConfirming(i.id)}
                  >
                    Annuler
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={close}>
          Fermer
        </button>
      </div>
    </dialog>
  )
}
