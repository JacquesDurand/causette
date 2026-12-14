import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OrgLogo } from './OrgLogo'

describe('OrgLogo', () => {
  it('n’affiche rien sans logo : le nom de l’organisation suffit', () => {
    expect(renderToStaticMarkup(<OrgLogo organization={{ name: 'Tilia' }} />)).toBe('')
  })

  it('affiche le logo seul sans variante sombre', () => {
    const html = renderToStaticMarkup(<OrgLogo organization={{ name: 'A', logoUrl: '/l.svg' }} />)
    expect(html).not.toContain('<picture')
    expect(html).toContain('src="/l.svg"')
  })

  it('propose la variante sombre au mode sombre', () => {
    const html = renderToStaticMarkup(<OrgLogo organization={{ name: 'A', logoUrl: '/l.svg', logoDarkUrl: '/l-sombre.svg' }} />)
    expect(html).toContain('<source srcSet="/l-sombre.svg" media="(prefers-color-scheme: dark)"/>')
    expect(html).toContain('src="/l.svg"')
  })
})
