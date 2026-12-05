// Détection de la coque native (Capacitor). Sur le web, tout ce module reste inactif.
import { Capacitor } from '@capacitor/core'

export const IS_NATIVE = Capacitor.isNativePlatform()

/**
 * Adresse de retour de MAS pour l'appli native (schéma personnalisé, déclaré dans AndroidManifest.xml).
 * En production, MAS exige que le schéma soit le domaine du `client_uri` à l'envers.
 */
export const NATIVE_REDIRECT_URI = 'coop.causette.app:/callback'
