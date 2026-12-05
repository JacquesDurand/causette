import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { APP_NAME, getConfig, loadConfig } from './matrix/config'
import { IS_NATIVE } from './native/platform'
import { applyTheme } from './ui/theme'

// Pas de StrictMode : il lancerait deux fois l'initialisation du client Matrix
const root = createRoot(document.getElementById('root')!)

// Natif : l'organisation vient du lien d'invitation, pas de /config.json (module chargé à la demande).
async function startNativeShell(): Promise<boolean> {
  const [{ startNative }, { NoOrganizationScreen, NoticeScreen }] = await Promise.all([
    import('./native/start'),
    import('./native/NativeScreens'),
  ])
  const started = await startNative()
  if (started.kind === 'no-organization') root.render(<NoOrganizationScreen />)
  if (started.kind === 'notice') {
    root.render(<NoticeScreen notice={started.notice} onClose={() => window.location.replace('/')} />)
  }
  return started.kind === 'app'
}

async function start() {
  let config
  try {
    if (IS_NATIVE) {
      if (!(await startNativeShell())) return
      config = getConfig()
    } else {
      config = await loadConfig()
    }
  } catch (e) {
    console.error(e)
    root.render(
      <main className="center">
        <h1>{APP_NAME}</h1>
        <p>Causette n’est pas disponible pour le moment. Prévenez la personne qui gère votre espace.</p>
      </main>,
    )
    return
  }
  applyTheme(config.theme)
  root.render(<App />)
}

void start()
