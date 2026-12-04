import type { Channel as DbChannel, Message as DbMessage, User as DbUser } from '@prisma/client';
import type { Channel, ChannelKind, Message, PublicUser, Reaction } from '@app/shared';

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

/** What to load with a message so toMessage can show replies and reactions. */
export const MESSAGE_INCLUDE = {
  author: true,
  replyTo: { include: { author: true } },
  reactions: { orderBy: { createdAt: 'asc' }, select: { emoji: true, userId: true } },
} as const;

type DbMessageFull = DbMessage & {
  author: DbUser;
  replyTo?: (DbMessage & { author: DbUser }) | null;
  reactions?: { emoji: string; userId: string }[];
};

export function toMessage(m: DbMessageFull): Message {
  const reactions: Reaction[] = [];
  for (const r of m.reactions ?? []) {
    const hit = reactions.find((x) => x.emoji === r.emoji);
    if (hit) hit.userIds.push(r.userId);
    else reactions.push({ emoji: r.emoji, userIds: [r.userId] });
  }
  return {
    id: m.id,
    channelId: m.channelId,
    author: toPublicUser(m.author),
    content: m.content,
    kind: m.kind as Message['kind'],
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
    forwarded: m.forwarded,
    pinned: m.pinned,
    replyTo: m.replyTo ? { id: m.replyTo.id, author: toPublicUser(m.replyTo.author), content: m.replyTo.content.slice(0, 200) } : null,
    reactions,
  };
}
