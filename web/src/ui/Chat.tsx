import { useEffect, useMemo, useRef, useState } from 'react'
import { EventType, KnownMembership, MsgType, Preset, type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk'
import { checkIsAdmin } from '../accueil/admin'
import { acceptBotInvites, fetchBotUserId } from '../accueil/commonGroup'
import { getConfig } from '../matrix/config'
import { AssociationInviteDialog } from './AssociationInviteDialog'
import { AssociationMembersDialog } from './AssociationMembersDialog'
import { arrivalTs, visibleMessages } from './timeline'
import { CreateGroupDialog } from './CreateGroupDialog'
import { InviteMemberDialog } from './InviteMemberDialog'
import { useClientUpdates } from './useClientUpdates'
import { unconnectedNotice, useUnconnectedMembers } from './useUnconnectedMembers'
import { describeInviteError } from './userId'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

interface Props {
  client: MatrixClient
  onLogout: () => void
}

export function Chat({ client, onLogout }: Props) {
  const tick = useClientUpdates(client)
  const [selected, setSelected] = useState<string | null>(null)
  const [creatingGroup, setCreatingGroup] = useState(false)
  // Un message d'erreur d'invitation par groupe : des invitations qui échouent dans n'importe quel ordre
  // ne s'écrasent pas, et chacun reste rattaché à son groupe.
  const [inviteNotices, setInviteNotices] = useState<Record<string, string>>({})
  const [isAdmin, setIsAdmin] = useState(false)
  const [invitingToAssociation, setInvitingToAssociation] = useState(false)
  const [managingMembers, setManagingMembers] = useState(false)
  const organization = getConfig().organization

  // Pas de route « suis-je admin ? » : le service accueil répond 200 aux admins, 403 aux autres.
  useEffect(() => {
    let active = true
    const token = client.getAccessToken()
    if (token) {
      void checkIsAdmin(token).then((admin) => {
        if (active) setIsAdmin(admin)
      })
    }
    return () => {
      active = false
    }
  }, [client])

  const rooms = useMemo(
    () =>
      client
        .getRooms()
        .filter((r) => [KnownMembership.Join, KnownMembership.Invite].includes(r.getMyMembership() as KnownMembership))
        .sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, tick],
  )
  const room = selected ? client.getRoom(selected) : null

  // Groupe commun : les invitations du robot Causette sont acceptées sans écran, les autres jamais.
  const botUserId = useRef<Promise<string | null> | null>(null)
  const attemptedJoins = useRef(new Set<string>())
  useEffect(() => {
    if (!rooms.some((r) => r.getMyMembership() === KnownMembership.Invite)) return
    botUserId.current ??= fetchBotUserId()
    void botUserId.current.then((bot) => {
      if (bot) void acceptBotInvites(client, bot, attemptedJoins.current)
      else botUserId.current = null
    })
  }, [client, rooms])

  const createGroup = async (name: string, invite?: string) => {
    const { room_id } = await client.createRoom({
      name,
      preset: Preset.PrivateChat,
      initial_state: [{ type: EventType.RoomEncryption, state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
    })
    setSelected(room_id)
    if (!invite) return
    try {
      await client.invite(room_id, invite)
      setInviteNotices(({ [room_id]: _done, ...others }) => others)
    } catch (e) {
      setInviteNotices((notices) => ({ ...notices, [room_id]: describeInviteError(e) }))
    }
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <header>
          <div className="brand">
            {organization?.logoUrl && (
              <img
                className="logo"
                src={organization.logoUrl}
                alt={organization.name}
                onError={(e) => {
                  e.currentTarget.hidden = true
                }}
              />
            )}
            <strong>{client.getUser(client.getSafeUserId())?.displayName ?? client.getSafeUserId()}</strong>
          </div>
          <button className="link" onClick={onLogout}>
            Se déconnecter
          </button>
        </header>
        <button className="primary" onClick={() => setCreatingGroup(true)}>
          + Nouveau groupe
        </button>
        {isAdmin && (
          <>
            <button className="secondary" onClick={() => setInvitingToAssociation(true)}>
              Inviter dans l’association
            </button>
            <AssociationInviteDialog
              open={invitingToAssociation}
              onClose={() => setInvitingToAssociation(false)}
              getToken={() => client.getAccessToken()}
            />
            <button className="secondary" onClick={() => setManagingMembers(true)}>
              Membres de l’association
            </button>
            <AssociationMembersDialog
              open={managingMembers}
              onClose={() => setManagingMembers(false)}
              getToken={() => client.getAccessToken()}
              selfUserId={client.getUserId()}
            />
          </>
        )}
        <CreateGroupDialog open={creatingGroup} onClose={() => setCreatingGroup(false)} onCreate={createGroup} />
        <ul className="rooms">
          {rooms.map((r) => (
            <li key={r.roomId}>
              <button className={r.roomId === selected ? 'room active' : 'room'} onClick={() => setSelected(r.roomId)}>
                <span>{r.name}</span>
                {r.getMyMembership() === KnownMembership.Invite && <span className="badge">Invitation</span>}
              </button>
            </li>
          ))}
          {rooms.length === 0 && <li className="empty">Aucune conversation pour l’instant.</li>}
        </ul>
      </aside>
      <section className="conversation">
        {selected && inviteNotices[selected] && <p className="error notice" role="alert">{inviteNotices[selected]}</p>}
        {room ? <RoomView client={client} room={room} tick={tick} /> : <p className="empty center">Choisissez une conversation.</p>}
      </section>
    </div>
  )
}

function RoomView({ client, room, tick }: { client: MatrixClient; room: Room; tick: number }) {
  const [draft, setDraft] = useState('')
  const [inviting, setInviting] = useState(false)
  const bottom = useRef<HTMLDivElement>(null)
  const unconnected = useUnconnectedMembers(client, room)
  const events = room.getLiveTimeline().getEvents()
  const { shown, hiddenBefore } = visibleMessages(events, arrivalTs(room, client.getUserId()))

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' })
  }, [events.length, tick])

  if (room.getMyMembership() === KnownMembership.Invite) {
    return (
      <div className="center">
        <p>Vous êtes invité·e à rejoindre « {room.name} ».</p>
        <button className="primary big" onClick={() => client.joinRoom(room.roomId)}>
          Rejoindre
        </button>
      </div>
    )
  }

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = draft.trim()
    if (!body) return
    setDraft('')
    await client.sendMessage(room.roomId, { msgtype: MsgType.Text, body })
  }

  return (
    <>
      <header className="room-header">
        <h2>{room.name}</h2>
        {room.hasEncryptionStateEvent() && <span className="lock" title="Conversation chiffrée">🔒</span>}
        <button className="link invite" onClick={() => setInviting(true)}>
          Inviter quelqu’un
        </button>
        <InviteMemberDialog
          open={inviting}
          onClose={() => setInviting(false)}
          onInvite={(userId) => client.invite(room.roomId, userId)}
        />
      </header>
      <div className="timeline">
        {hiddenBefore > 0 && (
          <p className="timeline-note">Les messages échangés avant votre arrivée dans ce groupe ne sont pas affichés.</p>
        )}
        {shown.map((ev) => (
          <Message key={ev.getId() ?? ev.getTxnId()} ev={ev} mine={ev.getSender() === client.getUserId()} room={room} />
        ))}
        <div ref={bottom} />
      </div>
      {unconnected.length > 0 && (
        <p className="pending-notice" role="status">
          {unconnectedNotice(unconnected)}
        </p>
      )}
      <form className="composer" onSubmit={send}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Écrire un message…" aria-label="Message" />
        <button className="primary" type="submit">
          Envoyer
        </button>
      </form>
    </>
  )
}

function Message({ ev, mine, room }: { ev: MatrixEvent; mine: boolean; room: Room }) {
  const sender = room.getMember(ev.getSender() ?? '')?.name ?? ev.getSender()
  // Jamais de "Unable to decrypt" brut : un message rassurant à la place
  const text = ev.isDecryptionFailure()
    ? 'Ce message n’est pas encore lisible sur cet appareil.'
    : ev.isBeingDecrypted() || ev.getType() === EventType.RoomMessageEncrypted
      ? '…'
      : (ev.getContent().body as string | undefined)
  return (
    <div className={mine ? 'msg mine' : 'msg'}>
      {!mine && <div className="sender">{sender}</div>}
      <div className={ev.isDecryptionFailure() ? 'bubble muted' : 'bubble'}>{text}</div>
    </div>
  )
}
