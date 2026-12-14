import { APP_NAME, getConfig } from '../matrix/config'
import { OrgLogo } from './OrgLogo'

interface Props {
  canResume: boolean
  switching: boolean
  onTakeover: () => void
}

export function OtherTabScreen({ canResume, switching, onTakeover }: Props) {
  const organization = getConfig().organization
  return (
    <main className="center welcome">
      <OrgLogo organization={organization} className="logo logo-welcome" />
      <h1>{organization?.name ?? APP_NAME}</h1>
      {!canResume && <p className="subtitle">Causette est déjà ouvert dans un autre onglet.</p>}
      {canResume && <p>L’autre onglet a été fermé. Vous pouvez reprendre ici.</p>}
      {switching ? (
        <>
          <div className="spinner" aria-hidden />
          <p>Ouverture dans cet onglet…</p>
        </>
      ) : (
        <button className="primary big" onClick={onTakeover}>
          Utiliser cet onglet
        </button>
      )}
    </main>
  )
}
