import { useEffect, useRef, useState } from 'react'

interface Props {
  open: boolean
  onCreate: (name: string, invite: string | undefined) => void
  onClose: () => void
}

export function NewRoomDialog({ open, onCreate, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (open && !el.open) {
      el.showModal()
      nameInput.current?.focus()
    } else if (!open && el.open) {
      el.close()
    }
  }, [open])

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    onCreate(trimmed, invite.trim() || undefined)
    setName('')
    setInvite('')
  }

  return (
    <dialog ref={dialog} className="dialog" onClose={onClose}>
      <form onSubmit={submit}>
        <h2>Nouveau groupe</h2>
        <label>
          Nom du groupe
          <input ref={nameInput} value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Inviter quelqu’un (facultatif)
          <input
            value={invite}
            onChange={(e) => setInvite(e.target.value)}
            placeholder="@alice:localhost"
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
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
