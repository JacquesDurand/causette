import { useEffect, useRef, useState, type FormEvent } from 'react'
import { describeInviteError, isValidUserId } from './userId'

interface Props {
  open: boolean
  onClose: () => void
  onInvite: (userId: string) => Promise<unknown>
}

export function InviteMemberDialog({ open, onClose, onInvite }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const idInput = useRef<HTMLInputElement>(null)
  const [userId, setUserId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const session = useRef(0)

  useEffect(() => {
    if (open && !dialog.current?.open) {
      dialog.current?.showModal()
      idInput.current?.focus()
    } else if (!open && dialog.current?.open) {
      dialog.current.close()
    }
  }, [open])

  const close = () => {
    session.current++
    setUserId('')
    setError(null)
    setSending(false)
    dialog.current?.close()
    onClose()
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const id = userId.trim()
    if (!id) return
    if (!isValidUserId(id)) {
      setError('Cet identifiant n’est pas valide.')
      return
    }
    const current = session.current
    setSending(true)
    setError(null)
    try {
      await onInvite(id)
      if (current === session.current) close()
    } catch (e) {
      if (current !== session.current) return
      setError(describeInviteError(e))
      setSending(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="group-dialog"
      aria-labelledby="invite-member-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <h2 id="invite-member-title">Inviter quelqu’un</h2>
      <form onSubmit={submit}>
        <div className="dialog-field">
          <label htmlFor="invite-member-id">Identifiant de la personne</label>
          <input
            ref={idInput}
            id="invite-member-id"
            name="userId"
            value={userId}
            onChange={(event) => {
              setUserId(event.target.value)
              setError(null)
            }}
            placeholder="@alice:localhost"
            required
          />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={close}>
            Annuler
          </button>
          <button type="submit" className="primary" disabled={!userId.trim() || sending}>
            Inviter
          </button>
        </div>
      </form>
    </dialog>
  )
}
