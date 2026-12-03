import { APP_NAME, getConfig } from '../matrix/config'

export function UnsupportedBrowserScreen() {
  const organization = getConfig().organization
  return (
    <main className="center welcome">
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
      <h1>{organization?.name ?? APP_NAME}</h1>
      <p className="subtitle">
        Ce navigateur est trop ancien pour Causette. Mettez-le à jour ou utilisez un autre navigateur.
      </p>
    </main>
  )
}
