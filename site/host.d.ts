export function parseOrgHost(value: string): { host: string; hostname: string; scheme: 'http' | 'https' } | null
export function parseToken(hash: string): string | null
export function continueUrl(value: string, hash: string): string | null
export function safeInstallUrl(value: string): string | null
