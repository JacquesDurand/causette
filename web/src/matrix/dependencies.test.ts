import { describe, expect, it } from 'vitest'
import appPackage from '../../package.json?raw'
import sdkPackage from '../../node_modules/matrix-js-sdk/package.json?raw'
import rustCryptoTypes from '../../node_modules/matrix-js-sdk/lib/rust-crypto/rust-crypto.d.ts?raw'

const CRYPTO_WASM = '@matrix-org/matrix-sdk-crypto-wasm'

function dependencyVersion(packageJson: string, name: string): string | undefined {
  return (JSON.parse(packageJson) as { dependencies?: Record<string, string> }).dependencies?.[name]
}

describe('dépendances', () => {
  // Le module de chiffrement n'est importé que par matrix-js-sdk. Il est déclaré en
  // dépendance directe seulement pour que Vite (pnpm dev) le résolve depuis le SDK
  // pré-bundlé ; sa version doit donc être exactement celle qu'exige le SDK, sinon
  // pnpm installe deux copies et seule celle du SDK est réellement utilisée.
  it(`épingle ${CRYPTO_WASM} sur la version exigée par matrix-js-sdk`, () => {
    expect(dependencyVersion(appPackage, CRYPTO_WASM)).toBe(dependencyVersion(sdkPackage, CRYPTO_WASM))
  })

  it('signale la suppression de la méthode interne utilisée pour le rattrapage de l’historique', () => {
    // shareRoomHistoryWithUser est sur RustCrypto, mais pas sur CryptoApi en 45.2.0.
    // Ce test doit échouer si une montée du SDK supprime ou renomme cette méthode.
    expect(rustCryptoTypes).toContain('shareRoomHistoryWithUser(roomId: string, userId: string): Promise<void>;')
  })
})
