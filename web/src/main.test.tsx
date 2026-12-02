import { describe, expect, it, vi } from 'vitest'

vi.mock('./App', () => ({ default: () => null }))
vi.mock('./matrix/config', () => ({
  APP_NAME: 'Causette',
  loadConfig: () => Promise.reject(new Error('Configuration invalide : le champ « escrowUrl » est manquant.')),
}))

describe('démarrage', () => {
  it('affiche un message rassurant sans le détail technique et journalise l’erreur', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await import('./main')

    await vi.waitFor(() => expect(document.body.textContent).toContain('pas disponible pour le moment'))
    expect(document.body.textContent).not.toContain('escrowUrl')
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('escrowUrl') }))
  })
})
