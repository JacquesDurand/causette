import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getConfig, loadConfig, parseConfig, type AppConfig } from './config'

const MINIMAL: AppConfig = {
  homeserverUrl: 'https://matrix.test',
  escrowUrl: 'https://escrow.test',
  accueilUrl: 'https://accueil.test',
}

const FULL: AppConfig = {
  ...MINIMAL,
  organization: { name: 'Exemple', logoUrl: '/logo.svg' },
  theme: { accent: '#3b6', accentContrast: '#fff' },
}

function mockFetchJson(body: unknown, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  )
}

describe('parseConfig', () => {
  it('accepte une configuration complète', () => {
    expect(parseConfig(FULL)).toEqual(FULL)
  })

  it('accepte une configuration minimale sans organization ni theme', () => {
    const config = parseConfig(MINIMAL)
    expect(config).toEqual(MINIMAL)
    expect(config.organization).toBeUndefined()
    expect(config.theme).toBeUndefined()
  })

  it('rejette ce qui n’est pas un objet', () => {
    expect(() => parseConfig(null)).toThrow(/objet JSON/)
    expect(() => parseConfig([MINIMAL])).toThrow(/objet JSON/)
  })

  it.each(['homeserverUrl', 'escrowUrl', 'accueilUrl'])('rejette un champ requis manquant (%s)', (field) => {
    const rest: Record<string, unknown> = { ...MINIMAL }
    delete rest[field]
    expect(() => parseConfig(rest)).toThrow(new RegExp(field))
  })

  it('accepte un productUrl optionnel et rejette un productUrl vide ou non textuel', () => {
    expect(parseConfig({ ...MINIMAL, productUrl: 'https://causette.example' }).productUrl).toBe('https://causette.example')
    expect(parseConfig(MINIMAL).productUrl).toBeUndefined()
    expect(() => parseConfig({ ...MINIMAL, productUrl: '' })).toThrow(/productUrl/)
    expect(() => parseConfig({ ...MINIMAL, productUrl: 42 })).toThrow(/productUrl/)
  })

  it('rejette une organisation sans nom', () => {
    expect(() => parseConfig({ ...MINIMAL, organization: {} })).toThrow(/organization/)
  })

  it('rejette un thème qui n’est pas un objet', () => {
    expect(() => parseConfig({ ...MINIMAL, theme: 'bleu' })).toThrow(/theme/)
  })

  it('accepte un thème complet avec variantes claire et sombre et une police système', () => {
    const theme = {
      accent: '#3b6',
      font: 'humanist',
      light: { bg: '#fff', panel: 'rgb(250, 250, 250)', text: '#111', muted: '#555', accent: '#a00', accentContrast: '#fff' },
      dark: { bg: '#000', accent: '#f66' },
    }
    expect(parseConfig({ ...MINIMAL, theme }).theme).toEqual(theme)
  })

  it('ignore une couleur ou une police invalide sans refuser la configuration, et le signale', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const config = parseConfig({
      ...MINIMAL,
      theme: { accent: 'bleu', font: 'Papyrus', light: { text: 12, bg: '#fff' }, dark: [] },
    })
    expect(config.theme).toEqual({ light: { bg: '#fff' } })
    expect(warn).toHaveBeenCalledTimes(4)
    warn.mockRestore()
  })
})

describe('loadConfig', () => {
  it('charge la configuration du fichier', async () => {
    mockFetchJson(FULL)
    await loadConfig()
    expect(getConfig()).toEqual(FULL)
  })

  it('utilise les valeurs par défaut quand le fichier est absent (404)', async () => {
    mockFetchJson({}, 404)
    await loadConfig()
    expect(getConfig().homeserverUrl).toBe('http://localhost:8008')
    expect(getConfig().escrowUrl).toBe('http://localhost:8090')
    expect(getConfig().accueilUrl).toBe('http://localhost:8091')
  })

  it('utilise les valeurs par défaut quand le serveur renvoie la page HTML de repli', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    )
    await loadConfig()
    expect(getConfig().homeserverUrl).toBe('http://localhost:8008')
  })

  it('rejette un fichier qui n’est pas du JSON valide', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{oops', { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    await expect(loadConfig()).rejects.toThrow(/JSON valide/)
  })

  it('rejette une configuration JSON dont un champ requis manque', async () => {
    mockFetchJson({ homeserverUrl: 'https://matrix.test' })
    await expect(loadConfig()).rejects.toThrow(/escrowUrl/)
  })

  it('rejette une autre erreur HTTP', async () => {
    mockFetchJson({}, 500)
    await expect(loadConfig()).rejects.toThrow(/500/)
  })

  it('rejette une erreur réseau au lieu de prendre les valeurs par défaut', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(loadConfig()).rejects.toThrow(/joindre \/config.json/)
  })

  describe('en production', () => {
    beforeEach(() => vi.stubEnv('DEV', false))
    afterEach(() => vi.unstubAllEnvs())

    it('rejette un fichier absent (404) au lieu d’utiliser localhost', async () => {
      mockFetchJson({}, 404)
      await expect(loadConfig()).rejects.toThrow(/absent/)
    })

    it('rejette la page HTML de repli au lieu d’utiliser localhost', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      )
      await expect(loadConfig()).rejects.toThrow(/absent/)
    })

    it('rejette une erreur réseau', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
      await expect(loadConfig()).rejects.toThrow(/joindre/)
    })
  })
})
