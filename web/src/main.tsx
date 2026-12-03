import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { APP_NAME, loadConfig } from './matrix/config'
import { applyTheme } from './ui/theme'

// Pas de StrictMode : il lancerait deux fois l'initialisation du client Matrix
const root = createRoot(document.getElementById('root')!)

async function start() {
  let config
  try {
    config = await loadConfig()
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
