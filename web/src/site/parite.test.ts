// @vitest-environment node
// `src/native/orgHost.ts` (appli) est une copie de `site/host.js` (page de repli) : mêmes réponses sur les mêmes cas.
// Ce fichier est exclu de tsc (il importe ../site, absent du contexte de build Docker), comme host.test.ts.
import { describe, expect, it } from 'vitest'
import { parseOrgHost, parseToken } from '../../../site/host.js'
import { parseOrgHost as appOrgHost, parseToken as appToken } from '../native/orgHost'

const HOSTS = [
  'chat.asso.org', 'Chat.Asso.ORG', 'chat.asso.org:8443', 'xn--caf-dma.example', 'localhost', 'localhost:8081',
  '127.0.0.1:8081', '', 'asso', '10.0.0.1', '192.168.1.10:80', 'chat.asso.org:0', 'chat.asso.org:65536',
  'chat.asso.org:80:80', 'chat.asso.org/x', 'user@chat.asso.org', 'https://chat.asso.org', 'chat asso.org',
  'chat.asso.org%2Fx', '-a.asso.org', 'a-.asso.org', `${'a'.repeat(64)}.org`, `${'a.'.repeat(130)}org`, 'chat.asso.1org',
]
const HASHES = ['#t=abc_DEF-123', '#t=', '#t=a b', '#t=abc&x=1', '', '#x=1', '?t=abc', `#t=${'a'.repeat(512)}`, `#t=${'a'.repeat(513)}`]

describe('parité avec site/host.js', () => {
  it.each(HOSTS)('parseOrgHost(%j)', (value) => {
    expect(appOrgHost(value)).toEqual(parseOrgHost(value))
  })
  it.each(HASHES)('parseToken(%j)', (hash) => {
    expect(appToken(hash)).toEqual(parseToken(hash))
  })
})
