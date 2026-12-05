// @vitest-environment node
// Validation du domaine de la page de repli du site produit (site/host.js, issue #89).
import { describe, expect, it } from 'vitest'
import { continueUrl, parseOrgHost, parseToken, safeInstallUrl } from '../../../site/host.js'

describe('parseOrgHost', () => {
  it.each([
    ['chat.asso.org', 'chat.asso.org', 'https'],
    ['Chat.Asso.ORG', 'chat.asso.org', 'https'],
    ['chat.asso.org:8443', 'chat.asso.org:8443', 'https'],
    ['xn--caf-dma.example', 'xn--caf-dma.example', 'https'],
    ['localhost', 'localhost', 'http'],
    ['localhost:8081', 'localhost:8081', 'http'],
    ['127.0.0.1:8081', '127.0.0.1:8081', 'http'],
  ])('accepte %s', (value, host, scheme) => {
    expect(parseOrgHost(value)).toMatchObject({ host, scheme })
  })

  it.each([
    '',
    'evil.com/path',
    'evil.com/',
    '/evil.com',
    'javascript:alert(1)',
    'https://evil.com',
    '//evil.com',
    'a@b.c',
    'user:pass@evil.com',
    'evil.com:80@x.org',
    'evil.com:0',
    'evil.com:08',
    'evil.com:65536',
    'evil.com:abc',
    'evil.com:',
    'evil.com:80:90',
    'evil.com?x=1',
    'evil.com#x',
    'evil .com',
    'evil.com\n',
    'evil%2ecom',
    'evil.com%2fpath',
    'evil.com.',
    '.evil.com',
    'evil..com',
    '-evil.com',
    'evil-.com',
    'evil_x.com',
    'evil\\x.com',
    'localhost.evil.com/x',
    'localhost/x',
    'localhost:80/x',
    'http',
    'intranet',
    '10.0.0.1',
    '192.168.1.1:8080',
    '1.2.3.4',
    '[::1]:8080',
    'café.example',
    `${'a'.repeat(64)}.example`,
    `${'a.'.repeat(130)}com`,
  ])('refuse %j', (value) => {
    expect(parseOrgHost(value)).toBeNull()
  })

  it('refuse une valeur qui n\'est pas une chaîne', () => {
    expect(parseOrgHost(undefined as unknown as string)).toBeNull()
  })
})

describe('parseToken', () => {
  it('lit #t=<jeton> en base64 URL', () => {
    expect(parseToken('#t=abc_DEF-123')).toBe('abc_DEF-123')
  })

  it.each(['', '#', '#t=', '#x=abc', 't=abc', '#t=a b', '#t=a&b=c', '#t=a%20b', '#t=a"b', '#t=<x>'])(
    'refuse %j',
    (hash) => {
      expect(parseToken(hash)).toBeNull()
    },
  )
})

describe('continueUrl', () => {
  it('construit le lien vers le client web de l\'organisation', () => {
    expect(continueUrl('chat.asso.org', '#t=abc')).toBe('https://chat.asso.org/rejoindre#t=abc')
    expect(continueUrl('localhost:8081', '#t=abc')).toBe('http://localhost:8081/rejoindre#t=abc')
    expect(continueUrl('127.0.0.1:8081', '#t=abc')).toBe('http://127.0.0.1:8081/rejoindre#t=abc')
  })

  it('refuse un domaine ou un jeton invalide', () => {
    expect(continueUrl('evil.com/x', '#t=abc')).toBeNull()
    expect(continueUrl('chat.asso.org', '')).toBeNull()
  })
})

describe('safeInstallUrl', () => {
  it('accepte http(s) seulement', () => {
    expect(safeInstallUrl('https://play.google.com/store/apps/details?id=x')).toContain('https://play.google.com/')
    expect(safeInstallUrl('javascript:alert(1)')).toBeNull()
    expect(safeInstallUrl('data:text/html,x')).toBeNull()
    expect(safeInstallUrl('pas une adresse')).toBeNull()
    expect(safeInstallUrl('')).toBeNull()
  })
})
