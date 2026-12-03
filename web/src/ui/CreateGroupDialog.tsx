import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isValidUserId } from './userId'

interface Props {
  open: boolean
  onClose: () => void
  onCreate: (name: string, invite?: string) => void
}

export function CreateGroupDialog({ open, onClose, onCreate }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open && !dialog.current?.open) {
      dialog.current?.showModal()
      nameInput.current?.focus()
    } else if (!open && dialog.current?.open) {
      dialog.current.close()
    }
  }, [open])

  const close = () => {
    setName('')
    setInvite('')
    setError(null)
    dialog.current?.close()
    onClose()
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) return
    const trimmedInvite = invite.trim()
    if (trimmedInvite && !isValidUserId(trimmedInvite)) {
      setError('Cet identifiant n’est pas valide.')
      return
    }
    close()
    onCreate(trimmedName, trimmedInvite || undefined)
  }

  return (
    <dialog
      ref={dialog}
      className="group-dialog"
      aria-labelledby="create-group-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <h2 id="create-group-title">Nouveau groupe</h2>
      <form onSubmit={submit}>
        <div className="dialog-field">
          <label htmlFor="create-group-name">Nom du groupe</label>
          <input
            ref={nameInput}
            id="create-group-name"
            name="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div className="dialog-field">
          <label htmlFor="create-group-invite">Inviter quelqu’un (facultatif)</label>
          <input
            id="create-group-invite"
            name="invite"
            value={invite}
            onChange={(event) => {
              setInvite(event.target.value)
              setError(null)
            }}
            placeholder="@alice:localhost"
          />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={close}>
            Annuler
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            Créer
          </button>
        </div>
      </form>
    </dialog>
  )
}
