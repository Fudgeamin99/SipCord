import { db } from './db';

export async function isMember(userId: string, serverId: string): Promise<boolean> {
  const m = await db.member.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!m;
}

/** Returns the channel if the user may read and write it, otherwise null. */
export async function channelForUser(userId: string, channelId: string) {
  const channel = await db.channel.findUnique({
    where: { id: channelId },
    include: { participants: true },
  });
  if (!channel) return null;
  if (channel.kind === 'dm') {
    return channel.participants.some((p) => p.userId === userId) ? channel : null;
  }
  if (!channel.serverId) return null;
  return (await isMember(userId, channel.serverId)) ? channel : null;
}

/** Users who share at least one server or DM with this user. */
export async function contactIds(userId: string): Promise<Set<string>> {
  const [members, dms] = await Promise.all([
    db.member.findMany({
      where: { server: { members: { some: { userId } } } },
      select: { userId: true },
    }),
    db.dmParticipant.findMany({
      where: { channel: { participants: { some: { userId } } } },
      select: { userId: true },
    }),
  ]);
  const ids = new Set<string>([...members, ...dms].map((r) => r.userId));
  ids.delete(userId);
  return ids;
}

export async function sharesSpace(a: string, b: string): Promise<boolean> {
  return (await contactIds(a)).has(b);
}

export type Role = 'owner' | 'admin' | 'member';

export async function roleIn(userId: string, serverId: string): Promise<Role | null> {
  const m = await db.member.findUnique({ where: { userId_serverId: { userId, serverId } }, select: { role: true } });
  return (m?.role as Role) ?? null;
}

export const isAdminRole = (r: Role | null) => r === 'owner' || r === 'admin';
