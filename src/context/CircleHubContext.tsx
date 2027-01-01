import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  ViewType,
  RelationshipMilestone,
  LoveNote,
  MemoryItem,
  CalendarEvent,
  AppNotification,
} from '../types';
import {
  INITIAL_MILESTONES,
  INITIAL_LOVE_NOTES,
  INITIAL_MEMORIES,
  INITIAL_CALENDAR_EVENTS,
  INITIAL_NOTIFICATIONS,
} from '../data/mockData';
import { CircleDataService } from '../services/circleDataService';
import { useAuth } from './AuthContext';
import { ProviderBootstrapProps } from './contextConfig';

export interface AddMemoryResult {
  memory: MemoryItem | null;
  error: string | null;
}

export interface CircleHubContextValue {
  currentView: ViewType;
  isMobileSidebarOpen: boolean;
  isLocationModalOpen: boolean;
  isNotificationsModalOpen: boolean;
  milestones: RelationshipMilestone[];
  loveNotes: LoveNote[];
  memories: MemoryItem[];
  calendarEvents: CalendarEvent[];
  notifications: AppNotification[];
  unreadNotificationsCount: number;
  setCurrentView: (view: ViewType) => void;
  setIsMobileSidebarOpen: (open: boolean) => void;
  setIsLocationModalOpen: (open: boolean) => void;
  setIsNotificationsModalOpen: (open: boolean) => void;
  addLoveNote: (content: string) => void;
  toggleFavoriteNote: (noteId: string) => void;
  addMilestone: (
    title: string,
    date: string,
    category: RelationshipMilestone['category'],
    description: string,
    icon?: string
  ) => void;
  addMemory: (item: Omit<MemoryItem, 'id' | 'date'> & { filePath?: string }) => Promise<AddMemoryResult>;
  toggleMemoryReaction: (memoryId: string, emoji: string) => void;
  addMemoryComment: (memoryId: string, text: string) => void;
  deleteMemory: (memoryId: string) => void;
  addCalendarEvent: (event: Omit<CalendarEvent, 'id' | 'ownerId' | 'ownerName'>) => void;
  updateCalendarEvent: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteCalendarEvent: (id: string) => void;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  resetHubMockState: () => void;
}

const CircleHubContext = createContext<CircleHubContextValue | undefined>(undefined);

