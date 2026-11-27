import React, { createContext, useContext, useState, useEffect } from 'react';
import { Conversation, Message, Attachment } from '../types';
import { INITIAL_CONVERSATIONS, INITIAL_MESSAGES } from '../data/mockData';
import { TranslationService } from '../services/translationService';
import { MediaStorageService } from '../services/mediaStorageService';
import { ChatService } from '../services/chatService';
import { getSupabaseClient } from '../services/supabaseClient';
import { useAuth } from './AuthContext';
import { useCircleHub } from './CircleHubContext';
import { ProviderBootstrapProps, formatCurrentTime } from './contextConfig';

export interface ChatContextValue {
  conversations: Conversation[];
  messages: Record<string, Message[]>;
  activeConversationId: string | null;
  replyingToMessage: Message | null;
  setActiveConversationId: (id: string | null) => void;
  setReplyingToMessage: (msg: Message | null) => void;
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

export const ChatProvider: React.FC<ProviderBootstrapProps> = ({
  children,
  isTestEnv,
  useSupabaseState,
  saved,
}) => {
  const { currentUser, users, authMode } = useAuth();
  const { addMemory } = useCircleHub();

  const [conversations, setConversations] = useState<Conversation[]>(
    useSupabaseState ? [] : saved?.conversations || INITIAL_CONVERSATIONS
  );
  const [messages, setMessages] = useState<Record<string, Message[]>>(
    useSupabaseState ? {} : saved?.messages || INITIAL_MESSAGES
  );
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    useSupabaseState ? null : INITIAL_CONVERSATIONS[1]?.id || INITIAL_CONVERSATIONS[0].id
  );
  const [replyingToMessage, setReplyingToMessage] = useState<Message | null>(null);

  // Sync or clear conversations when authenticated user changes
  useEffect(() => {
    if (isTestEnv) return;
    if (authMode !== 'supabase' || !currentUser) {
      if (useSupabaseState) {
        setConversations([]);
        setMessages({});
        setActiveConversationId(null);
        setReplyingToMessage(null);
      }
      return;
    }

    let isMounted = true;
    ChatService.fetchConversations(currentUser.id).then(({ conversations: dbConvs, error }) => {
      if (!error && dbConvs.length > 0 && isMounted) {
        setConversations(dbConvs);
        setActiveConversationId((prev) => {
          if (!prev || !dbConvs.some((c) => c.id === prev)) {
            return dbConvs[0].id;
          }
          return prev;
        });
      }
    });

    return () => {
      isMounted = false;
    };
  }, [authMode, currentUser?.id]);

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
          return {
            ...prev,
            [activeConversationId]: currentList.map((m) =>
              m.id === updatedMsg.id ? { ...m, text: updatedMsg.text, isEdited: true } : m
            ),
          };
        });
      },
      onMessageDelete: (deletedId) => {
        if (!isMounted) return;
        setMessages((prev) => {
          const currentList = prev[activeConversationId] || [];
          return {
            ...prev,
            [activeConversationId]: currentList.filter((m) => m.id !== deletedId),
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

    setMessages((prev) => ({
      ...prev,
      [conversationId]: [...(prev[conversationId] || []), newMessage],
    }));

    // Auto-archive photo/video chat attachments into the Memories Vault
    if (attachments && attachments.length > 0) {
      const targetConv = conversations.find((c) => c.id === conversationId);
      const isPartnerConv =
        conversationId === 'conv-alex-maya' || targetConv?.type === 'direct';
      attachments.forEach((att) => {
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
          console.warn('[ChatContext] Supabase message sync warning:', error);
        } else if (message) {
          setMessages((prev) => {
            const currentList = prev[conversationId] || [];
            return {
              ...prev,
              [conversationId]: currentList.map((m) => (m.id === newMessage.id ? message : m)),
            };
          });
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

    setMessages((prev) => {
      const convList = prev[conversationId] || [];
      return {
        ...prev,
        [conversationId]: convList.map((msg) =>
          msg.id === messageId && msg.senderId === currentUser.id
            ? { ...msg, text: newText.trim(), isEdited: true }
            : msg
        ),
      };
    });

    if (authMode === 'supabase') {
      ChatService.editMessage(messageId, currentUser.id, newText).catch(console.warn);
    }
  };

  const deleteMessage = (conversationId: string, messageId: string) => {
    if (!currentUser) return;

    setMessages((prev) => {
      const convList = prev[conversationId] || [];
      return {
        ...prev,
        [conversationId]: convList.filter((msg) => msg.id !== messageId),
      };
    });

    if (authMode === 'supabase') {
      ChatService.deleteMessage(messageId, currentUser.id).catch(console.warn);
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

    const sysMsg: Message = {
      id: `msg-add-${Date.now()}`,
      conversationId,
      senderId: currentUser.id,
      text: `👋 ${currentUser.name} added ${userToAdd.name} to this private circle.`,
      timestamp: timeStr,
    };

    setMessages((prev) => ({
      ...prev,
      [conversationId]: [...(prev[conversationId] || []), sysMsg],
    }));

    if (authMode === 'supabase') {
      ChatService.addParticipantToConversation(conversationId, userId).then(({ success, error }) => {
        if (!success && error) {
          console.warn('[ChatContext] Failed to persist group participant:', error);
        }
      });
      ChatService.sendRealMessage(conversationId, currentUser.id, sysMsg.text).catch(console.warn);
    }
  };

  const resetChatMockState = () => {
    setConversations(INITIAL_CONVERSATIONS);
    setMessages(INITIAL_MESSAGES);
    setActiveConversationId(INITIAL_CONVERSATIONS[1]?.id || INITIAL_CONVERSATIONS[0].id);
    setReplyingToMessage(null);
  };

  return (
    <ChatContext.Provider
      value={{
        conversations,
        messages,
        activeConversationId,
        replyingToMessage,
        setActiveConversationId,
        setReplyingToMessage,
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
