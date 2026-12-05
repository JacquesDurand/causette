import { useCallback, useEffect, useRef, useState } from 'react'
import type { MatrixClient } from 'matrix-js-sdk'
import { completeLogin, isLoginCallback, startLogin } from './matrix/auth'
import { startMatrixClient, stopMatrixClient } from './matrix/client'
import { APP_NAME, getConfig } from './matrix/config'
import { ensureEncryption, resetEncryptionIdentity, waitForKeyBackup, type EncryptionStatus, type ResetResult } from './matrix/encryption'
import { startHistoryCatchup } from './matrix/historyCatchup'
import type { RecoveryKeyManager } from './matrix/recovery'
import { loadSession, scheduleWipeAndReload, wipeIfPending, type WipeReason } from './matrix/session'
import { Chat } from './ui/Chat'
import { JoinScreen } from './ui/JoinScreen'
import { applyPendingDisplayName, isJoinPath } from './ui/joinLink'
import { OtherTabScreen } from './ui/OtherTabScreen'
import { ResetEncryptionScreen } from './ui/ResetEncryptionScreen'
import { UnsupportedBrowserScreen } from './ui/UnsupportedBrowserScreen'
import { useTabLock } from './ui/useTabLock'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

type AppState =
  | { kind: 'loading'; message: string }
  | { kind: 'welcome'; error?: string }
  | { kind: 'ready'; client: MatrixClient; encryption: EncryptionStatus }

interface ClientRun {
  cancelled: boolean
  client: MatrixClient | null
  initialization: Promise<void> | null
  recovery: RecoveryKeyManager | null
  // Réinitialisation du chiffrement en cours (lancée par un clic) : à attendre avant d'arrêter le client.
  reset: Promise<unknown> | null
  stopHistoryCatchup: (() => void) | null
}

// Pas de routeur : seule la page « Rejoindre » a sa propre adresse, tout le reste vit sur « / ».
export default function App() {
  return isJoinPath() ? <JoinScreen /> : <Messaging />
}

function Messaging() {
  const [state, setState] = useState<AppState>({ kind: 'loading', message: 'Chargement…' })
  const runRef = useRef<ClientRun | null>(null)
  const closingRef = useRef(false)
  const organization = getConfig().organization

  // Le verrou attend l'initialisation et l'arrêt complet avant de laisser un autre onglet démarrer.
  const stopClient = useCallback(async () => {
    const run = runRef.current
    if (!run) return
    run.cancelled = true
    runRef.current = null
    run.stopHistoryCatchup?.()
    run.stopHistoryCatchup = null
    setState({ kind: 'loading', message: 'Chargement…' })
    await run.initialization
    await run.reset
    const client = run.client
    run.client = null
    if (client) await stopMatrixClient(client)
  }, [])
  const tabs = useTabLock(stopClient)

  const closeSession = useCallback(async (client: MatrixClient, reason: WipeReason) => {
    if (closingRef.current) return
    closingRef.current = true
    const run = runRef.current
    run?.stopHistoryCatchup?.()
    if (run) run.stopHistoryCatchup = null
    setState({ kind: 'loading', message: 'Déconnexion…' })

    await run?.reset // ne pas couper une réinitialisation en plein milieu

    // Les dernières sessions Megolm doivent partir avant la révocation et l'effacement local.
    await waitForKeyBackup(client)
    if (reason === 'logout') {
      // Révocation côté serveur au mieux (3 s max), puis nettoyage local garanti.
      await Promise.race([client.logout(true).catch((e) => console.warn(e)), new Promise((r) => setTimeout(r, 3000))])
    }
    client.stopClient()
    scheduleWipeAndReload(reason)
  }, [])

  // Appelé uniquement par le clic « Continuer » de l'écran de réinitialisation.
  const resetEncryption = useCallback(async (): Promise<ResetResult> => {
    const run = runRef.current
    const client = run?.client
    if (!run || !client || !run.recovery || closingRef.current) return { status: 'failed' }
    const reset = resetEncryptionIdentity(client, run.recovery)
    run.reset = reset.catch(() => {})
    const result = await reset
    // Déconnexion ou changement d'onglet pendant la réinitialisation : on ne touche plus à l'interface.
    if (result.status === 'ready' && !closingRef.current && !run.cancelled && runRef.current === run) {
      // Même départ que pour un appareil prêt dès le démarrage : le rattrapage d'historique peut commencer.
      run.stopHistoryCatchup = startHistoryCatchup(client).stop
      setState({ kind: 'ready', client, encryption: 'ready' })
    }
    return result
  }, [])

  useEffect(() => {
    if (tabs.state !== 'active') return
    closingRef.current = false
    const run: ClientRun = { cancelled: false, client: null, initialization: null, recovery: null, reset: null, stopHistoryCatchup: null }
    runRef.current = run
    const current = () => !closingRef.current && !run.cancelled && runRef.current === run
    const show = (next: AppState) => {
      if (current()) setState(next)
    }
    const initialization = (async () => {
      try {
        const wiped = await wipeIfPending()
        let session = loadSession()
        if (isLoginCallback()) {
          show({ kind: 'loading', message: 'Connexion en cours…' })
          session = await completeLogin()
        }
        if (!session) {
          return show({
            kind: 'welcome',
            error: wiped === 'expired' ? 'Votre session a expiré, merci de vous reconnecter.' : undefined,
          })
        }

        show({ kind: 'loading', message: 'Récupération de vos conversations…' })
        if (!current()) return
        const { client, recovery } = await startMatrixClient(
          session,
          () => {
            if (!current()) return
            const client = run.client
            if (client) void closeSession(client, 'expired')
            else scheduleWipeAndReload('expired')
          },
          { onClientCreated: (client) => (run.client = client) },
        )
        run.recovery = recovery
        if (!current()) return
        if (import.meta.env.DEV) Object.assign(window, { mx: client }) // debug console
        void applyPendingDisplayName(client) // prénom saisi sur la page « Rejoindre », au mieux
        const encryption = await ensureEncryption(client, recovery)
        if (!current()) return
        // Le SDK exige un appareil signé pour construire et envoyer le paquet d'historique.
        if (encryption === 'ready') run.stopHistoryCatchup = startHistoryCatchup(client).stop
        setState({ kind: 'ready', client, encryption })
      } catch (e) {
        console.error(e)
        if (current()) {
          const client = run.client
          run.client = null
          if (client) await stopMatrixClient(client)
          if (current()) setState({ kind: 'welcome', error: (e as Error).message })
        }
      }
    })()
    run.initialization = initialization
    return () => {
      run.cancelled = true
    }
  }, [tabs.state, closeSession])

  if (tabs.state === 'starting') {
    return (
      <main className="center">
        <div className="spinner" aria-hidden />
        <p>Chargement…</p>
      </main>
    )
  }

  if (tabs.state === 'unsupported') {
    return <UnsupportedBrowserScreen />
  }

  if (tabs.state === 'standby' || tabs.state === 'switching') {
    return (
      <OtherTabScreen
        canResume={tabs.canResume}
        switching={tabs.state === 'switching'}
        onTakeover={() => void tabs.takeover()}
      />
    )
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
      if (state.encryption === 'needs-recovery') {
        return <ResetEncryptionScreen onReset={resetEncryption} onLogout={() => closeSession(state.client, 'logout')} />
      }
      return <Chat client={state.client} onLogout={() => closeSession(state.client, 'logout')} />
  }
}
