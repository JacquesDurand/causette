import { useEffect, useReducer } from 'react'
import { ClientEvent, MatrixEventEvent, RoomEvent, type MatrixClient } from 'matrix-js-sdk'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

/** Re-rend le composant à chaque changement pertinent côté Matrix (spike : simple et grossier). */
export function useClientUpdates(client: MatrixClient): number {
  const [tick, bump] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const events = [ClientEvent.Room, RoomEvent.Timeline, RoomEvent.Name, RoomEvent.MyMembership, MatrixEventEvent.Decrypted] as const
    for (const e of events) client.on(e as never, bump as never)
    return () => {
      for (const e of events) client.off(e as never, bump as never)
    }
  }, [client])
  return tick
}
