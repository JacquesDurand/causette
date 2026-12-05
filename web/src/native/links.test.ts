import { describe, expect, it } from 'vitest'
import {
  clientUri,
  defaultReturnMode,
  oauthReturnParams,
  parseInvitationLink,
  parseProductUrl,
  redirectUri,
  reversedDomain,
} from './links'

const PROD = parseProductUrl('https://causette.example')
const DEV = parseProductUrl('http://localhost:8082')

describe('parseProductUrl', () => {
  it('accepte https avec un domaine et http://localhost en dev', () => {
    expect(PROD).toEqual({ origin: 'https://causette.example', scheme: 'https', hostname: 'causette.example' })
    expect(DEV).toEqual({ origin: 'http://localhost:8082', scheme: 'http', hostname: 'localhost' })
    expect(parseProductUrl('https://causette.example/').origin).toBe('https://causette.example')
  })

  it.each([
    '', 'causette.example', 'http://causette.example', 'http://127.0.0.1:8082', 'https://localhost', 'https://10.0.0.1',
    'https://causette.example/chemin', 'https://causette.example/?a=1', 'https://causette.example/#x',
    'https://u:p@causette.example', 'ftp://causette.example',
  ])('refuse %j', (value) => {
    expect(() => parseProductUrl(value)).toThrow(/Domaine produit invalide/)
  })
})

describe('redirect_uri et client_uri', () => {
  it('client_uri : le domaine produit', () => {
    expect(clientUri(PROD)).toBe('https://causette.example/')
    expect(clientUri(DEV)).toBe('http://localhost:8082/')
  })

  it('production : lien d’appli https ; dev : schéma inversé', () => {
    expect(defaultReturnMode(PROD)).toBe('applink')
    expect(defaultReturnMode(DEV)).toBe('scheme')
    expect(redirectUri(PROD)).toBe('https://causette.example/oauth/retour')
    expect(redirectUri(DEV)).toBe('localhost:/oauth/retour')
  })

  it('repli par le schéma inversé du domaine produit', () => {
    expect(redirectUri(PROD, 'scheme')).toBe('example.causette:/oauth/retour')
    expect(reversedDomain('app.causette.coop')).toBe('coop.causette.app')
  })
})

describe('oauthReturnParams', () => {
  const redirect = redirectUri(PROD)
  it('extrait les paramètres du fragment ou de la query', () => {
    expect(oauthReturnParams(`${redirect}#code=abc&state=xyz`, redirect)).toBe('code=abc&state=xyz')
    expect(oauthReturnParams(`${redirect}?error=access_denied&state=xyz`, redirect)).toBe('error=access_denied&state=xyz')
  })
  it('ignore les autres adresses', () => {
    expect(oauthReturnParams('https://causette.example/oauth/retourX#code=a', redirect)).toBeNull()
    expect(oauthReturnParams('https://autre.example/oauth/retour#code=a', redirect)).toBeNull()
    expect(oauthReturnParams(redirect, redirect)).toBeNull()
  })
})

describe('parseInvitationLink', () => {
  it('lit le domaine de l’organisation et le jeton', () => {
    expect(parseInvitationLink('https://causette.example/rejoindre/chat.asso.org#t=abc_DEF-1', PROD)).toEqual({
      org: { host: 'chat.asso.org', hostname: 'chat.asso.org', scheme: 'https' },
      token: 'abc_DEF-1',
    })
    expect(parseInvitationLink('http://localhost:8082/rejoindre/localhost:8081#t=abc', DEV)).toMatchObject({
      org: { host: 'localhost:8081', scheme: 'http' },
    })
  })

  it.each([
    'https://autre.example/rejoindre/chat.asso.org#t=abc', // pas le domaine produit
    'http://causette.example/rejoindre/chat.asso.org#t=abc',
    'https://causette.example/rejoindre/chat.asso.org', // pas de jeton
    'https://causette.example/rejoindre/chat.asso.org#t=a b',
    'https://causette.example/rejoindre/chat.asso.org?t=abc', // jeton dans la query : refusé
    'https://causette.example/rejoindre/chat.asso.org#x=1&t=abc',
    'https://causette.example/rejoindre/#t=abc',
    'https://causette.example/rejoindre/chat.asso.org/extra#t=abc',
    'https://causette.example/rejoindre/chat.asso.org%2Fx#t=abc',
    'https://causette.example/rejoindre/10.0.0.1#t=abc',
    'https://causette.example/rejoindre/user@chat.asso.org#t=abc',
    'https://causette.example/oauth/retour#t=abc',
    'pas une adresse',
  ])('refuse %j', (link) => {
    expect(parseInvitationLink(link, PROD)).toBeNull()
  })
})
