// Détection de la coque native (Capacitor). Sur le web, tout ce module reste inactif.
import { Capacitor } from '@capacitor/core'
import { clientUri, parseProductUrl, redirectUri, type ProductUrl } from './links'

export const IS_NATIVE = Capacitor.isNativePlatform()

/**
 * Domaine produit : réglage au build (`VITE_PRODUCT_URL`, posé par `pnpm cap:sync` à partir de
 * `CAUSETTE_PRODUCT_URL`). Dev : http://localhost:8082. Absent du client web.
 */
export const PRODUCT: ProductUrl | null = IS_NATIVE ? parseProductUrl(import.meta.env.VITE_PRODUCT_URL ?? 'http://localhost:8082') : null

/**
 * Adresse de retour de MAS pour l'appli native : lien d'appli https `<domaine-produit>/oauth/retour`
 * (déclaré `autoVerify` dans AndroidManifest.xml), ou, en dev (http, non vérifiable) ou avec
 * `VITE_NATIVE_RETURN=scheme`, le schéma inversé du domaine produit. MAS exige que ce schéma soit le
 * domaine du `client_uri` à l'envers.
 */
export const NATIVE_REDIRECT_URI = PRODUCT ? redirectUri(PRODUCT, import.meta.env.VITE_NATIVE_RETURN === 'scheme' ? 'scheme' : undefined) : ''

/** `client_uri` de l'appli native : le domaine produit. */
export const NATIVE_CLIENT_URI = PRODUCT ? clientUri(PRODUCT) : ''
