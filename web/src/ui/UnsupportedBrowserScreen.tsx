import { APP_NAME, getConfig } from '../matrix/config'
import { OrgLogo } from './OrgLogo'

export function UnsupportedBrowserScreen() {
  const organization = getConfig().organization
  return (
    <main className="center welcome">
      <OrgLogo organization={organization} className="logo logo-welcome" />
      <h1>{organization?.name ?? APP_NAME}</h1>
      <p className="subtitle">
        Ce navigateur est trop ancien pour Causette. Mettez-le à jour ou utilisez un autre navigateur.
      </p>
    </main>
  )
}
