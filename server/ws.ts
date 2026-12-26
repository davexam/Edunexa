import { db } from './db.ts';
import type { AuthUser } from './auth.ts';

/**
 * Serverless-safe notification hook.
 * Persistent notifications are already inserted into the `notifications` table
 * and delivered to clients via REST polling so no stateful WebSocket server is required.
 */
export function pushUserNotification(_userId: string, _notification: Record<string, unknown>): void {
  // Intentionally no-op in serverless REST-sync mode.
}

export async function getLiveRoster(liveClassId: string) {
  return db
    .prepare(`
      SELECT p.id, p.user_id, p.joined_at, p.left_at, p.last_seen_at, p.connection_status,
             p.attendance_duration, p.hand_raised, p.is_muted, u.full_name, u.role
      FROM live_class_participants p
      JOIN users u ON u.id = p.user_id
      WHERE p.live_class_id = ?
      ORDER BY p.joined_at ASC
    `)
    .all(liveClassId);
}

export async function canAccessChatRoom(user: AuthUser, roomId: string): Promise<boolean> {
  const room = (await db
    .prepare('SELECT school_id, room_type FROM chat_rooms WHERE id = ?')
    .get(roomId)) as
    | { school_id: string; room_type: string }
    | undefined;
  if (!room) return false;
  if (user.role === 'global_admin') return true;
  if (room.school_id !== user.school_id) return false;
  if (user.role === 'school_admin') return true;
  const member = await db
    .prepare('SELECT id FROM chat_room_members WHERE room_id = ? AND user_id = ?')
    .get(roomId, user.id);
  if (member) return true;
  if (
    room.room_type === 'course_discussion' ||
    room.room_type === 'live_class' ||
    room.room_type === 'class_group'
  ) {
    if (user.role === 'teacher' || user.role === 'student') return true;
  }
  return false;
}
