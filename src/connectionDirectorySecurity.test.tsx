import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import sql17 from '../supabase/chunks/17-sync-live-views-and-invitations.sql?raw';
import sql18 from '../supabase/chunks/18-proposed-trusted-contacts-and-blocks.sql?raw';
import * as supabaseClientModule from './services/supabaseClient';
import {
  fetchCircleDirectoryForUser,
  isPeerAuthorizedInDirectory,
  sanitizeCircleDirectoryPeer,
  DirectoryPolicyGraph,
} from './services/directoryService';
import { ChatService } from './services/chatService';
import { AdminService } from './services/adminService';
import { resolvePartnerContext } from './services/distanceService';
import { AuthProvider, useAuth } from './context/AuthContext';
import { User } from './types';

const makeUser = (overrides: Partial<User> & { id: string }): User => ({
  email: `${overrides.id}@private.test`,
  name: `User ${overrides.id}`,
  role: 'member',
  status: 'active',
  avatarBg: '#6366f1',
  ...overrides,
});

describe('Connection-Based Directory & Location Security', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Pure Directory Visibility Policy (Unrelated, Approved, Pending, Blocked, Trusted Contacts)', () => {
    const viewer = makeUser({ id: 'u-viewer', partnerId: 'u-partner' });
    const mutualPartner = makeUser({ id: 'u-partner', partnerId: 'u-viewer' });
    const oneWayPartnerClaimant = makeUser({ id: 'u-oneway', partnerId: 'u-viewer' });
    const connectedCouplePeer = makeUser({ id: 'u-couple' });
    const pendingCouplePeer = makeUser({ id: 'u-pending-couple' });
    const rejectedCouplePeer = makeUser({ id: 'u-rejected-couple' });
    const acceptedTrustedPeer = makeUser({ id: 'u-trusted-accepted' });
    const pendingTrustedPeer = makeUser({ id: 'u-trusted-pending' });
    const rejectedTrustedPeer = makeUser({ id: 'u-trusted-rejected' });
    const blockedByViewerPeer = makeUser({ id: 'u-blocked-by-viewer', partnerId: 'u-viewer' });
    const blockingViewerPeer = makeUser({ id: 'u-blocking-viewer' });
    const unrelatedUser = makeUser({ id: 'u-unrelated' });
    const suspendedConnection = makeUser({ id: 'u-suspended', status: 'suspended' });

    const graph: DirectoryPolicyGraph = {
      coupleConnections: [
        { user1_id: 'u-viewer', user2_id: 'u-couple', status: 'connected' },
        { user1_id: 'u-viewer', user2_id: 'u-pending-couple', status: 'pending' },
        { user1_id: 'u-rejected-couple', user2_id: 'u-viewer', status: 'rejected' },
        { user1_id: 'u-blocked-by-viewer', user2_id: 'u-viewer', status: 'connected' },
        { user1_id: 'u-viewer', user2_id: 'u-suspended', status: 'connected' },
      ],
      trustedContacts: [
        { requester_id: 'u-viewer', recipient_id: 'u-trusted-accepted', status: 'accepted' },
        { requester_id: 'u-trusted-pending', recipient_id: 'u-viewer', status: 'pending' },
        { requester_id: 'u-viewer', recipient_id: 'u-trusted-rejected', status: 'rejected' },
        { requester_id: 'u-viewer', recipient_id: 'u-blocking-viewer', status: 'accepted' },
      ],
      userBlocks: [
        { blocker_id: 'u-viewer', blocked_id: 'u-blocked-by-viewer' },
        { blocker_id: 'u-blocking-viewer', blocked_id: 'u-viewer' },
      ],
    };

    it('exposes self and mutually approved connections and accepted trusted contacts', () => {
      expect(isPeerAuthorizedInDirectory(viewer, viewer, graph)).toBe(true);
      expect(isPeerAuthorizedInDirectory(viewer, mutualPartner, graph)).toBe(true);
      expect(isPeerAuthorizedInDirectory(viewer, connectedCouplePeer, graph)).toBe(true);
      expect(isPeerAuthorizedInDirectory(viewer, acceptedTrustedPeer, graph)).toBe(true);
    });

    it('excludes unrelated users and one-way unconfirmed partner claims', () => {
      expect(isPeerAuthorizedInDirectory(viewer, unrelatedUser, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(viewer, oneWayPartnerClaimant, graph)).toBe(false);
    });

    it('excludes pending, rejected, and inactive/suspended connections', () => {
      expect(isPeerAuthorizedInDirectory(viewer, pendingCouplePeer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(viewer, rejectedCouplePeer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(viewer, pendingTrustedPeer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(viewer, rejectedTrustedPeer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(viewer, suspendedConnection, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory({ ...viewer, status: 'suspended' }, connectedCouplePeer, graph)).toBe(false);
    });

    it('blocks directory visibility in BOTH directions even over prior approved connections', () => {
      expect(isPeerAuthorizedInDirectory(viewer, blockedByViewerPeer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(blockedByViewerPeer, viewer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(viewer, blockingViewerPeer, graph)).toBe(false);
      expect(isPeerAuthorizedInDirectory(blockingViewerPeer, viewer, graph)).toBe(false);
    });
  });

  describe('2. Frontend Directory Queries, Sanitization & Admin Separation', () => {
    it('queries only circle_directory and shared_locations (never raw profiles) and strips peer private fields', async () => {
      const queriedRelations: string[] = [];
      const mockSupabase = {
        from: vi.fn((relation: string) => {
          queriedRelations.push(relation);
          if (relation === 'circle_directory') {
            return {
              select: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: 'peer-1',
                      name: 'Maya',
                      avatar_bg: '#ec4899',
                      bio: 'Partner',
                      // Even if poisoned columns appeared in a stub, sanitizer strips them:
                      email: 'secret@example.com',
                      role: 'admin',
                      status: 'suspended',
                      privacy_settings: { externalTranslationConsent: true },
                    },
                  ],
                  error: null,
                }),
              }),
            };
          }
          if (relation === 'shared_locations') {
            return {
              select: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'peer-1',
                    location_settings: { enabled: true, audience: 'partner', duration: 'always' },
                  },
                ],
                error: null,
              }),
            };
          }
          throw new Error(`Unexpected raw table query: ${relation}`);
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const self = makeUser({ id: 'self-1', email: 'me@example.com', role: 'member' });
      const result = await fetchCircleDirectoryForUser(self);

      expect(queriedRelations).toEqual(['circle_directory', 'shared_locations']);
      expect(queriedRelations).not.toContain('profiles');

      const peer = result.find((u) => u.id === 'peer-1');
      expect(peer).toBeDefined();
      expect(peer?.email).toBe('');
      expect(peer?.role).toBe('member');
      expect(peer?.status).toBe('active');
      expect(peer?.locationSettings?.enabled).toBe(true);
    });

    it('drops location data defensively if shared_locations row has enabled=false', () => {
      const sanitized = sanitizeCircleDirectoryPeer(
        { id: 'peer-2', name: 'Trusted Friend', avatar_bg: '#10b981', bio: '' },
        new Map([['peer-2', { enabled: false, audience: 'partner', coordinates: { city: 'Paris', latitude: 48.8, longitude: 2.3 } }]])
      );
      expect(sanitized.locationSettings?.enabled).toBe(false);
      expect(sanitized.locationSettings?.coordinates).toBeUndefined();
    });

    it('keeps admin users scoped to circle_directory in AuthContext.users while loading adminUsers separately', async () => {
      const adminSelf = makeUser({ id: 'admin-uuid', email: 'admin@example.com', role: 'admin', status: 'active' });
      const unconnectedUser = makeUser({ id: 'stranger-uuid', email: 'stranger@example.com', role: 'member', status: 'active' });

      vi.spyOn(AdminService, 'fetchCircleMembers').mockResolvedValue({
        users: [adminSelf, unconnectedUser],
        error: null,
      });
      vi.spyOn(AdminService, 'fetchInvitations').mockResolvedValue({ invitations: [], error: null });

      const mockSupabase = {
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: 'admin-uuid' } } },
            error: null,
          }),
          onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        },
        from: vi.fn((relation: string) => {
          if (relation === 'profiles') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  maybeSingle: vi.fn().mockResolvedValue({
                    data: {
                      id: 'admin-uuid',
                      email: 'admin@example.com',
                      name: 'Alex',
                      role: 'admin',
                      status: 'active',
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (relation === 'circle_directory') {
            return {
              select: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({
                  // Admin has no accepted peer connections yet -> only self
                  data: [{ id: 'admin-uuid', name: 'Alex', avatar_bg: '#6366f1', bio: '' }],
                  error: null,
                }),
              }),
            };
          }
          if (relation === 'shared_locations') {
            return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
          }
          if (relation === 'location_audit_logs' || relation === 'user_device_sessions') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  order: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
                order: vi.fn().mockResolvedValue({ data: [], error: null }),
              }),
            };
          }
          return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      let capturedAuth: any;
      const Probe: React.FC = () => {
        capturedAuth = useAuth();
        return <div data-testid="auth-probe">{capturedAuth.users.length}</div>;
      };

      render(
        <AuthProvider isTestEnv={false} useSupabaseState={true} saved={null}>
          <Probe />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(capturedAuth.adminUsers.length).toBe(2);
      });

      // Circle directory (`users`) contains ONLY self; unrelated adminUsers member must NOT leak into peer UI
      expect(capturedAuth.users.map((u: User) => u.id)).toEqual(['admin-uuid']);
      expect(capturedAuth.adminUsers.map((u: User) => u.id)).toContain('stranger-uuid');
      const { partner } = resolvePartnerContext(capturedAuth.currentUser, capturedAuth.users, []);
      expect(partner).toBeNull();
      expect(screen.getByTestId('auth-probe').textContent).toBe('1');
    });

    it('never exposes suspended users as fallback partners and skips non-directory DM creation in ChatService', async () => {
      const me = makeUser({ id: 'me-1' });
      const suspended = makeUser({ id: 'susp-1', status: 'suspended' });
      expect(resolvePartnerContext(me, [me, suspended], []).partner).toBeNull();

      const fromTables: string[] = [];
      const mockSupabase = {
        from: vi.fn((table: string) => {
          fromTables.push(table);
          if (table === 'conversations') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    limit: vi.fn().mockReturnValue({
                      maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'group-1' }, error: null }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === 'conversation_participants') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    maybeSingle: vi.fn().mockResolvedValue({ data: { user_id: 'me-1' }, error: null }),
                  }),
                }),
              }),
            };
          }
          if (table === 'circle_directory') {
            return {
              select: vi.fn().mockReturnValue({
                neq: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      await ChatService.bootstrapDefaultConversations('me-1');
      expect(fromTables).toContain('circle_directory');
      expect(fromTables).not.toContain('profiles');
    });
  });

  describe('3. Proposed SQL Migration Security Assertions (17 & 18)', () => {
    it('17-sync-live-views-and-invitations.sql locks down circle_directory, admin_directory, and shared_locations using existing tables only', () => {
      expect(sql17).toContain('CREATE OR REPLACE VIEW public.circle_directory');
      expect(sql17).toContain('WITH (security_barrier = true)');
      expect(sql17).toContain("cc.status = 'connected'");
      expect(sql17).toContain('me.partner_id = p.id');
      expect(sql17).toContain('p.partner_id = me.id');
      expect(sql17).toContain("p.status = 'active'");
      expect(sql17).toContain('REVOKE ALL ON TABLE public.circle_directory FROM PUBLIC, anon');
      expect(sql17).toContain('REVOKE ALL ON TABLE public.couple_connections FROM PUBLIC, anon');
      expect(sql17).toContain("p.location_settings->>'audience' = 'partner_and_admin'");
      expect(sql17).not.toContain('CREATE TABLE');
    });

    it('18-proposed-trusted-contacts-and-blocks.sql adds recipient-only accepted trusted_contacts and bidirectional user_blocks', () => {
      expect(sql18).toContain('CREATE TABLE IF NOT EXISTS public.user_blocks');
      expect(sql18).toContain('CREATE TABLE IF NOT EXISTS public.trusted_contacts');
      expect(sql18).toContain("tc.status = 'accepted'");
      expect(sql18).toContain('recipient_id = (SELECT auth.uid())');
      expect(sql18).toContain('(b.blocker_id = (SELECT auth.uid()) AND b.blocked_id = p.id)');
      expect(sql18).toContain('(b.blocker_id = p.id AND b.blocked_id = (SELECT auth.uid()))');
    });
  });
});
