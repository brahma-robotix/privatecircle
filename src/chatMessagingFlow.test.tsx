import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ChatService, formatChatError } from './services/chatService';
import { ContactsService } from './services/contactsService';
import {
  MediaStorageService,
  ATTACHMENT_SIGNED_URL_TTL_SECONDS,
  clampSignedUrlTtl,
} from './services/mediaStorageService';
import * as supabaseClientModule from './services/supabaseClient';
import sql20 from '../supabase/chunks/20-chat-direct-messaging-and-privacy.sql?raw';
import { Sidebar } from './components/chat/Sidebar';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { ChatArea } from './components/chat/ChatArea';
import { MessageBubble } from './components/chat/MessageBubble';
import { TrustedContactsPanel } from './components/contacts/TrustedContactsPanel';
import { useApp } from './context/AppContext';
import { Conversation, Message, User } from './types';

vi.mock('./context/AppContext', () => ({
  useApp: vi.fn(),
}));

const adminUser: User = {
  id: 'admin-1',
  name: 'Circle Admin',
  email: 'admin@example.test',
  role: 'admin',
  status: 'active',
  avatarBg: '#4f46e5',
};

const memberA: User = {
  id: 'member-a',
  name: 'Member A',
  email: 'a@example.test',
  role: 'member',
  status: 'active',
  avatarBg: '#e11d48',
};

const memberB: User = {
  id: 'member-b',
  name: 'Member B',
  email: '',
  role: 'member',
  status: 'active',
  avatarBg: '#0ea5e9',
  bio: 'Approved trusted friend',
};

const memberC: User = {
  id: 'member-c',
  name: 'Member C',
  email: 'c@example.test',
  role: 'member',
  status: 'active',
  avatarBg: '#f59e0b',
};

