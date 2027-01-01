import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { mapProfileToUser } from './authService';
import { AvatarService } from './avatarService';
import { User } from '../types';

export interface CoupleConnectionRow {
  user1_id: string;
  user2_id: string | null;
  status: 'pending' | 'connected' | 'rejected' | 'revoked';
}

export interface TrustedContactRow {
  requester_id: string;
  recipient_id: string;
  status: 'pending' | 'accepted' | 'rejected';
}

export interface UserBlockRow {
  blocker_id: string;
  blocked_id: string;
}

export interface DirectoryPolicyGraph {
  coupleConnections?: CoupleConnectionRow[];
  trustedContacts?: TrustedContactRow[];
  userBlocks?: UserBlockRow[];
}

export function hasBidirectionalBlock(
  userAId: string,
  userBId: string,
  blocks: UserBlockRow[] = []
): boolean {
  return blocks.some(
    (b) =>
      (b.blocker_id === userAId && b.blocked_id === userBId) ||
      (b.blocker_id === userBId && b.blocked_id === userAId)
  );
}

/**
 * Evaluates whether `viewer` may see `target` in `circle_directory`
 * according to mutual connection/trust and bidirectional blocking rules.
 */
export function isPeerAuthorizedInDirectory(
  viewer: Pick<User, 'id' | 'status' | 'partnerId'>,
  target: Pick<User, 'id' | 'status' | 'partnerId'>,
  graph: DirectoryPolicyGraph = {}
): boolean {
  if (viewer.status !== 'active' || target.status !== 'active') {
    return false;
  }
  if (viewer.id === target.id) {
    return true;
  }
  if (hasBidirectionalBlock(viewer.id, target.id, graph.userBlocks)) {
    return false;
  }

  const coupleLinks = graph.coupleConnections || [];
  const hasConnectedCouple = coupleLinks.some(
    (cc) =>
      cc.status === 'connected' &&
      cc.user1_id !== null &&
      cc.user2_id !== null &&
      cc.user1_id !== cc.user2_id &&
      ((cc.user1_id === viewer.id && cc.user2_id === target.id) ||
        (cc.user2_id === viewer.id && cc.user1_id === target.id))
  );
  if (hasConnectedCouple) {
    return true;
  }

  const hasAcceptedTrustedContact = (graph.trustedContacts || []).some(
    (tc) =>
      tc.status === 'accepted' &&
      ((tc.requester_id === viewer.id && tc.recipient_id === target.id) ||
        (tc.recipient_id === viewer.id && tc.requester_id === target.id))
  );
  if (hasAcceptedTrustedContact) {
    return true;
  }

  const hasRejectedOrRevokedCouple = coupleLinks.some(
    (cc) =>
      (cc.status === 'rejected' || cc.status === 'revoked') &&
      cc.user1_id !== null &&
      cc.user2_id !== null &&
      ((cc.user1_id === viewer.id && cc.user2_id === target.id) ||
        (cc.user2_id === viewer.id && cc.user1_id === target.id))
  );

  const hasMutualPartnerId =
    Boolean(viewer.partnerId && target.partnerId) &&
    viewer.partnerId === target.id &&
    target.partnerId === viewer.id;

  return hasMutualPartnerId && !hasRejectedOrRevokedCouple;
}

/**
 * Strips privileged/private attributes from directory peers while preserving safe display fields
 * and explicitly shared location state.
 */
export function sanitizeCircleDirectoryPeer(
  row: Record<string, any>,
  sharedLocationById: Map<string, any>
): User {
  const sharedLoc = sharedLocationById.get(row.id);
  const safeLocation =
    sharedLoc && sharedLoc.enabled === true
      ? sharedLoc
      : { enabled: false, audience: 'off', duration: 'always' };

  return mapProfileToUser({
    id: row.id,
    name: row.name,
    avatar_bg: row.avatar_bg,
    avatar_url: row.avatar_url,
    bio: row.bio,
    email: '',
    role: 'member',
    status: 'active',
    location_settings: safeLocation,
  });
}

export function mergeSelfIntoDirectory(directoryUsers: User[], selfUser: User | null): User[] {
  if (!selfUser) return directoryUsers;
  const hasSelf = directoryUsers.some((u) => u.id === selfUser.id);
  const merged = directoryUsers.map((u) =>
    u.id === selfUser.id
      ? {
          ...u,
          email: selfUser.email || u.email,
          role: selfUser.role,
          status: selfUser.status,
          avatarBg: selfUser.avatarBg || u.avatarBg,
          avatarPath: selfUser.avatarPath ?? u.avatarPath,
          avatarUrl: selfUser.avatarUrl ?? u.avatarUrl,
          partnerId: selfUser.partnerId ?? u.partnerId,
          relationshipStartDate: selfUser.relationshipStartDate ?? u.relationshipStartDate,
          locationSettings: selfUser.locationSettings ?? u.locationSettings,
          privacySettings: selfUser.privacySettings ?? u.privacySettings,
        }
      : u
  );
  return hasSelf ? merged : [...merged, selfUser];
}

/**
 * Fetches connection-scoped directory rows strictly from `circle_directory` + `shared_locations`.
 * Never reads peer rows directly from `public.profiles`.
 */
export async function fetchCircleDirectoryForUser(selfUser: User | null): Promise<User[]> {
  const supabase = getSupabaseClient();
  if (!isSupabaseConfigured() || !supabase) return selfUser ? [selfUser] : [];

  try {
    const [{ data: directory, error }, { data: sharedLocations }] = await Promise.all([
      supabase
        .from('circle_directory')
        .select('id, name, avatar_bg, bio, created_at, avatar_url')
        .order('created_at', { ascending: true }),
      supabase.from('shared_locations').select('id, location_settings'),
    ]);

    if (error) {
      console.warn('[DirectoryService] Could not refresh connection-scoped circle directory:', error.message);
      return selfUser ? [selfUser] : [];
    }

    const sharedLocationById = new Map(
      (sharedLocations || []).map((row) => [row.id, row.location_settings])
    );
    const safeUsers = (directory || []).map((row) =>
      sanitizeCircleDirectoryPeer(row, sharedLocationById)
    );
    const merged = mergeSelfIntoDirectory(safeUsers, selfUser);
    return await AvatarService.hydrateUserAvatars(merged);
  } catch (err) {
    console.warn('[DirectoryService] Circle directory refresh failed:', err);
    return selfUser ? [selfUser] : [];
  }
}
