import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Pas de StrictMode : il lancerait deux fois l'initialisation du client Matrix
createRoot(document.getElementById('root')!).render(<App />)
