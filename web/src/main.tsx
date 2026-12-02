import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { APP_NAME, loadConfig } from './matrix/config'

// Pas de StrictMode : il lancerait deux fois l'initialisation du client Matrix
const root = createRoot(document.getElementById('root')!)

async function start() {
  try {
    await loadConfig()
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
  root.render(<App />)
}

void start()
