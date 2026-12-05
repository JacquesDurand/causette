import { describe, expect, it } from 'vitest'
import { callbackParams, openAuthorizationUrl } from './login'
import { NATIVE_REDIRECT_URI } from './platform'

describe('callbackParams', () => {
  it('extrait les paramètres du fragment', () => {
    expect(callbackParams(`${NATIVE_REDIRECT_URI}#code=abc&state=xyz`)).toBe('code=abc&state=xyz')
  })

  it('accepte aussi la query', () => {
    expect(callbackParams(`${NATIVE_REDIRECT_URI}?error=access_denied&state=xyz`)).toBe('error=access_denied&state=xyz')
  })

  it('ignore les autres adresses', () => {
    expect(callbackParams('coop.causette.app:/autre#code=abc')).toBeNull()
    expect(callbackParams('https://exemple.org/#code=abc')).toBeNull()
    expect(callbackParams(NATIVE_REDIRECT_URI)).toBeNull()
  })
})

describe('openAuthorizationUrl (web)', () => {
  it('redirige la page', async () => {
    let href = ''
    const loc = { set href(v: string) { href = v } } as unknown as Location
    const spy = Object.getOwnPropertyDescriptor(window, 'location')!
    Object.defineProperty(window, 'location', { configurable: true, value: loc })
    try {
      await openAuthorizationUrl('https://auth.test/authorize')
    } finally {
      Object.defineProperty(window, 'location', spy)
    }
    expect(href).toBe('https://auth.test/authorize')
  })
})
