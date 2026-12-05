import { useCallback, useEffect, useRef, useState } from 'react'
import { AccueilError, listMembers, removeMember, type Member } from '../accueil/admin'

interface Props {
  open: boolean
  onClose: () => void
  /** Jeton d'accès Matrix de la personne connectée. */
  getToken: () => string | null
  /** Identifiant Matrix de la personne connectée : on ne peut pas se retirer soi-même. */
  selfUserId: string | null
}

function describeError(e: unknown): string {
  if (e instanceof AccueilError) {
    if (e.status === 403) return 'Seuls les administrateurs peuvent faire cela.'
    if (e.code === 'cannot_remove_self') return 'Vous ne pouvez pas vous retirer vous-même.'
    if (e.code === 'cannot_remove_bot') return 'Ce compte ne peut pas être retiré.'
    if (e.status === 404) return 'Cette personne n’est plus dans l’association.'
    if (e.status !== 0) return 'Le service de l’association a rencontré un problème. Réessayez dans un instant.'
  }
  return 'Impossible de joindre le service de l’association. Vérifiez votre connexion et réessayez.'
}

export function AssociationMembersDialog({ open, onClose, getToken, selfUserId }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const session = useRef(0)
  const [members, setMembers] = useState<Member[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [removed, setRemoved] = useState<string | null>(null)

  const refresh = useCallback(async (current: number) => {
    const token = getToken()
    if (!token) return
    try {
      const list = await listMembers(token)
      if (current === session.current) setMembers(list)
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
    setMembers(null)
    setError(null)
    setConfirming(null)
    setBusy(false)
    setRemoved(null)
    dialog.current?.close()
    onClose()
  }

  const remove = async (member: Member) => {
    const token = getToken()
    if (!token) return
    const current = session.current
    setBusy(true)
    setError(null)
    setRemoved(null)
    try {
      await removeMember(token, member.username)
      if (current !== session.current) return
      setConfirming(null)
      setRemoved(`${member.displayName} a été retiré·e de l’association.`)
      await refresh(current)
      // La ligne a disparu avec le bouton qui avait le focus : on l'amène sur le message de résultat.
      status.current?.focus()
    } catch (e) {
      if (current !== session.current) return
      setError(describeError(e))
      // « Plus dans l'association » : la liste affichée est périmée.
      if (e instanceof AccueilError && e.status === 404) {
        setConfirming(null)
        await refresh(current)
      }
    } finally {
      if (current === session.current) setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="group-dialog"
      aria-labelledby="association-members-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <h2 id="association-members-title">Membres de l’association</h2>
      <div className="invite-body">
        <p ref={status} role="status" tabIndex={-1} className="member-status">
          {removed}
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        {members === null && !error && <p className="empty">Chargement…</p>}
        {members?.length === 0 && <p className="empty">Aucun membre.</p>}
        {members && members.length > 0 && (
          <ul className="invitations members">
            {members.map((m) => (
              <li key={m.userId}>
                <span>
                  {m.displayName}
                  {m.admin && ' (administrateur)'}
                  {m.userId === selfUserId && ' (vous)'}
                </span>
                {m.userId === selfUserId ? null : confirming === m.userId ? (
                  <span className="confirm" role="group" aria-label={`Confirmer le retrait de ${m.displayName}`}>
                    <span>Cette personne ne pourra plus lire les nouveaux messages.</span>
                    <button type="button" className="primary" disabled={busy} onClick={() => void remove(m)}>
                      Oui, retirer
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      autoFocus
                      onClick={() => setConfirming(null)}
                    >
                      Non, garder
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Retirer ${m.displayName} de l’association`}
                    onClick={() => {
                      setRemoved(null)
                      setError(null)
                      setConfirming(m.userId)
                    }}
                  >
                    Retirer de l’association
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
