import type { OrganizationConfig } from '../matrix/config'

interface Props {
  organization?: OrganizationConfig
  className?: string
  alt?: string
}

/**
 * Logo de l'organisation, avec sa variante pour le mode sombre si la config en donne une (`logoDarkUrl`).
 * Sans logo, rien n'est affiché : le nom de l'organisation suffit. Un fichier introuvable est masqué.
 */
export function OrgLogo({ organization, className = 'logo', alt = '' }: Props) {
  if (!organization?.logoUrl) return null
  const img = (
    <img
      className={className}
      src={organization.logoUrl}
      alt={alt}
      onError={(e) => {
        e.currentTarget.hidden = true
      }}
    />
  )
  if (!organization.logoDarkUrl) return img
  return (
    <picture>
      <source srcSet={organization.logoDarkUrl} media="(prefers-color-scheme: dark)" />
      {img}
    </picture>
  )
}
