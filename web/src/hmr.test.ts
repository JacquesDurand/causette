import { describe, expect, it } from 'vitest'
import appSource from './App.tsx?raw'
import authSource from './matrix/auth.ts?raw'
import clientSource from './matrix/client.ts?raw'
import encryptionSource from './matrix/encryption.ts?raw'
import refreshCoordinatorSource from './matrix/refreshCoordinator.ts?raw'
import tabLockSource from './matrix/tabLock.ts?raw'
import chatSource from './ui/Chat.tsx?raw'
import useClientUpdatesSource from './ui/useClientUpdates.ts?raw'
import useTabLockSource from './ui/useTabLock.ts?raw'

const sources = {
  'App.tsx': appSource,
  'matrix/auth.ts': authSource,
  'matrix/client.ts': clientSource,
  'matrix/encryption.ts': encryptionSource,
  'matrix/refreshCoordinator.ts': refreshCoordinatorSource,
  'matrix/tabLock.ts': tabLockSource,
  'ui/Chat.tsx': chatSource,
  'ui/useClientUpdates.ts': useClientUpdatesSource,
  'ui/useTabLock.ts': useTabLockSource,
}

const fullReload =
  /if \(import\.meta\.hot\) \{\s*import\.meta\.hot\.accept\(\(\) => import\.meta\.hot!\.invalidate\(\)\)\s*\}/

describe('rechargement à chaud', () => {
  for (const [module, source] of Object.entries(sources)) {
    it(`${module} impose un rechargement complet`, () => {
      expect(source).toMatch(fullReload)
    })
  }
})
