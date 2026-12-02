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
    root.render(
      <main className="center">
        <h1>{APP_NAME}</h1>
        <p className="error">{(e as Error).message}</p>
        <p>Vérifiez le fichier de configuration de l’instance.</p>
      </main>,
    )
    return
  }
  root.render(<App />)
}

void start()
