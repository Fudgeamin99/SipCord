import type { Channel as DbChannel, Message as DbMessage, User as DbUser } from '@prisma/client';
import type { Channel, ChannelKind, Message, PublicUser } from '@app/shared';

export function toPublicUser(u: Pick<DbUser, 'id' | 'displayName' | 'publicSipUri'>): PublicUser {
  return { id: u.id, displayName: u.displayName, publicSipUri: u.publicSipUri };
}

export function toChannel(c: DbChannel, participants?: PublicUser[]): Channel {
  return {
    id: c.id,
    serverId: c.serverId,
    name: c.name,
    kind: c.kind as ChannelKind,
    position: c.position,
    ...(participants ? { participants } : {}),
  };
}

export function toMessage(m: DbMessage & { author: DbUser }): Message {
  return {
    id: m.id,
    channelId: m.channelId,
    author: toPublicUser(m.author),
    content: m.content,
    kind: m.kind as Message['kind'],
    createdAt: m.createdAt.toISOString(),
  };
}
