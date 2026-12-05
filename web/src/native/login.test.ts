import { describe, expect, it } from 'vitest'
import { openAuthorizationUrl } from './login'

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
