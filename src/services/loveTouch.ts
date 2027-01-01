import type { Conversation, Message, User } from '../types';

export const LOVE_TOUCH = '💓 Love Touch';
export const ACKNOWLEDGEMENT = '❤️';

// A touch is an ordinary DM. Only the other member's own heart counts as an acknowledgement.
export function linkedPair(me: User, other: User) {
  return me.status === 'active' && other.status === 'active' && other.id !== me.id &&
    me.partnerId === other.id && other.partnerId === me.id;
}

export function partnerForChat(c: Conversation, me?: User | null, other?: User | null) {
  if (!me || !other || !linkedPair(me, other) || c.type !== 'direct' ||
      c.participantIds.length !== 2 || !c.participantIds.includes(me.id) ||
      !c.participantIds.includes(other.id)) return undefined;
  return other.id;
}

export function touchStatus(message: Message, viewerId: string, peerId?: string) {
  if (!peerId || message.text !== LOVE_TOUCH || message.isEdited || message.attachments?.length) return null;
  const mine = message.senderId === viewerId;
  if (!mine && message.senderId !== peerId) return null;
  const acknowledged = message.reactions?.[ACKNOWLEDGEMENT]?.includes(mine ? peerId : viewerId);
  return mine ? (acknowledged ? 'acknowledged' : 'waiting') : (acknowledged ? 'responded' : 'received');
}

// Keep the authorized directory intact. Never infer a pair from a friend or a profile field.
export function markConnectedPair(users: User[], viewer: string, links: { user1_id: string; user2_id: string | null }[]) {
  const ids = new Set(links.flatMap(link => {
    const id = link.user1_id === viewer ? link.user2_id : link.user2_id === viewer ? link.user1_id : null;
    return id && id !== viewer ? [id] : [];
  }));
  const partner = ids.size === 1 ? users.find(u => ids.has(u.id) && u.status === 'active') : undefined;
  return users.map(u => ({
    ...u,
    partnerId: u.id === viewer ? partner?.id : u.id === partner?.id ? viewer : undefined,
  }));
}