export const CircleHubProvider: React.FC<ProviderBootstrapProps> = ({
  children,
  isTestEnv,
  useSupabaseState,
  saved,
}) => {
  const { currentUser, users, authMode } = useAuth();

  const [currentView, setCurrentView] = useState<ViewType>(() => {
    if (typeof window !== 'undefined' && window.location.search) {
      const p = new URLSearchParams(window.location.search);
      const v = p.get('view') || p.get('tab');
      if (v === 'admin' || v === 'dashboard' || p.has('dashboard')) {
        return 'admin';
      }
    }
    return saved?.currentView || (useSupabaseState ? 'home' : 'chat');
  });
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState<boolean>(false);
  const [isLocationModalOpen, setIsLocationModalOpen] = useState<boolean>(false);
  const [isNotificationsModalOpen, setIsNotificationsModalOpen] = useState<boolean>(false);

  const [milestones, setMilestones] = useState<RelationshipMilestone[]>(
    useSupabaseState ? [] : saved?.milestones || INITIAL_MILESTONES
  );
  const [loveNotes, setLoveNotes] = useState<LoveNote[]>(
    useSupabaseState ? [] : saved?.loveNotes || INITIAL_LOVE_NOTES
  );
  const [memories, setMemories] = useState<MemoryItem[]>(
    useSupabaseState ? [] : saved?.memories || INITIAL_MEMORIES
  );
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>(
    useSupabaseState ? [] : saved?.calendarEvents || INITIAL_CALENDAR_EVENTS
  );
  const [notifications, setNotifications] = useState<AppNotification[]>(
    useSupabaseState ? [] : saved?.notifications || INITIAL_NOTIFICATIONS
  );

  const unreadNotificationsCount = notifications.filter((n) => !n.isRead).length;

  // Clear or hydrate hub data when Supabase user changes
  useEffect(() => {
    if (isTestEnv) return;
    if (authMode !== 'supabase' || !currentUser) {
      if (useSupabaseState) {
        setMilestones([]);
        setLoveNotes([]);
        setMemories([]);
        setCalendarEvents([]);
        setNotifications([]);
      }
      return;
    }

    let isMounted = true;
    const userDirectory = users.length > 0 ? users : [currentUser];

    Promise.all([
      CircleDataService.fetchLoveNotes(userDirectory),
      CircleDataService.fetchMilestones(),
      CircleDataService.fetchMemories(userDirectory),
      CircleDataService.fetchCalendarEvents(userDirectory),
    ]).then(([notesRes, milesRes, memRes, calRes]) => {
      if (!isMounted) return;
      setLoveNotes(notesRes.data);
      setMilestones(milesRes.data);
      setMemories(memRes.data);
      setCalendarEvents(calRes.data);
    });

    return () => {
      isMounted = false;
    };
  }, [authMode, currentUser?.id, users.length]);

  const addLoveNote = (content: string) => {
    if (!content.trim() || !currentUser) return;
    const tempId = `note-${Date.now()}`;
    const newNote: LoveNote = {
      id: tempId,
      authorId: currentUser.id,
      authorName: currentUser.name,
      content: content.trim(),
      createdAt: 'Just now',
      isFavorite: false,
    };
    setLoveNotes((prev) => [newNote, ...prev]);

    if (authMode === 'supabase') {
      CircleDataService.createLoveNote(
        currentUser.id,
        currentUser.name,
        currentUser.partnerId,
        content
      ).then(({ note }) => {
        if (note) {
          setLoveNotes((prev) => prev.map((n) => (n.id === tempId ? note : n)));
        }
      });
    }
  };

  const toggleFavoriteNote = (noteId: string) => {
    const targetNote = loveNotes.find((n) => n.id === noteId);
    const nextFavorite = !targetNote?.isFavorite;
    setLoveNotes((prev) =>
      prev.map((n) => (n.id === noteId ? { ...n, isFavorite: !n.isFavorite } : n))
    );

    if (authMode === 'supabase' && targetNote) {
      CircleDataService.toggleFavoriteLoveNote(noteId, nextFavorite).catch(console.warn);
    }
  };

  const addMilestone = (
    title: string,
    date: string,
    category: RelationshipMilestone['category'],
    description: string,
    icon = '✨'
  ) => {
    if (!title.trim()) return;
    const tempId = `mile-${Date.now()}`;
    const newMile: RelationshipMilestone = {
      id: tempId,
      title: title.trim(),
      date: date.trim() || 'Today',
      category,
      description: description.trim(),
      icon,
    };
    setMilestones((prev) => [newMile, ...prev]);

    if (authMode === 'supabase' && currentUser) {
      CircleDataService.createMilestone(currentUser.id, currentUser.partnerId, {
        title: newMile.title,
        date: newMile.date,
        category,
        description: newMile.description,
        icon,
      }).then(({ milestone }) => {
        if (milestone) {
          setMilestones((prev) => prev.map((m) => (m.id === tempId ? milestone : m)));
        }
      });
    }
  };

  const addMemory = async (
    item: Omit<MemoryItem, 'id' | 'date'> & { filePath?: string }
  ): Promise<AddMemoryResult> => {
    if (!currentUser) {
      return { memory: null, error: 'You must be signed in to save a memory.' };
    }
    if (currentUser.status === 'suspended') {
      return { memory: null, error: 'Your account is suspended and cannot save memories.' };
    }

    const safeItem: Omit<MemoryItem, 'id' | 'date'> & { filePath?: string } = {
      ...item,
      visibility: item.visibility || 'private',
      album: item.album || 'All',
      sharedConversationId: item.visibility === 'group' ? item.sharedConversationId : undefined,
    };

    if (authMode === 'supabase') {
      // Wait for database confirmation before updating UI state or reporting success.
      const { memory, error } = await CircleDataService.createMemory(
        currentUser.id,
        currentUser.name,
        safeItem
      );
      if (error || !memory) {
        const message = error || 'Failed to save memory to the database. Please try again.';
        console.warn('[CircleHubContext] Failed to save memory:', message);
        return { memory: null, error: message };
      }
      setMemories((prev) => [memory, ...prev]);
      return { memory, error: null };
    }

    const newMem: MemoryItem = {
      ...safeItem,
      id: `mem-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
      date: 'Just now',
    };
    setMemories((prev) => [newMem, ...prev]);
    return { memory: newMem, error: null };
  };

  const toggleMemoryReaction = (memoryId: string, emoji: string) => {
    if (!currentUser) return;
    setMemories((prev) =>
      prev.map((mem) => {
        if (mem.id !== memoryId) return mem;
        const currentReactions = { ...(mem.reactions || {}) };
        const usersForEmoji = currentReactions[emoji] || [];
        const hasReacted = usersForEmoji.includes(currentUser.id);

        if (hasReacted) {
          currentReactions[emoji] = usersForEmoji.filter((id) => id !== currentUser.id);
          if (currentReactions[emoji].length === 0) {
            delete currentReactions[emoji];
          }
        } else {
          currentReactions[emoji] = [...usersForEmoji, currentUser.id];
        }
        return { ...mem, reactions: currentReactions };
      })
    );

    if (authMode === 'supabase') {
      CircleDataService.toggleMemoryReaction(memoryId, currentUser.id, emoji).catch(console.warn);
    }
  };

  const addMemoryComment = (memoryId: string, text: string) => {
    if (!currentUser || !text.trim()) return;
    const tempCommentId = `comm-${Date.now()}`;
    const newComment = {
      id: tempCommentId,
      authorId: currentUser.id,
      authorName: currentUser.name,
      text: text.trim(),
      timestamp: 'Just now',
    };
    setMemories((prev) =>
      prev.map((mem) => {
        if (mem.id !== memoryId) return mem;
        return { ...mem, comments: [...(mem.comments || []), newComment] };
      })
    );

    if (authMode === 'supabase') {
      CircleDataService.addMemoryComment(
        memoryId,
        currentUser.id,
        currentUser.name,
        text
      ).then(({ comment }) => {
        if (comment) {
          setMemories((prev) =>
            prev.map((mem) => {
              if (mem.id !== memoryId) return mem;
              return {
                ...mem,
                comments: (mem.comments || []).map((c) =>
                  c.id === tempCommentId ? comment : c
                ),
              };
            })
          );
        }
      });
    }
  };

  const deleteMemory = (memoryId: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== memoryId));
    if (authMode === 'supabase' && currentUser) {
      CircleDataService.deleteMemory(memoryId, currentUser.id).catch(console.warn);
    }
  };

  const addCalendarEvent = (event: Omit<CalendarEvent, 'id' | 'ownerId' | 'ownerName'>) => {
    if (!currentUser) return;
    const tempId = `cal-evt-${Date.now()}`;
    const newEvt: CalendarEvent = {
      ...event,
      id: tempId,
      ownerId: currentUser.id,
      ownerName: currentUser.name,
    };
    setCalendarEvents((prev) => [newEvt, ...prev]);

    if (authMode === 'supabase') {
      CircleDataService.createCalendarEvent(
        currentUser.id,
        currentUser.name,
        event
      ).then(({ event: created }) => {
        if (created) {
          setCalendarEvents((prev) => prev.map((e) => (e.id === tempId ? created : e)));
        }
      });
    }
  };

  const updateCalendarEvent = (id: string, updates: Partial<CalendarEvent>) => {
    setCalendarEvents((prev) =>
      prev.map((evt) => (evt.id === id ? { ...evt, ...updates } : evt))
    );
    if (authMode === 'supabase' && currentUser) {
      CircleDataService.updateCalendarEvent(id, currentUser.id, updates).catch(console.warn);
    }
  };

  const deleteCalendarEvent = (id: string) => {
    setCalendarEvents((prev) => prev.filter((evt) => evt.id !== id));
    if (authMode === 'supabase' && currentUser) {
      CircleDataService.deleteCalendarEvent(id, currentUser.id).catch(console.warn);
    }
  };

  const markNotificationRead = (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
  };

  const markAllNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  };

  const resetHubMockState = () => {
    setMilestones(INITIAL_MILESTONES);
    setLoveNotes(INITIAL_LOVE_NOTES);
    setMemories(INITIAL_MEMORIES);
    setNotifications(INITIAL_NOTIFICATIONS);
    setCalendarEvents(INITIAL_CALENDAR_EVENTS);
    setCurrentView('chat');
  };

  return (
    <CircleHubContext.Provider
      value={{
        currentView,
        isMobileSidebarOpen,
        isLocationModalOpen,
        isNotificationsModalOpen,
        milestones,
        loveNotes,
        memories,
        calendarEvents,
        notifications,
        unreadNotificationsCount,
        setCurrentView,
        setIsMobileSidebarOpen,
        setIsLocationModalOpen,
        setIsNotificationsModalOpen,
        addLoveNote,
        toggleFavoriteNote,
        addMilestone,
        addMemory,
        toggleMemoryReaction,
        addMemoryComment,
        deleteMemory,
        addCalendarEvent,
        updateCalendarEvent,
        deleteCalendarEvent,
        markNotificationRead,
        markAllNotificationsRead,
        resetHubMockState,
      }}
    >
      {children}
    </CircleHubContext.Provider>
  );
};

export const useCircleHub = (): CircleHubContextValue => {
  const ctx = useContext(CircleHubContext);
  if (!ctx) {
    throw new Error('useCircleHub must be used within a CircleHubProvider');
  }
  return ctx;
};
