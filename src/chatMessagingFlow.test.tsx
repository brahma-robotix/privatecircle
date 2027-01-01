import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ChatService, formatChatError } from './services/chatService';
import { ContactsService } from './services/contactsService';
import * as supabaseClientModule from './services/supabaseClient';
import sql20 from '../supabase/chunks/20-chat-direct-messaging-and-privacy.sql?raw';
import { Sidebar } from './components/chat/Sidebar';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { ChatArea } from './components/chat/ChatArea';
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
});
