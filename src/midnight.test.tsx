import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { HomeView } from './components/views/HomeView';
import { headlines, NewsStrip } from './components/views/NewsStrip';
import { useApp } from './context/AppContext';
import { INITIAL_USERS, INITIAL_CONVERSATIONS } from './data/mockData';
import { resolvePartnerContext } from './services/distanceService';
import { ACKNOWLEDGEMENT, LOVE_TOUCH, markConnectedPair, partnerForChat, touchStatus } from './services/loveTouch';
import type { Message } from './types';

vi.mock('./context/AppContext', () => ({ useApp: vi.fn() }));
const [alex, maya, sam] = INITIAL_USERS;
const dm = INITIAL_CONVERSATIONS.find(c => c.id === 'conv-alex-maya')!;
const group = INITIAL_CONVERSATIONS.find(c => c.type === 'group')!;

describe('Midnight Home and private chat', () => {
  it('limits recents to participating chats, and lets an unpaired member message admin', () => {
    const startAdminConversation = vi.fn().mockResolvedValue({ conversationId: 'admin-dm', error: null });
    const setCurrentView = vi.fn();
    const setActiveConversationId = vi.fn();
    vi.mocked(useApp).mockReturnValue({
      currentUser: sam, users: INITIAL_USERS, conversations: [group, { ...dm, lastMessage: 'Outside conversation' }],
      memories: [], loveNotes: [], milestones: [], authMode: 'mock', setIsMobileSidebarOpen: vi.fn(),
      startAdminConversation, setCurrentView, setActiveConversationId,
    } as unknown as ReturnType<typeof useApp>);
    render(<HomeView />);
    expect(screen.queryByText('Outside conversation')).toBeNull();
    expect(screen.queryByText(/Connected with/i)).toBeNull();
    fireEvent.click(screen.getByText(group.name));
    expect(setActiveConversationId).toHaveBeenCalledWith(group.id);
    expect(setCurrentView).toHaveBeenCalledWith('chat');
    fireEvent.click(screen.getByRole('button', { name: 'Message admin' }));
    expect(startAdminConversation).toHaveBeenCalledOnce();
  });

  it('uses only the linked partner and the matching 1:1 chat', () => {
    expect(resolvePartnerContext(sam, INITIAL_USERS, INITIAL_CONVERSATIONS).partner).toBeNull();
    expect(resolvePartnerContext(alex, INITIAL_USERS, [group]).directConversationId).toBeNull();
    expect(partnerForChat(dm, alex, maya)).toBe(maya.id);
    expect(partnerForChat(dm, alex, { ...maya, partnerId: undefined })).toBeUndefined();
    expect(partnerForChat(dm, alex, { ...maya, status: 'suspended' })).toBeUndefined();
    expect(partnerForChat(group, alex, maya)).toBeUndefined();
  });

  it('never infers a partner from stale, unrelated or ambiguous connection records', () => {
    const pair = { user1_id: maya.id, user2_id: alex.id };
    const other = { user1_id: alex.id, user2_id: sam.id };
    const visible = markConnectedPair(INITIAL_USERS, alex.id, [pair]);
    expect(visible[0].partnerId).toBe(maya.id);
    expect(visible[1].partnerId).toBe(alex.id);
    expect(markConnectedPair(INITIAL_USERS, alex.id, [pair, other])[0].partnerId).toBeUndefined();
    expect(markConnectedPair([alex, sam], alex.id, [pair])[0].partnerId).toBeUndefined();
    expect(markConnectedPair(INITIAL_USERS, sam.id, [pair])[2].partnerId).toBeUndefined();
  });

  it('requires a heart from the other participant on this message', () => {
    const touch: Message = { id: 't1', text: LOVE_TOUCH, conversationId: dm.id, senderId: alex.id, timestamp: '12:00' };
    expect(touchStatus(touch, alex.id, maya.id)).toBe('waiting');
    expect(touchStatus(touch, maya.id, alex.id)).toBe('received');
    expect(touchStatus(touch, alex.id, undefined)).toBeNull();
    const wrong = { ...touch, reactions: { [ACKNOWLEDGEMENT]: [alex.id, sam.id] } };
    expect(touchStatus(wrong, alex.id, maya.id)).toBe('waiting');
    const confirmed = { ...touch, reactions: { [ACKNOWLEDGEMENT]: [maya.id] } };
    expect(touchStatus(confirmed, alex.id, maya.id)).toBe('acknowledged');
    expect(touchStatus({ ...confirmed, isEdited: true }, alex.id, maya.id)).toBeNull();
  });

  it('filters news by topic, keeps preferences local and rejects unsafe URLs', () => {
    const item = { title: 'Example story', topic: 'Science', language: 'en', source: 'Example', url: 'https://example.org/story' };
    expect(headlines([item, null, { ...item, url: 'javascript:void(0)' }])).toEqual([
      expect.objectContaining(item),
    ]);
    const id = 'midnight-test';
    localStorage.removeItem('pc.topics.' + id);
    render(<NewsStrip userId={id} demo />);
    fireEvent.click(screen.getByText('Interests'));
    fireEvent.click(screen.getByRole('button', { name: 'Gaming' }));
    expect(localStorage.getItem('pc.topics.' + id)).toContain('Gaming');
    expect(screen.queryByText(/Open Google News/i)).toBeNull();
    localStorage.removeItem('pc.topics.' + id);
  });
});
