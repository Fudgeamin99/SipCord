import type { Message } from '@app/shared';

/** Bookmarks and reminders live only on this device. */
export interface SavedMessage {
  id: string;
  channelId: string;
  /** Group id, or null for a direct message */
  serverId: string | null;
  where: string;
  author: string;
  content: string;
  createdAt: string;
}

export interface Reminder extends SavedMessage {
  at: number;
}

const BOOKMARKS = 'sipcord.bookmarks';
const REMINDERS = 'sipcord.reminders';

function read<T>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
const write = (key: string, v: unknown[]) => {
  localStorage.setItem(key, JSON.stringify(v));
  window.dispatchEvent(new Event('sipcord-saved'));
};

export const toSaved = (m: Message, serverId: string | null, where: string, author: string): SavedMessage => ({
  id: m.id, channelId: m.channelId, serverId, where, author, content: m.content.slice(0, 500), createdAt: m.createdAt,
});

export const loadBookmarks = () => read<SavedMessage>(BOOKMARKS);
export const isBookmarked = (id: string) => loadBookmarks().some((b) => b.id === id);
export function toggleBookmark(s: SavedMessage) {
  const list = loadBookmarks();
  write(BOOKMARKS, list.some((b) => b.id === s.id) ? list.filter((b) => b.id !== s.id) : [s, ...list].slice(0, 200));
}
export const removeBookmark = (id: string) => write(BOOKMARKS, loadBookmarks().filter((b) => b.id !== id));

export const loadReminders = () => read<Reminder>(REMINDERS);
export const addReminder = (r: Reminder) => write(REMINDERS, [...loadReminders(), r].slice(-100));
/** Removes and returns reminders that are due. */
export function takeDueReminders(now = Date.now()): Reminder[] {
  const list = loadReminders();
  const due = list.filter((r) => r.at <= now);
  if (due.length) write(REMINDERS, list.filter((r) => r.at > now));
  return due;
}

/** Tomorrow at 9 AM local time. */
export function tomorrowMorning(now = new Date()): number {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return +d;
}
