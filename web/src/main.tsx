import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { APP_NAME, loadConfig } from './matrix/config'
import { listenForLoginCallback } from './native/login'
import { applyTheme } from './ui/theme'

// Pas de StrictMode : il lancerait deux fois l'initialisation du client Matrix
const root = createRoot(document.getElementById('root')!)

listenForLoginCallback() // natif : retour de MAS par le schéma personnalisé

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