describe('Step 1: PrivateCircle Direct Messaging & Privacy (Mocked Client + Static SQL Audit)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. ChatService RPC wrappers (Member-to-Member, Member-to-Admin, Admin-to-Member)', () => {
    it('Scenario 1 & 8: starts a direct conversation with approved Member B via RPC and formats missing RPC / unauthorized errors clearly', async () => {
      const rpc = vi.fn().mockResolvedValue({ data: 'conv-ab', error: null });
      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({ rpc } as any);

      const first = await ChatService.startDirectConversation(memberB.id);
      const second = await ChatService.startDirectConversation(memberB.id);

      expect(first).toEqual({ conversationId: 'conv-ab', error: null });
      expect(second).toEqual({ conversationId: 'conv-ab', error: null });
      expect(rpc).toHaveBeenCalledWith('start_direct_conversation', {
        p_target_user_id: memberB.id,
      });

      expect(formatChatError({ code: 'PGRST202', message: 'Could not find the function' })).toContain(
        '20-chat-direct-messaging-and-privacy.sql'
      );
      expect(formatChatError({ code: '42501', message: 'permission denied' })).toContain(
        'permission denied'
      );
    });

    it('Scenario 3: Member A calls start_admin_conversation without needing admin UUID or directory', async () => {
      const rpc = vi.fn().mockResolvedValue({ data: 'conv-a-admin', error: null });
      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({ rpc } as any);

      const res = await ChatService.startAdminConversation();
      expect(res).toEqual({ conversationId: 'conv-a-admin', error: null });
      expect(rpc).toHaveBeenCalledWith('start_admin_conversation');
    });

    it('Scenario 5: Admin calls admin_create_direct_conversation with Member B ID', async () => {
      const rpc = vi.fn().mockResolvedValue({ data: 'conv-admin-b', error: null });
      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({ rpc } as any);

      const res = await ChatService.adminCreateDirectConversation(memberB.id);
      expect(res).toEqual({ conversationId: 'conv-admin-b', error: null });
      expect(rpc).toHaveBeenCalledWith('admin_create_direct_conversation', {
        p_target_user_id: memberB.id,
      });
    });

    it('fetches conversations filtered strictly by user_id and conversation_id without calling profile enumeration or auto-bootstrap', async () => {
      const tablesQueried: string[] = [];
      const mockRpc = vi.fn().mockResolvedValue({
        data: [
          {
            conversation_id: 'conv-a-admin',
            user_id: adminUser.id,
            name: adminUser.name,
            avatar_bg: adminUser.avatarBg,
            avatar_url: null,
            role: 'admin',
            status: 'active',
          },
        ],
        error: null,
      });

      const mockSupabase = {
        rpc: mockRpc,
        from: vi.fn((table: string) => {
          tablesQueried.push(table);
          if (table === 'conversation_participants') {
            return {
              select: vi.fn((cols: string) => {
                if (cols === 'conversation_id') {
                  return {
                    eq: vi.fn().mockResolvedValue({
                      data: [{ conversation_id: 'conv-a-admin' }],
                      error: null,
                    }),
                  };
                }
                return {
                  in: vi.fn().mockResolvedValue({
                    data: [
                      { conversation_id: 'conv-a-admin', user_id: memberA.id },
                      { conversation_id: 'conv-a-admin', user_id: adminUser.id },
                    ],
                    error: null,
                  }),
                };
              }),
            };
          }
          if (table === 'conversations') {
            return {
              select: vi.fn().mockReturnValue({
                in: vi.fn().mockReturnValue({
                  order: vi.fn().mockResolvedValue({
                    data: [
                      {
                        id: 'conv-a-admin',
                        type: 'direct',
                        name: 'Direct Chat',
                        created_by: memberA.id,
                        last_message: 'Hi Admin',
                        last_message_timestamp: '2027-01-01T10:00:00Z',
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table query: ${table}`);
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const res = await ChatService.fetchConversations(memberA.id);
      expect(res.error).toBeNull();
      expect(res.conversations).toHaveLength(1);
      expect(res.peers).toHaveLength(1);
      expect(res.peers[0].name).toBe('Circle Admin');
      expect(res.peers[0].email).toBe('');
      expect(tablesQueried).not.toContain('profiles');
      expect(tablesQueried).not.toContain('admin_directory');
      expect(mockRpc).toHaveBeenCalledWith('list_my_conversation_peers');
    });

    it('Scenarios 2, 4, 6 & 7: enforces empty/error responses for non-participants and prevents reading A-B or A-Admin messages', async () => {
      const mockSupabase = {
        from: vi.fn((table: string) => {
          if (table === 'messages') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  order: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            };
          }
          return {};
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const abForC = await ChatService.fetchMessages('conv-ab');
      const aAdminForC = await ChatService.fetchMessages('conv-a-admin');
      expect(abForC).toEqual({ messages: [], error: null });
      expect(aAdminForC).toEqual({ messages: [], error: null });
    });

    it('returns empty list without creating fake conversations when user participates in zero chats', async () => {
      const insertSpy = vi.fn();
      const mockSupabase = {
        rpc: vi.fn(),
        from: vi.fn(() => ({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
          insert: insertSpy,
        })),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const res = await ChatService.fetchConversations(memberC.id);
      expect(res).toEqual({ conversations: [], peers: [], error: null });
      expect(insertSpy).not.toHaveBeenCalled();
    });
  });

  describe('2. UI Flows (Sidebar, NewChatModal, ChatArea, AdminDashboard)', () => {
    it('Scenario 1 & 3: Member A sees Message Admin and New Chat with approved Member B (not unrelated Member C)', async () => {
      const startDirectConversation = vi.fn().mockResolvedValue({ conversationId: 'conv-ab', error: null });
      const startAdminConversation = vi.fn().mockResolvedValue({ conversationId: 'conv-a-admin', error: null });

      vi.mocked(useApp).mockReturnValue({
        currentUser: memberA,
        users: [memberA, memberB], // circle_directory excludes unrelated Member C
        adminUsers: [adminUser, memberA, memberB, memberC],
        conversationPeers: [],
        conversations: [],
        activeConversationId: null,
        currentView: 'chat',
        isMobileSidebarOpen: false,
        authMode: 'supabase',
        setActiveConversationId: vi.fn(),
        setCurrentView: vi.fn(),
        setIsMobileSidebarOpen: vi.fn(),
        startDirectConversation,
        startAdminConversation,
      } as any);

      render(<Sidebar />);

      const msgAdminBtn = screen.getByRole('button', { name: /Message Admin/i });
      fireEvent.click(msgAdminBtn);
      await waitFor(() => expect(startAdminConversation).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole('button', { name: /New Chat/i }));
      expect(screen.getByText('Member B')).toBeDefined();
      expect(screen.queryByText('Member C')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /Message Member B/i }));
      await waitFor(() => expect(startDirectConversation).toHaveBeenCalledWith(memberB.id));
    });

    it('Scenario 2 & 4: displays Admin peer name & badge in ChatArea via conversationPeers without exposing Admin email', () => {
      Element.prototype.scrollIntoView = vi.fn();
      const convAdmin: Conversation = {
        id: 'conv-a-admin',
        type: 'direct',
        name: 'Direct Chat',
        participantIds: [memberA.id, adminUser.id],
        lastMessage: 'Thanks for reaching out!',
      };
      const messages: Record<string, Message[]> = {
        'conv-a-admin': [
          { id: 'm1', conversationId: 'conv-a-admin', senderId: memberA.id, text: 'Hi Admin', timestamp: '10:00' },
          { id: 'm2', conversationId: 'conv-a-admin', senderId: adminUser.id, text: 'Thanks for reaching out!', timestamp: '10:01' },
        ],
      };

      vi.mocked(useApp).mockReturnValue({
        currentUser: memberA,
        users: [memberA, memberB], // Admin is NOT in Member A's circle_directory
        conversationPeers: [{ ...adminUser, email: '' }],
        conversations: [convAdmin],
        messages,
        activeConversationId: 'conv-a-admin',
        authMode: 'supabase',
        chatError: null,
        clearChatError: vi.fn(),
        setActiveConversationId: vi.fn(),
        sendMessage: vi.fn(),
        startCall: vi.fn(),
        setIsMobileSidebarOpen: vi.fn(),
        replyingToMessage: null,
        setReplyingToMessage: vi.fn(),
        toggleReaction: vi.fn(),
        editMessage: vi.fn(),
        deleteMessage: vi.fn(),
        translateMessage: vi.fn(),
      } as any);

      render(<ChatArea />);
      expect(screen.getByRole('heading', { name: 'Circle Admin' })).toBeDefined();
      expect(screen.getByText('Circle Administrator')).toBeDefined();
      expect(screen.queryByText(adminUser.email)).toBeNull();
      expect(screen.getByText('Thanks for reaching out!')).toBeDefined();
    });

    it('Scenario 5: AdminDashboard shows working Message action for active members and hides it for self', async () => {
      const adminStartConversation = vi.fn().mockResolvedValue({ conversationId: 'conv-admin-b', error: null });

      vi.mocked(useApp).mockReturnValue({
        currentUser: adminUser,
        users: [adminUser],
        adminUsers: [adminUser, { ...memberB, email: 'b@example.test' }],
        invitations: [],
        locationAuditLog: [],
        recordLocationAudit: vi.fn(),
        revokeInvitation: vi.fn(),
        createInvitationCode: vi.fn(),
        toggleSuspendMember: vi.fn(),
        removeMember: vi.fn(),
        adminStartConversation,
        authMode: 'supabase',
        refreshAdminData: vi.fn(),
      } as any);

      render(<AdminDashboard />);
      expect(screen.queryByRole('button', { name: /Message Circle Admin/i })).toBeNull();

      const msgBtn = screen.getByRole('button', { name: /Message Member B/i });
      fireEvent.click(msgBtn);
      await waitFor(() => expect(adminStartConversation).toHaveBeenCalledWith(memberB.id));
    });
  });

  describe('3. Proposed Migration 20 Security & Privacy Assertions (Static Check — NOT Applied Live)', () => {
    it('closes admin override, enforces active-user & block checks, deduplicates direct chats, and avoids couple-only restriction', () => {
      expect(sql20).toContain('ADD COLUMN IF NOT EXISTS is_circle boolean NOT NULL DEFAULT false');
      expect(sql20).toContain('ADD COLUMN IF NOT EXISTS direct_pair_key text');
      expect(sql20).toContain('CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_unique_direct_pair');
      expect(sql20).toContain('pg_advisory_xact_lock');
      // can_manage_conversation_participants must NOT allow is_admin() override
      const fnStart = sql20.indexOf('CREATE OR REPLACE FUNCTION public.can_manage_conversation_participants');
      const fnEnd = sql20.indexOf('REVOKE ALL ON FUNCTION public.can_manage_conversation_participants');
      const canManageBody = sql20.slice(fnStart, fnEnd);
      expect(canManageBody).not.toContain('is_admin()');
      expect(canManageBody).toContain("c.type = 'group'");
      expect(canManageBody).toContain('c.created_by = (SELECT auth.uid())');
      // Trusted contacts + couple partners both supported via is_connected_peer() inside start_direct_conversation
      const startDmStart = sql20.indexOf('CREATE OR REPLACE FUNCTION public.start_direct_conversation');
      const startDmEnd = sql20.indexOf('REVOKE ALL ON FUNCTION public.start_direct_conversation');
      const startDmBody = sql20.slice(startDmStart, startDmEnd);
      expect(startDmBody).toContain('public.is_connected_peer(p_target_user_id)');
      expect(startDmBody).not.toContain('public.is_couple_partner(');
      // All 4 RPCs present and revoked from PUBLIC, anon, service_role
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.start_direct_conversation(uuid) FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.start_admin_conversation() FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.admin_create_direct_conversation(uuid) FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.list_my_conversation_peers() FROM PUBLIC, anon, service_role;');
      // Internal helpers live in private schema and are NOT granted to anon, authenticated, or service_role
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.create_or_get_direct_conversation(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.guard_message_update() FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.sync_conversation_last_message(uuid) FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.trg_messages_sync_preview() FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.trg_attachments_sync_preview() FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.verify_attachment_object_ownership() FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION private.verify_memory_object_ownership() FROM PUBLIC, anon, authenticated, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.can_send_in_conversation(uuid) FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON TABLE public.trusted_contacts FROM PUBLIC, anon, authenticated;');
      expect(sql20).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_participants;');
      expect(sql20).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.attachments;');
      // shared_locations must NOT grant partner-only access to trusted_contacts
      const slStart = sql20.indexOf('CREATE OR REPLACE VIEW public.shared_locations');
      const slEnd = sql20.indexOf('REVOKE ALL ON TABLE public.shared_locations');
      expect(sql20.slice(slStart, slEnd)).not.toContain('trusted_contacts');
      // Explicit RLS enable + pre-flight duplicate guard + column-level message UPDATE
      expect(sql20).toContain('ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;');
      expect(sql20).toContain('ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;');
      expect(sql20).toContain('Cannot create idx_conversations_unique_direct_pair');
      expect(sql20).toContain('GRANT UPDATE (text, is_edited, updated_at) ON TABLE public.messages TO authenticated;');
      expect(sql20).toContain('AND m.sender_id = (SELECT auth.uid())');
      // All conflicting permissive policies explicitly dropped
      expect(sql20).toContain('DROP POLICY IF EXISTS "Users can create conversations" ON public.conversations;');
      expect(sql20).toContain('DROP POLICY IF EXISTS "Only conversation creators or admins can add participants" ON public.conversation_participants;');
      expect(sql20).toContain('DROP POLICY IF EXISTS "Senders can edit or delete own messages" ON public.messages;');
      expect(sql20).toContain('DROP POLICY IF EXISTS "Users can manage own reactions" ON public.message_reactions;');
      // message_reactions write policies check conversation membership
      expect(sql20).toContain('CREATE POLICY "Participants can add own reactions"');
      expect(sql20).toContain('CREATE POLICY "Participants can remove own reactions"');
      // Preview trigger uses private schema function
      expect(sql20).toContain('EXECUTE FUNCTION private.trg_messages_sync_preview();');
      expect(sql20).toContain('EXECUTE FUNCTION private.trg_attachments_sync_preview();');
      expect(sql20).toContain('EXECUTE FUNCTION private.guard_message_update();');
      expect(sql20).toContain('AFTER INSERT OR UPDATE OR DELETE ON public.messages');
      // Critical storage.objects attachments bucket policy hardened
      expect(sql20).toContain('DROP POLICY IF EXISTS "Authenticated users can view attachments" ON storage.objects;');
      expect(sql20).toContain('CREATE POLICY "Authorized users can view attachments"');
      expect(sql20).toContain('array_length(storage.foldername(name), 1) = 1');
      // Trusted-contact & block RPCs present and revoked from PUBLIC, anon, service_role
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.request_trusted_contact_by_email(text) FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.list_my_trusted_contacts() FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON FUNCTION public.list_my_blocked_users() FROM PUBLIC, anon, service_role;');
      expect(sql20).toContain('REVOKE ALL ON TABLE public.admin_directory FROM PUBLIC, anon;');
      expect(sql20).toContain('REVOKE ALL ON TABLE public.circle_directory FROM PUBLIC, anon;');
      expect(sql20).toContain('REVOKE ALL ON TABLE public.shared_locations FROM PUBLIC, anon;');
      // list_my_conversation_peers must not return email
      const peerStart = sql20.indexOf('CREATE OR REPLACE FUNCTION public.list_my_conversation_peers');
      const peerEnd = sql20.indexOf('REVOKE ALL ON FUNCTION public.list_my_conversation_peers');
      expect(sql20.slice(peerStart, peerEnd)).not.toContain('p.email');

      // public.memories RLS enabled, default visibility set to 'private', shared_conversation_id added, group visibility scoped strictly to group members
      expect(sql20).toContain('ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;');
      expect(sql20).toContain('ADD COLUMN IF NOT EXISTS shared_conversation_id uuid');
      expect(sql20).toContain("ALTER COLUMN visibility SET DEFAULT 'private';");
      expect(sql20).not.toContain("visibility IN ('circle', 'group')");
      expect(sql20).not.toContain("visibility IN ('circle','group')");
      const memPolicyStart = sql20.indexOf('CREATE POLICY "Active users can view authorized memories"');
      const memPolicyEnd = sql20.indexOf('-- 6) Fix CRITICAL storage.objects');
      const memPolicies = sql20.slice(memPolicyStart, memPolicyEnd);
      expect(memPolicies).toContain('AND shared_conversation_id IS NOT NULL');
      expect(memPolicies).toContain('public.is_conversation_participant(shared_conversation_id)');
      expect(memPolicies).toContain("AND c.type = 'group'");
      expect(memPolicies).toContain('AND NOT public.is_blocked_either_way((SELECT auth.uid()), uploaded_by)');
    });
  });

  describe('4. Trusted Contacts & Blocking Service + UI', () => {
    it('routes trusted-contact request, accept, reject, remove, block, and unblock through expected RPCs/tables', async () => {
      const rpc = vi.fn().mockResolvedValue({ data: 'Generic confirmation', error: null });
      const del = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
      const delBlock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) }),
      });
      const ins = vi.fn().mockResolvedValue({ error: null });
      const mockSupabase = {
        rpc,
        from: vi.fn((table: string) => {
          if (table === 'trusted_contacts') return { delete: del };
          if (table === 'user_blocks') return { insert: ins, delete: delBlock };
          return {};
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const reqRes = await ContactsService.sendRequestByEmail('friend@example.test');
      expect(reqRes.error).toBeNull();
      expect(rpc).toHaveBeenCalledWith('request_trusted_contact_by_email', {
        p_email: 'friend@example.test',
      });

      await ContactsService.acceptRequest('req-1');
      expect(rpc).toHaveBeenCalledWith('accept_trusted_contact_request', { p_request_id: 'req-1' });

      await ContactsService.rejectRequest('req-1');
      expect(rpc).toHaveBeenCalledWith('reject_trusted_contact_request', { p_request_id: 'req-1' });

      await ContactsService.removeContact('req-1');
      expect(del).toHaveBeenCalled();

      await ContactsService.blockUser(memberA.id, memberB.id);
      expect(ins).toHaveBeenCalledWith({ blocker_id: memberA.id, blocked_id: memberB.id });

      await ContactsService.unblockUser(memberA.id, memberB.id);
      expect(delBlock).toHaveBeenCalled();
    });

    it('renders TrustedContactsPanel incoming accept/reject, accepted message/block, and unblock flows', async () => {
      const acceptSpy = vi.spyOn(ContactsService, 'acceptRequest').mockResolvedValue({ success: true, error: null });
      const rejectSpy = vi.spyOn(ContactsService, 'rejectRequest').mockResolvedValue({ success: true, error: null });
      const unblockSpy = vi.spyOn(ContactsService, 'unblockUser').mockResolvedValue({ success: true, error: null });
      vi.spyOn(ContactsService, 'listTrustedContacts').mockResolvedValue({
        contacts: [
          {
            id: 'req-in',
            peerId: memberC.id,
            peerName: 'Member C',
            peerAvatarBg: '#f59e0b',
            status: 'pending',
            direction: 'incoming',
            createdAt: 'Now',
          },
          {
            id: 'tc-b',
            peerId: memberB.id,
            peerName: 'Member B',
            peerAvatarBg: '#0ea5e9',
            status: 'accepted',
            direction: 'outgoing',
            createdAt: 'Now',
          },
        ],
        error: null,
      });
      vi.spyOn(ContactsService, 'listBlockedUsers').mockResolvedValue({
        blocked: [
          {
            blockedId: 'blocked-1',
            name: 'Blocked User',
            avatarBg: '#64748b',
            createdAt: 'Now',
          },
        ],
        error: null,
      });

      const startDirectConversation = vi.fn().mockResolvedValue({ conversationId: 'conv-ab', error: null });
      const refreshCircleDirectory = vi.fn().mockResolvedValue(undefined);

      vi.mocked(useApp).mockReturnValue({
        currentUser: memberA,
        users: [memberA, memberB],
        authMode: 'supabase',
        refreshCircleDirectory,
        refreshConversations: vi.fn().mockResolvedValue(undefined),
        startDirectConversation,
      } as any);

      render(<TrustedContactsPanel />);

      await waitFor(() => expect(screen.getByText('Member C')).toBeDefined());
      // Outgoing pending identity privacy note is shown; no Sent Requests section leaks recipients
      expect(screen.getByText(/outgoing pending requests stay hidden/i)).toBeDefined();
      expect(screen.queryByText(/Sent Requests/i)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Accept request from Member C/i }));
      await waitFor(() => expect(acceptSpy).toHaveBeenCalledWith('req-in'));

      fireEvent.click(screen.getByRole('button', { name: /Reject request from Member C/i }));
      await waitFor(() => expect(rejectSpy).toHaveBeenCalledWith('req-in'));

      fireEvent.click(screen.getByRole('button', { name: /Message trusted contact Member B/i }));
      await waitFor(() => expect(startDirectConversation).toHaveBeenCalledWith(memberB.id));

      fireEvent.click(screen.getByRole('button', { name: /Unblock Blocked User/i }));
      await waitFor(() => expect(unblockSpy).toHaveBeenCalledWith(memberA.id, 'blocked-1'));
    });
  });

  describe('5. Final Privacy Regression Tests (Signed URLs, Realtime, Attachment Error Cleanup)', () => {
    it('uses 5-minute (300s) short-lived attachment signed URLs and clamps excessive TTL values', async () => {
      expect(ATTACHMENT_SIGNED_URL_TTL_SECONDS).toBe(300);
      expect(clampSignedUrlTtl(60 * 60 * 24 * 7)).toBe(900);
      expect(clampSignedUrlTtl(10)).toBe(60);

      const createSignedUrl = vi.fn().mockResolvedValue({
        data: { signedUrl: 'https://signed.example.test/short.jpg' },
        error: null,
      });
      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
        storage: { from: vi.fn().mockReturnValue({ createSignedUrl }) },
      } as any);

      const url = await MediaStorageService.getSignedUrl('member-a/photo.jpg');
      expect(url).toBe('https://signed.example.test/short.jpg');
      expect(createSignedUrl).toHaveBeenCalledWith('member-a/photo.jpg', 300);
    });

    it('renews expired attachment signed URL on image error and shows unavailable state when renewal is denied (e.g. blocked)', async () => {
      const signedSpy = vi
        .spyOn(MediaStorageService, 'getSignedUrl')
        .mockResolvedValueOnce('https://signed.example.test/renewed.jpg')
        .mockResolvedValueOnce(null);

      vi.mocked(useApp).mockReturnValue({
        currentUser: memberA,
        toggleReaction: vi.fn(),
        editMessage: vi.fn(),
        deleteMessage: vi.fn(),
        translateMessage: vi.fn(),
        setReplyingToMessage: vi.fn(),
        activeConversationId: 'conv-ab',
      } as any);

      const msg: Message = {
        id: 'm-img',
        conversationId: 'conv-ab',
        senderId: memberB.id,
        text: '',
        timestamp: '10:05',
        attachments: [
          {
            id: 'att-1',
            type: 'image',
            name: 'photo.jpg',
            url: 'https://signed.example.test/expired.jpg',
            filePath: 'member-b/photo.jpg',
            signedUrlExpiresAt: Date.now() + 300_000,
          },
        ],
      };

      const { rerender } = render(<MessageBubble message={msg} isMine={false} sender={memberB} />);
      const img = screen.getByAltText('photo.jpg') as HTMLImageElement;
      fireEvent.error(img);
      await waitFor(() => expect(signedSpy).toHaveBeenCalledWith('member-b/photo.jpg', 300));
      await waitFor(() => expect(img.getAttribute('src')).toBe('https://signed.example.test/renewed.jpg'));

      // Now simulate blocked renewal returning null
      rerender(
        <MessageBubble
          message={{
            ...msg,
            attachments: [{ ...msg.attachments![0], url: 'https://signed.example.test/expired-2.jpg' }],
          }}
          isMine={false}
          sender={memberB}
        />
      );
      fireEvent.error(screen.getByAltText('photo.jpg'));
      await waitFor(() => expect(screen.getByText(/Attachment unavailable or expired/i)).toBeDefined());
    });

    it('surfaces attachment DB insert failures accurately and cleans up orphaned blank messages', async () => {
      const deleteEqSender = vi.fn().mockResolvedValue({ error: null });
      const deleteEqId = vi.fn().mockReturnValue({ eq: deleteEqSender });
      const deleteFn = vi.fn().mockReturnValue({ eq: deleteEqId });

      const mockSupabase = {
        from: vi.fn((table: string) => {
          if (table === 'messages') {
            return {
              insert: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({
                    data: { id: 'msg-orphan', conversation_id: 'conv-ab', sender_id: memberA.id, text: '', created_at: '2027-01-01T10:00:00Z' },
                    error: null,
                  }),
                }),
              }),
              delete: deleteFn,
            };
          }
          if (table === 'attachments') {
            return {
              insert: vi.fn().mockReturnValue({
                select: vi.fn().mockResolvedValue({
                  data: null,
                  error: { code: '42501', message: 'Attachment must reference a storage file owned by the uploader' },
                }),
              }),
            };
          }
          return {};
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const res = await ChatService.sendRealMessage('conv-ab', memberA.id, '', [
        { id: 'att-bad', type: 'image', name: 'evil.jpg', url: 'https://x/evil.jpg', filePath: 'member-b/evil.jpg' },
      ]);

      expect(res.message).toBeNull();
      expect(res.error).toContain('Attachment must reference a storage file owned by the uploader');
      expect(deleteFn).toHaveBeenCalled();
    });

    it('subscribes to live conversation_participants/conversations updates and attachment inserts without refresh', async () => {
      const handlers: Record<string, (payload: any) => any> = {};
      const channelObj = {
        on: vi.fn((_event: string, filter: any, cb: any) => {
          handlers[`${filter.table}:${filter.event}`] = cb;
          return channelObj;
        }),
        subscribe: vi.fn(() => channelObj),
      };
      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
        channel: vi.fn(() => channelObj),
      } as any);
      vi.spyOn(MediaStorageService, 'getSignedUrl').mockResolvedValue('https://signed.example.test/live.jpg');

      const onConvChange = vi.fn();
      ChatService.subscribeToUserConversations(memberB.id, onConvChange);
      expect(handlers['conversation_participants:INSERT']).toBeDefined();
      expect(handlers['conversations:UPDATE']).toBeDefined();
      handlers['conversation_participants:INSERT']({});
      expect(onConvChange).toHaveBeenCalledTimes(1);

      const onAttachmentInsert = vi.fn();
      ChatService.subscribeToConversation('conv-ab', { onAttachmentInsert });
      expect(handlers['attachments:INSERT']).toBeDefined();
      await handlers['attachments:INSERT']({
        new: {
          id: 'att-live',
          message_id: 'msg-1',
          file_type: 'image',
          file_path: 'member-a/live.jpg',
          original_filename: 'live.jpg',
        },
      });
      expect(onAttachmentInsert).toHaveBeenCalledWith(
        'msg-1',
        expect.objectContaining({
          id: 'att-live',
          url: 'https://signed.example.test/live.jpg',
          filePath: 'member-a/live.jpg',
        })
      );
    });
  });
});
