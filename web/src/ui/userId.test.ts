import { describe, expect, it } from 'vitest'
import { describeInviteError, isValidUserId } from './userId'

describe('isValidUserId', () => {
  it('accepte un identifiant complet', () => {
    expect(isValidUserId('@alice:localhost')).toBe(true)
    expect(isValidUserId('@a.b_c:example.org')).toBe(true)
  })

  it('rejette les identifiants incomplets ou mal formés', () => {
    for (const id of ['bob', '@bob', 'bob:localhost', '@bob:', '@ bob:localhost', '']) {
      expect(isValidUserId(id)).toBe(false)
    }
  })
})

describe('describeInviteError', () => {
  it('signale une personne déjà membre (message Synapse)', () => {
    expect(describeInviteError({ errcode: 'M_FORBIDDEN', message: '@bob:localhost is already in the room.' })).toBe(
      'Cette personne fait déjà partie du groupe.',
    )
  })

  it('signale une personne déjà membre (errcode MSC3848)', () => {
    expect(describeInviteError({ errcode: 'ORG.MATRIX.MSC3848.ALREADY_JOINED', message: 'x' })).toBe(
      'Cette personne fait déjà partie du groupe.',
    )
  })

  it('signale un identifiant introuvable', () => {
    expect(describeInviteError({ errcode: 'M_NOT_FOUND' })).toBe('Personne ne correspond à cet identifiant.')
  })

  it('signale un identifiant invalide', () => {
    expect(describeInviteError({ errcode: 'M_INVALID_PARAM', message: 'Invalid user ID' })).toBe(
      'Cet identifiant n’est pas valide.',
    )
  })

  it('renvoie un message générique pour une erreur inconnue', () => {
    expect(describeInviteError(new Error('réseau coupé'))).toBe('L’invitation n’a pas pu être envoyée. Réessayez plus tard.')
    expect(describeInviteError(undefined)).toBe('L’invitation n’a pas pu être envoyée. Réessayez plus tard.')
  })
})
