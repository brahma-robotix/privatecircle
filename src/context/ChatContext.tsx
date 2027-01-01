import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { Conversation, Message, Attachment, User } from '../types';
import { INITIAL_CONVERSATIONS, INITIAL_MESSAGES } from '../data/mockData';
import { TranslationService } from '../services/translationService';
import { MediaStorageService } from '../services/mediaStorageService';
import { ChatService, DirectConversationResult } from '../services/chatService';
import { getSupabaseClient } from '../services/supabaseClient';
import { useAuth } from './AuthContext';
import { useCircleHub } from './CircleHubContext';
import { ProviderBootstrapProps, formatCurrentTime } from './contextConfig';

export interface ChatContextValue {
  conversations: Conversation[];
  conversationPeers: User[];
  messages: Record<string, Message[]>;
  activeConversationId: string | null;
  replyingToMessage: Message | null;
  chatError: string | null;
  clearChatError: () => void;
  setActiveConversationId: (id: string | null) => void;
  setReplyingToMessage: (msg: Message | null) => void;
  refreshConversations: () => Promise<void>;
  startDirectConversation: (targetUserId: string) => Promise<DirectConversationResult>;
  startAdminConversation: () => Promise<DirectConversationResult>;
  adminStartConversation: (targetUserId: string) => Promise<DirectConversationResult>;
  sendMessage: (
    conversationId: string,
    text: string,
    attachments?: Attachment[],
    replyTo?: Message['replyTo']
  ) => void;
  toggleReaction: (conversationId: string, messageId: string, emoji: string) => void;
  editMessage: (conversationId: string, messageId: string, newText: string) => void;
  deleteMessage: (conversationId: string, messageId: string) => void;
  translateMessage: (
    conversationId: string,
    messageId: string,
    targetLang?: 'en' | 'fr' | 'es'
  ) => Promise<void>;
  addMemberToGroup: (conversationId: string, userId: string) => void;
  uploadAttachment: (
    file: File | Blob,
    fileType: 'image' | 'video' | 'audio',
    options?: any
  ) => Promise<{ attachment: (Attachment & { filePath?: string }) | null; error: string | null }>;
  resetChatMockState: () => void;
}

const ChatContext = createContext<ChatContextValue | undefined>(undefined);

const computeConversationPreview = (
  convMessages: Message[]
): { lastMessage: string; lastMessageTimestamp?: string } => {
  if (!convMessages || convMessages.length === 0) {
    return { lastMessage: '', lastMessageTimestamp: undefined };
  }
  const latest = convMessages[convMessages.length - 1];
  const text = (latest.text || '').trim();
  const preview =
    text ||
    (latest.attachments && latest.attachments.length > 0
      ? `[Attached ${latest.attachments[0].type}]`
      : 'New message');
  return {
    lastMessage: preview.slice(0, 200),
    lastMessageTimestamp: latest.timestamp,
  };
};

