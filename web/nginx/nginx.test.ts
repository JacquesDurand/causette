// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const CHECK = fileURLToPath(new URL('./docker-entrypoint.d/05-check-connect-src.sh', import.meta.url))
const TEMPLATE = fileURLToPath(new URL('./default.conf.template', import.meta.url))

function runCheck(connectSrc: string | undefined) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH }
  if (connectSrc !== undefined) env.CAUSETTE_CONNECT_SRC = connectSrc
  return spawnSync('sh', [CHECK], { env, encoding: 'utf8' })
}

describe('05-check-connect-src.sh', () => {
  it('échoue avec un message en français si la variable est absente', () => {
    const result = runCheck(undefined)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('CAUSETTE_CONNECT_SRC')
    expect(result.stderr).toContain('absente ou vide')
  })

  it('échoue si la variable est vide', () => {
    expect(runCheck('').status).not.toBe(0)
  })

  it('échoue si la valeur contient des caractères qui casseraient la CSP', () => {
    const result = runCheck("https://a.example; script-src 'unsafe-inline'")
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('ne doit contenir que des adresses')
  })

  it('échoue si la valeur ne contient que des espaces', () => {
    const result = runCheck('   ')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('aucune adresse')
  })

  it('échoue si la valeur contient un retour à la ligne', () => {
    const result = runCheck('https://matrix.example.org\nhttps://auth.example.org')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('retour à la ligne')
  })

  it('accepte une liste d\'origines séparées par des espaces', () => {
    const result = runCheck('https://matrix.example.org https://auth.example.org:8443 http://[::1]:8008')
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
  })
})

describe('default.conf.template', () => {
  const template = readFileSync(TEMPLATE, 'utf8')

  it('ne contient aucune adresse localhost', () => {
    expect(template).not.toMatch(/localhost|127\.0\.0\.1/)
  })

  it('insère CAUSETTE_CONNECT_SRC après \'self\' dans connect-src', () => {
    expect(template).toContain("connect-src 'self' ${CAUSETTE_CONNECT_SRC};")
  })

  it('garde les variables nginx ($uri) intactes', () => {
    expect(template).toContain('try_files $uri $uri/ /index.html;')
  })

  it('ouvre CORS pour le seul /config.json (lu par l\'appli Android) et garde les en-têtes de sécurité', () => {
    expect(template.match(/Access-Control-Allow-Origin/g)).toHaveLength(1)
    const block = /location = \/config\.json \{([^}]*)\}/.exec(template)![1]
    expect(block).toContain('Access-Control-Allow-Origin "*"')
    expect(block).toContain('Content-Security-Policy')
    expect(block).toContain('X-Content-Type-Options')
    expect(block).not.toContain('Allow-Credentials')
  })
})
