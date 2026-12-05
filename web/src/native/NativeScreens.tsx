// Écrans de l'appli native avant l'arrivée dans le client : pas d'organisation, lien refusé.
import { APP_NAME } from '../matrix/config'
import type { Notice } from './linkHandler'

/** Premier lancement sans lien : aucune saisie de serveur, on renvoie vers le lien reçu. */
export function NoOrganizationScreen() {
  return (
    <main className="center welcome">
      <h1>{APP_NAME}</h1>
      <p className="subtitle">Ouvrez le lien d’invitation reçu de votre association.</p>
    </main>
  )
}

function describe(notice: Notice): { title: string; text: string } {
  switch (notice.kind) {
    case 'invalid-link':
      return { title: 'Ce lien n’est pas valable', text: 'Demandez-en un nouveau à la personne qui vous a invité·e.' }
    case 'unreachable':
      return {
        title: 'Impossible de joindre votre association',
        text: `Le site ${notice.host} ne répond pas. Vérifiez votre connexion, puis ouvrez de nouveau le lien d’invitation.`,
      }
    case 'other-organization': {
      const current = notice.current.name ? `${notice.current.name} (${notice.current.host})` : notice.current.host
      return {
        title: 'Vous êtes déjà connecté·e',
        text: `Vous utilisez Causette avec ${current}. Ce lien invite à rejoindre ${notice.requested}. Pour le suivre, déconnectez-vous d’abord, puis ouvrez de nouveau le lien.`,
      }
    }
  }
}

/** Message clair quand un lien ne peut pas être suivi ; la session en cours n'est jamais touchée. */
export function NoticeScreen({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const { title, text } = describe(notice)
  return (
    <main className="center welcome" aria-labelledby="notice-title">
      <h1 id="notice-title">{title}</h1>
      <p>{text}</p>
      <button className="primary big" onClick={onClose}>
        {notice.kind === 'other-organization' ? 'Retour à Causette' : 'Fermer'}
      </button>
    </main>
  )
}