export const ChatProvider: React.FC<ProviderBootstrapProps> = ({
  children,
  isTestEnv,
  useSupabaseState,
  saved,
}) => {
  const { currentUser, users, adminUsers, authMode } = useAuth();
  const { addMemory } = useCircleHub();

  const [conversations, setConversations] = useState<Conversation[]>(
    useSupabaseState ? [] : saved?.conversations || INITIAL_CONVERSATIONS
  );
  const [conversationPeers, setConversationPeers] = useState<User[]>([]);
  const [messages, setMessages] = useState<Record<string, Message[]>>(
    useSupabaseState ? {} : saved?.messages || INITIAL_MESSAGES
  );
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    useSupabaseState ? null : INITIAL_CONVERSATIONS[1]?.id || INITIAL_CONVERSATIONS[0].id
  );
  const [replyingToMessage, setReplyingToMessage] = useState<Message | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const inFlightDirectChatsRef = useRef<Map<string, Promise<DirectConversationResult>>>(new Map());

  const clearChatError = useCallback(() => setChatError(null), []);

  const refreshConversations = useCallback(async () => {
    if (authMode !== 'supabase' || !currentUser || isTestEnv) return;
    const { conversations: dbConvs, peers, error } = await ChatService.fetchConversations(currentUser.id);
    if (!error) {
      setConversations(dbConvs);
      setConversationPeers(peers || []);
      setActiveConversationId((prev) => {
        if (prev && dbConvs.some((c) => c.id === prev)) {
          return prev;
        }
        return dbConvs[0]?.id ?? null;
      });
    } else {
      setChatError(error);
    }
  }, [authMode, currentUser, isTestEnv]);

  // Sync or clear conversations when authenticated user changes
  useEffect(() => {
    if (isTestEnv) return;
    if (authMode !== 'supabase' || !currentUser) {
      if (useSupabaseState) {
        setConversations([]);
        setConversationPeers([]);
        setMessages({});
        setActiveConversationId(null);
        setReplyingToMessage(null);
        setChatError(null);
      }
      return;
    }

    let isMounted = true;
    setChatError(null);
    ChatService.fetchConversations(currentUser.id).then(
      ({ conversations: dbConvs, peers, error }) => {
        if (!isMounted) return;
        if (!error) {
          setConversations(dbConvs);
          setConversationPeers(peers || []);
          setActiveConversationId((prev) => {
            if (prev && dbConvs.some((c) => c.id === prev)) {
              return prev;
            }
            return dbConvs[0]?.id ?? null;
          });
        } else {
          setChatError(error);
        }
      }
    );

    const convChannel = ChatService.subscribeToUserConversations(currentUser.id, () => {
      if (isMounted) {
        void refreshConversations();
      }
    });

    return () => {
      isMounted = false;
      if (convChannel) {
        const client = getSupabaseClient();
        client?.removeChannel(convChannel);
      }
    };
  }, [authMode, currentUser?.id, isTestEnv, refreshConversations, useSupabaseState]);

  // Sync messages and subscribe to Realtime updates for active conversation
  useEffect(() => {
    if (authMode !== 'supabase' || !activeConversationId || !currentUser || isTestEnv) return;

    let isMounted = true;

    ChatService.fetchMessages(activeConversationId).then(({ messages: dbMsgs, error }) => {
      if (!error && dbMsgs && isMounted) {
        setMessages((prev) => ({
          ...prev,
          [activeConversationId]: dbMsgs,
        }));
      }
    });

    const channel = ChatService.subscribeToConversation(activeConversationId, {
      onMessageInsert: (incomingMsg) => {
        if (!isMounted) return;
        setMessages((prev) => {
          const currentList = prev[activeConversationId] || [];
          if (currentList.some((m) => m.id === incomingMsg.id)) {
            return prev;
          }
          return {
            ...prev,
            [activeConversationId]: [...currentList, incomingMsg],
          };
        });
        setConversations((prev) =>
          prev.map((c) =>
            c.id === activeConversationId
              ? {
                  ...c,
                  lastMessage:
                    incomingMsg.text ||
                    (incomingMsg.attachments?.[0]
                      ? `[Attached ${incomingMsg.attachments[0].type}]`
                      : 'New message'),
                  lastMessageTimestamp: incomingMsg.timestamp,
                }
              : c
          )
        );
      },
      onMessageUpdate: (updatedMsg) => {
        if (!isMounted) return;
        setMessages((prev) => {
          const currentList = prev[activeConversationId] || [];
          const nextList = currentList.map((m) =>
            m.id === updatedMsg.id ? { ...m, text: updatedMsg.text, isEdited: true } : m
          );
          const preview = computeConversationPreview(nextList);
          setConversations((cPrev) =>
            cPrev.map((c) =>
              c.id === activeConversationId
                ? {
                    ...c,
                    lastMessage: preview.lastMessage,
                    lastMessageTimestamp: preview.lastMessageTimestamp ?? c.lastMessageTimestamp,
                  }
                : c
            )
          );
          return {
            ...prev,
            [activeConversationId]: nextList,
          };
        });
      },
      onMessageDelete: (deletedId) => {
        if (!isMounted) return;
        setMessages((prev) => {
          const currentList = prev[activeConversationId] || [];
          const nextList = currentList.filter((m) => m.id !== deletedId);
          const preview = computeConversationPreview(nextList);
          setConversations((cPrev) =>
            cPrev.map((c) =>
              c.id === activeConversationId
                ? {
                    ...c,
                    lastMessage: preview.lastMessage,
                    lastMessageTimestamp: preview.lastMessageTimestamp,
                  }
                : c
            )
          );
          return {
            ...prev,
            [activeConversationId]: nextList,
          };
        });
      },
      onAttachmentInsert: (messageId, attachment) => {
        if (!isMounted) return;
        setMessages((prev) => {
          const currentList = prev[activeConversationId] || [];
          if (!currentList.some((m) => m.id === messageId)) {
            return prev;
          }
          const nextList = currentList.map((m) => {
            if (m.id !== messageId) return m;
            const existing = m.attachments || [];
            if (existing.some((a) => a.id === attachment.id)) return m;
            return { ...m, attachments: [...existing, attachment] };
          });
          const preview = computeConversationPreview(nextList);
          setConversations((cPrev) =>
            cPrev.map((c) =>
              c.id === activeConversationId
                ? {
                    ...c,
                    lastMessage: preview.lastMessage,
                    lastMessageTimestamp: preview.lastMessageTimestamp ?? c.lastMessageTimestamp,
                  }
                : c
            )
          );
          return {
            ...prev,
            [activeConversationId]: nextList,
          };
        });
      },
      onReactionChange: () => {
        if (!isMounted) return;
        ChatService.fetchMessages(activeConversationId).then(({ messages: refreshedMsgs }) => {
          if (refreshedMsgs && isMounted) {
            setMessages((prev) => ({
              ...prev,
              [activeConversationId]: refreshedMsgs,
            }));
          }
        });
      },
    });

    return () => {
      isMounted = false;
      if (channel) {
        const client = getSupabaseClient();
        client?.removeChannel(channel);
      }
    };
  }, [authMode, activeConversationId, currentUser?.id]);

  const findOrCreateMockDirectConversation = useCallback(
    (targetUser: User): DirectConversationResult => {
      if (!currentUser || currentUser.status !== 'active') {
        return { conversationId: null, error: 'Active account required to start a conversation.' };
      }
      if (targetUser.id === currentUser.id) {
        return { conversationId: null, error: 'Cannot start a direct conversation with yourself.' };
      }
      if (targetUser.status !== 'active') {
        return { conversationId: null, error: 'Recipient account is not active.' };
      }

      const existing = conversations.find(
        (c) =>
          c.type === 'direct' &&
          c.participantIds.length === 2 &&
          c.participantIds.includes(currentUser.id) &&
          c.participantIds.includes(targetUser.id)
      );
      if (existing) {
        setActiveConversationId(existing.id);
        setChatError(null);
        return { conversationId: existing.id, error: null };
      }

      const pair = [currentUser.id, targetUser.id].sort().join(':');
      const newId = `conv-dm-${pair}`;
      const newConv: Conversation = {
        id: newId,
        type: 'direct',
        name: targetUser.name,
        description: 'Private direct conversation',
        participantIds: [currentUser.id, targetUser.id],
        lastMessage: '',
        lastMessageTimestamp: formatCurrentTime(),
      };

      setConversations((prev) => {
        if (prev.some((c) => c.id === newId || (c.type === 'direct' && c.participantIds.length === 2 && c.participantIds.includes(currentUser.id) && c.participantIds.includes(targetUser.id)))) {
          return prev;
        }
        return [newConv, ...prev];
      });
      setActiveConversationId(newId);
      setChatError(null);
      return { conversationId: newId, error: null };
    },
    [conversations, currentUser]
  );

  const runDeduplicatedDirectChat = useCallback(
    (key: string, fn: () => Promise<DirectConversationResult>): Promise<DirectConversationResult> => {
      const existingPromise = inFlightDirectChatsRef.current.get(key);
      if (existingPromise) {
        return existingPromise;
      }
      const nextPromise = fn().finally(() => {
        inFlightDirectChatsRef.current.delete(key);
      });
      inFlightDirectChatsRef.current.set(key, nextPromise);
      return nextPromise;
    },
    []
  );

  const startDirectConversation = useCallback(
    (targetUserId: string): Promise<DirectConversationResult> => {
      if (!currentUser || currentUser.status !== 'active') {
        const error = 'Active account required to start a conversation.';
        setChatError(error);
        return Promise.resolve({ conversationId: null, error });
      }
      if (targetUserId === currentUser.id) {
        const error = 'Cannot start a direct conversation with yourself.';
        setChatError(error);
        return Promise.resolve({ conversationId: null, error });
      }

      return runDeduplicatedDirectChat(`direct:${currentUser.id}:${targetUserId}`, async () => {
        if (authMode === 'supabase') {
          const res = await ChatService.startDirectConversation(targetUserId);
          if (res.error || !res.conversationId) {
            setChatError(res.error || 'Could not start conversation.');
            return res;
          }
          setChatError(null);
          await refreshConversations();
          setActiveConversationId(res.conversationId);
          return res;
        }

        const candidatePool = [...users, ...(adminUsers || [])];
        const target = candidatePool.find((u) => u.id === targetUserId);
        if (!target) {
          const error = 'Approved contact not found.';
          setChatError(error);
          return { conversationId: null, error };
        }
        return findOrCreateMockDirectConversation(target);
      });
    },
    [adminUsers, authMode, currentUser, findOrCreateMockDirectConversation, refreshConversations, runDeduplicatedDirectChat, users]
  );

  const startAdminConversation = useCallback((): Promise<DirectConversationResult> => {
    if (!currentUser || currentUser.status !== 'active') {
      const error = 'Active account required to message the administrator.';
      setChatError(error);
      return Promise.resolve({ conversationId: null, error });
    }

    return runDeduplicatedDirectChat(`admin:${currentUser.id}`, async () => {
      if (authMode === 'supabase') {
        const res = await ChatService.startAdminConversation();
        if (res.error || !res.conversationId) {
          setChatError(res.error || 'Could not start conversation with administrator.');
          return res;
        }
        setChatError(null);
        await refreshConversations();
        setActiveConversationId(res.conversationId);
        return res;
      }

      const candidatePool = [...users, ...(adminUsers || [])];
      const adminUser = candidatePool.find(
        (u) => u.role === 'admin' && u.status === 'active' && u.id !== currentUser.id
      );
      if (!adminUser) {
        const error = 'No active administrator is currently available to message.';
        setChatError(error);
        return { conversationId: null, error };
      }
      return findOrCreateMockDirectConversation(adminUser);
    });
  }, [adminUsers, authMode, currentUser, findOrCreateMockDirectConversation, refreshConversations, runDeduplicatedDirectChat, users]);

  const adminStartConversation = useCallback(
    (targetUserId: string): Promise<DirectConversationResult> => {
      if (!currentUser || currentUser.role !== 'admin' || currentUser.status !== 'active') {
        const error = 'Only an active administrator can start member conversations.';
        setChatError(error);
        return Promise.resolve({ conversationId: null, error });
      }

      return runDeduplicatedDirectChat(`admin-dm:${currentUser.id}:${targetUserId}`, async () => {
        if (authMode === 'supabase') {
          const res = await ChatService.adminCreateDirectConversation(targetUserId);
          if (res.error || !res.conversationId) {
            setChatError(res.error || 'Could not start conversation with member.');
            return res;
          }
          setChatError(null);
          await refreshConversations();
          setActiveConversationId(res.conversationId);
          return res;
        }

        const candidatePool = [...(adminUsers || []), ...users];
        const target = candidatePool.find((u) => u.id === targetUserId);
        if (!target) {
          const error = 'Member not found.';
          setChatError(error);
          return { conversationId: null, error };
        }
        return findOrCreateMockDirectConversation(target);
      });
    },
    [adminUsers, authMode, currentUser, findOrCreateMockDirectConversation, refreshConversations, runDeduplicatedDirectChat, users]
  );

  const uploadAttachment = async (
    file: File | Blob,
    fileType: 'image' | 'video' | 'audio',
    options?: any
  ) => {
    return await MediaStorageService.uploadAttachment(file, fileType, options);
  };

  const sendMessage = (
    conversationId: string,
    text: string,
    attachments?: Attachment[],
    replyTo?: Message['replyTo']
  ) => {
    if ((!text.trim() && (!attachments || attachments.length === 0)) || !currentUser) return;
    if (currentUser.status === 'suspended') return;

    const timeStr = formatCurrentTime();
    const resolvedReply =
      replyTo ||
      (replyingToMessage
        ? {
            id: replyingToMessage.id,
            senderName: users.find((u) => u.id === replyingToMessage.senderId)?.name || 'User',
            textSnippet:
              replyingToMessage.text.substring(0, 45) +
              (replyingToMessage.text.length > 45 ? '...' : ''),
          }
        : undefined);

    const newMessage: Message = {
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      conversationId,
      senderId: currentUser.id,
      text: text.trim(),
      timestamp: timeStr,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      replyTo: resolvedReply,
    };

    const previousMessages = messages[conversationId] || [];
    const previousConv = conversations.find((c) => c.id === conversationId);

    setMessages((prev) => ({
      ...prev,
      [conversationId]: [...(prev[conversationId] || []), newMessage],
    }));

    const archiveAttachmentsToMemories = (savedAtts?: Attachment[]) => {
      const source = savedAtts || attachments;
      if (!source || source.length === 0) return;
      const targetConv = conversations.find((c) => c.id === conversationId);
      const isPartnerConv =
        conversationId === 'conv-alex-maya' || targetConv?.type === 'direct';
      source.forEach((att) => {
        if (att.type === 'image' || att.type === 'video') {
          addMemory({
            type: att.type,
            url: att.url,
            caption: text.trim() || att.name,
            uploadedBy: currentUser.id,
            uploaderName: currentUser.name,
            album: isPartnerConv ? 'Paris Moments' : 'All',
            visibility: isPartnerConv ? 'partner' : 'circle',
            durationSeconds: att.durationSeconds,
            filePath: (att as Attachment & { filePath?: string }).filePath,
          });
        }
      });
    };

    // Only archive immediately in mock mode; in Supabase mode wait until DB insert succeeds!
    if (authMode !== 'supabase') {
      archiveAttachmentsToMemories();
    }

    setReplyingToMessage(null);

    const previewText =
      text.trim() ||
      (attachments && attachments.length > 0 ? `[Attached ${attachments[0].type}]` : 'New message');

    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              lastMessage: previewText,
              lastMessageTimestamp: timeStr,
            }
          : c
      )
    );

    if (authMode === 'supabase') {
      ChatService.sendRealMessage(
        conversationId,
        currentUser.id,
        text,
        attachments as (Attachment & { filePath?: string })[],
        resolvedReply
      ).then(({ message, error }) => {
        if (error) {
          setMessages((prev) => ({
            ...prev,
            [conversationId]: previousMessages,
          }));
          if (previousConv) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === conversationId
                  ? {
                      ...c,
                      lastMessage: previousConv.lastMessage,
                      lastMessageTimestamp: previousConv.lastMessageTimestamp,
                    }
                  : c
              )
            );
          }
          setChatError(`Message could not be sent: ${error}`);
          console.warn('[ChatContext] Supabase message sync warning:', error);
        } else if (message) {
          setChatError(null);
          setMessages((prev) => {
            const currentList = prev[conversationId] || [];
            return {
              ...prev,
              [conversationId]: currentList.map((m) => (m.id === newMessage.id ? message : m)),
            };
          });
          archiveAttachmentsToMemories(message.attachments);
        }
      });
    }
  };

  const toggleReaction = (conversationId: string, messageId: string, emoji: string) => {
    if (!currentUser) return;

    setMessages((prev) => {
      const convList = prev[conversationId] || [];
      const updated = convList.map((msg) => {
        if (msg.id !== messageId) return msg;
        const currentReactions = { ...(msg.reactions || {}) };
        const usersForEmoji = currentReactions[emoji] || [];

        if (usersForEmoji.includes(currentUser.id)) {
          const filtered = usersForEmoji.filter((id) => id !== currentUser.id);
          if (filtered.length === 0) {
            delete currentReactions[emoji];
          } else {
            currentReactions[emoji] = filtered;
          }
        } else {
          currentReactions[emoji] = [...usersForEmoji, currentUser.id];
        }

        return { ...msg, reactions: currentReactions };
      });

      return { ...prev, [conversationId]: updated };
    });

    if (authMode === 'supabase') {
      ChatService.toggleReaction(messageId, currentUser.id, emoji).catch(console.warn);
    }
  };

  const editMessage = (conversationId: string, messageId: string, newText: string) => {
    if (!newText.trim() || !currentUser) return;

    const currentList = messages[conversationId] || [];
    const nextList = currentList.map((msg) =>
      msg.id === messageId && msg.senderId === currentUser.id
        ? { ...msg, text: newText.trim(), isEdited: true }
        : msg
    );
    const preview = computeConversationPreview(nextList);

    setMessages((prev) => ({
      ...prev,
      [conversationId]: nextList,
    }));
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              lastMessage: preview.lastMessage,
              lastMessageTimestamp: preview.lastMessageTimestamp ?? c.lastMessageTimestamp,
            }
          : c
      )
    );

    if (authMode === 'supabase') {
      ChatService.editMessage(messageId, currentUser.id, newText).then(({ success, error }) => {
        if (!success && error) {
          setMessages((prev) => ({ ...prev, [conversationId]: currentList }));
          const revertedPreview = computeConversationPreview(currentList);
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId
                ? {
                    ...c,
                    lastMessage: revertedPreview.lastMessage,
                    lastMessageTimestamp: revertedPreview.lastMessageTimestamp,
                  }
                : c
            )
          );
          setChatError(`Message could not be edited: ${error}`);
        }
      });
    }
  };

  const deleteMessage = (conversationId: string, messageId: string) => {
    if (!currentUser) return;

    const currentList = messages[conversationId] || [];
    const nextList = currentList.filter((msg) => msg.id !== messageId);
    const preview = computeConversationPreview(nextList);

    setMessages((prev) => ({
      ...prev,
      [conversationId]: nextList,
    }));
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              lastMessage: preview.lastMessage,
              lastMessageTimestamp: preview.lastMessageTimestamp,
            }
          : c
      )
    );

    if (authMode === 'supabase') {
      ChatService.deleteMessage(messageId, currentUser.id).then(({ success, error }) => {
        if (!success && error) {
          setMessages((prev) => ({ ...prev, [conversationId]: currentList }));
          const revertedPreview = computeConversationPreview(currentList);
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId
                ? {
                    ...c,
                    lastMessage: revertedPreview.lastMessage,
                    lastMessageTimestamp: revertedPreview.lastMessageTimestamp,
                  }
                : c
            )
          );
          setChatError(`Message could not be deleted: ${error}`);
        }
      });
    }
  };

  const translateMessage = async (
    conversationId: string,
    messageId: string,
    targetLang: 'en' | 'fr' | 'es' = 'en'
  ) => {
    const currentList = messages[conversationId] || [];
    const targetMsg = currentList.find((m) => m.id === messageId);
    if (!targetMsg) return;

    if (targetMsg.translatedText) {
      setMessages((prev) => ({
        ...prev,
        [conversationId]: (prev[conversationId] || []).map((m) =>
          m.id === messageId ? { ...m, translatedText: undefined } : m
        ),
      }));
      return;
    }

    const { translatedText } = await TranslationService.translate(targetMsg.text, targetLang);
    setMessages((prev) => ({
      ...prev,
      [conversationId]: (prev[conversationId] || []).map((m) =>
        m.id === messageId ? { ...m, originalText: m.text, translatedText } : m
      ),
    }));
  };

  const addMemberToGroup = (conversationId: string, userId: string) => {
    const userToAdd = users.find((u) => u.id === userId);
    if (!userToAdd || !currentUser) return;

    const timeStr = formatCurrentTime();
    const sysMsg: Message = {
      id: `msg-add-${Date.now()}`,
      conversationId,
      senderId: currentUser.id,
      text: `👋 ${currentUser.name} added ${userToAdd.name} to this private circle.`,
      timestamp: timeStr,
    };

    const applyLocalGroupUpdate = () => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId && !c.participantIds.includes(userId)
            ? {
                ...c,
                participantIds: [...c.participantIds, userId],
                lastMessage: `${currentUser.name} added ${userToAdd.name} to the circle`,
                lastMessageTimestamp: timeStr,
              }
            : c
        )
      );
      setMessages((prev) => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), sysMsg],
      }));
    };

    if (authMode === 'supabase') {
      ChatService.addParticipantToConversation(conversationId, userId).then(({ success, error }) => {
        if (!success) {
          setChatError(error || 'You do not have permission to add this member to the group.');
          return;
        }
        setChatError(null);
        applyLocalGroupUpdate();
        ChatService.sendRealMessage(conversationId, currentUser.id, sysMsg.text).catch(console.warn);
      });
      return;
    }

    applyLocalGroupUpdate();
  };

  const resetChatMockState = () => {
    setConversations(INITIAL_CONVERSATIONS);
    setConversationPeers([]);
    setMessages(INITIAL_MESSAGES);
    setActiveConversationId(INITIAL_CONVERSATIONS[1]?.id || INITIAL_CONVERSATIONS[0].id);
    setReplyingToMessage(null);
    setChatError(null);
  };

  return (
    <ChatContext.Provider
      value={{
        conversations,
        conversationPeers,
        messages,
        activeConversationId,
        replyingToMessage,
        chatError,
        clearChatError,
        setActiveConversationId,
        setReplyingToMessage,
        refreshConversations,
        startDirectConversation,
        startAdminConversation,
        adminStartConversation,
        sendMessage,
        toggleReaction,
        editMessage,
        deleteMessage,
        translateMessage,
        addMemberToGroup,
        uploadAttachment,
        resetChatMockState,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
};

export const useChat = (): ChatContextValue => {
  const ctx = useContext(ChatContext);
  if (!ctx) {
    throw new Error('useChat must be used within a ChatProvider');
  }
  return ctx;
};
