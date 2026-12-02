import { useEffect, useRef, useState } from 'react'

// Valeur de retour qui marque une fermeture après validation : l'événement « close »
// ne doit alors déclencher que le nettoyage, jamais onCancel (onCreate est déjà appelé).
const CREATED = 'created'

interface Props {
  /** Ouvre la boîte ; le parent la referme en repassant à false. */
  open: boolean
  onCreate: (name: string, invite?: string) => void
  onCancel: () => void
}

export function NewGroupDialog({ open, onCreate, onCancel }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.returnValue = ''
      dialog.showModal()
      nameRef.current?.focus()
    } else if (!open && dialog.open) {
      // Fermeture demandée par le parent : ce n'est pas une annulation de l'utilisateur.
      dialog.close(CREATED)
    }
  }, [open])

  const create = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.close(CREATED)
    onCreate(trimmed, invite.trim() || undefined)
  }

  const cancel = () => dialogRef.current?.close('cancel')

  return (
    <dialog
      className="new-group"
      ref={dialogRef}
      aria-labelledby="new-group-title"
      onClose={(e) => {
        // Toute fermeture finit ici : Échap, « Annuler », ou fermeture pilotée par le parent.
        const created = e.currentTarget.returnValue === CREATED
        setName('')
        setInvite('')
        if (!created) onCancel()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault() // sans cela, le navigateur refermerait la boîte une deuxième fois
          cancel()
        } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault() // sans cela, la soumission implicite du formulaire validerait deux fois
          create()
        }
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          create()
        }}
      >
        <h2 id="new-group-title">Nouveau groupe</h2>
        <label>
          Nom du groupe
          <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Inviter quelqu'un (facultatif)
          <input value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="ex. @alice:localhost" />
        </label>
        <div className="actions">
          <button type="button" className="secondary" onClick={cancel}>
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
