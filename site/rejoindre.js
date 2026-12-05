// Page de repli /rejoindre/<domaine>#t=<jeton>. Tout se passe dans le navigateur : le fragment (#t=…)
// n'est jamais envoyé au serveur, et cette page ne fait aucune requête (CSP : connect-src 'none').
import { continueUrl, parseOrgHost, parseToken, safeInstallUrl } from '/host.js'

const PREFIX = '/rejoindre/'
const path = window.location.pathname
const value = path.startsWith(PREFIX) ? path.slice(PREFIX.length) : ''
const hash = window.location.hash
const org = parseOrgHost(value)
const token = parseToken(hash)
const url = continueUrl(value, hash)

const show = (id) => document.getElementById(id).removeAttribute('hidden')

if (org && token && url) {
  document.getElementById('org-host').textContent = org.host
  document.getElementById('continue').setAttribute('href', url)
  const install = safeInstallUrl((window.CAUSETTE_SITE || {}).installUrl)
  if (install) {
    document.getElementById('install').setAttribute('href', install)
    show('install')
  }
  show('ok')
} else {
  // Domaine ou jeton invalide : aucun lien, aucun détail technique.
  show('invalid')
}
