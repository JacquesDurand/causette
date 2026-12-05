// Validation du domaine de l'organisation et construction du lien « Continuer dans le navigateur ».
// Module sans accès au DOM : testé depuis web/ (web/src/site/host.test.ts).

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
// Nom de domaine : au moins deux étiquettes, la dernière commençant par une lettre (pas d'adresse IP déguisée).
const DOMAIN = new RegExp(`^(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
const PORT = /^[1-9][0-9]{0,4}$/
const TOKEN = /^[A-Za-z0-9_-]{1,512}$/
// Hôtes de développement : seuls à pouvoir être joints en http.
const LOCAL_HOSTS = ['localhost', '127.0.0.1']

/**
 * Valide la valeur du chemin `/rejoindre/<valeur>` : un nom d'hôte seul (domaine valide, `localhost`
 * ou `127.0.0.1`), éventuellement suivi de `:port`. Rien d'autre : ni chemin, ni identifiants, ni
 * schéma, ni espace, ni caractère encodé. Renvoie `{ host, hostname, scheme }` ou `null`.
 */
export function parseOrgHost(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 260) return null
  const m = /^([^:]+)(?::([^:]*))?$/.exec(value)
  if (!m) return null
  const hostname = m[1].toLowerCase()
  const port = m[2]
  if (port !== undefined && (!PORT.test(port) || Number(port) > 65535)) return null
  const local = LOCAL_HOSTS.includes(hostname)
  if (!local && (hostname.length > 253 || !DOMAIN.test(hostname))) return null
  return {
    host: port === undefined ? hostname : `${hostname}:${port}`,
    hostname,
    scheme: local ? 'http' : 'https',
  }
}

/** Extrait le jeton de `#t=<jeton>` (alphabet base64 URL), ou `null`. */
export function parseToken(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#t=')) return null
  const token = hash.slice(3)
  return TOKEN.test(token) ? token : null
}

/** `<schéma>://<host>/rejoindre#t=<jeton>`, ou `null` si le domaine ou le jeton est invalide. */
export function continueUrl(value, hash) {
  const org = parseOrgHost(value)
  const token = parseToken(hash)
  if (!org || !token) return null
  return `${org.scheme}://${org.host}/rejoindre#t=${token}`
}

/** Lien « Installer l'appli » : seulement http(s), sinon on ne l'affiche pas. */
export function safeInstallUrl(value) {
  if (typeof value !== 'string' || value === '') return null
  try {
    const u = new URL(value)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null
  } catch {
    return null
  }
}
