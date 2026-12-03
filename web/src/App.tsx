import { useEffect, useState } from 'react'
import type { MatrixClient } from 'matrix-js-sdk'
import { completeLogin, isLoginCallback, startLogin } from './matrix/auth'
import { startMatrixClient } from './matrix/client'
import { APP_NAME, getConfig } from './matrix/config'
import { ensureEncryption, type EncryptionStatus } from './matrix/encryption'
import { loadSession, scheduleWipeAndReload, wipeIfPending } from './matrix/session'
import { Chat } from './ui/Chat'

type AppState =
  | { kind: 'loading'; message: string }
  | { kind: 'welcome'; error?: string }
  | { kind: 'ready'; client: MatrixClient; encryption: EncryptionStatus }

export default function App() {
  const [state, setState] = useState<AppState>({ kind: 'loading', message: 'Chargement…' })
  const organization = getConfig().organization

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const wiped = await wipeIfPending()
        let session = loadSession()
        if (isLoginCallback()) {
          setState({ kind: 'loading', message: 'Connexion en cours…' })
          session = await completeLogin()
        }
        if (!session) {
          return setState({
            kind: 'welcome',
            error: wiped === 'expired' ? 'Votre session a expiré, merci de vous reconnecter.' : undefined,
          })
        }

        setState({ kind: 'loading', message: 'Récupération de vos conversations…' })
        const { client, recovery } = await startMatrixClient(session, () => scheduleWipeAndReload('expired'))
        if (import.meta.env.DEV) Object.assign(window, { mx: client }) // debug console
        const encryption = await ensureEncryption(client, recovery)
        if (!cancelled) setState({ kind: 'ready', client, encryption })
      } catch (e) {
        console.error(e)
        if (!cancelled) setState({ kind: 'welcome', error: (e as Error).message })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const logout = async (client: MatrixClient) => {
    // Révocation côté serveur au mieux (3 s max), puis nettoyage local garanti
    await Promise.race([client.logout(true).catch((e) => console.warn(e)), new Promise((r) => setTimeout(r, 3000))])
    client.stopClient()
    scheduleWipeAndReload('logout')
  }

  switch (state.kind) {
    case 'loading':
      return (
        <main className="center">
          <div className="spinner" aria-hidden />
          <p>{state.message}</p>
        </main>
      )
    case 'welcome':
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
          <p className="subtitle">Discutez simplement et en toute confidentialité avec les membres de votre groupe.</p>
          {state.error && <p className="error">{state.error}</p>}
          <button className="primary big" onClick={() => startLogin('login')}>
            Se connecter
          </button>
          <button className="secondary big" onClick={() => startLogin('register')}>
            Créer un compte
          </button>
        </main>
      )
    case 'ready':
      return <Chat client={state.client} encryption={state.encryption} onLogout={() => logout(state.client)} />
  }
}
