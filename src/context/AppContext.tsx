import React, { createContext, useContext, useEffect } from 'react';
import {
  User,
  Conversation,
  Message,
  Invitation,
  ActiveCall,
  CallType,
  Attachment,
  UserLocationSettings,
  LocationAuditRecord,
  LocationAuditAction,
  ViewType,
  RelationshipMilestone,
  LoveNote,
  MemoryItem,
  CallLogRecord,
  AppNotification,
  PrivacySettings,
  CalendarEvent,
  UserDeviceSession,
} from '../types';
import { StorageService } from '../services/storageService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { AuthProvider, useAuth } from './AuthContext';
import { CircleHubProvider, useCircleHub } from './CircleHubContext';
import { ChatProvider, useChat } from './ChatContext';
import { CallingProvider, useCalling } from './CallingContext';
import { STORAGE_KEY } from './contextConfig';

export { useAuth } from './AuthContext';
export { useCircleHub } from './CircleHubContext';
export { useChat } from './ChatContext';
export { useCalling } from './CallingContext';

export interface AppState {
  currentUser: User | null;
  users: User[];
  adminUsers?: User[];
  conversations: Conversation[];
  conversationPeers?: User[];
  messages: Record<string, Message[]>;
  invitations: Invitation[];
  activeConversationId: string | null;
  chatError?: string | null;
  clearChatError?: () => void;
  currentView: ViewType;
  isMobileSidebarOpen: boolean;
  activeCall: ActiveCall | null;
  isLocationModalOpen: boolean;
  isNotificationsModalOpen: boolean;
  locationAuditLog: LocationAuditRecord[];
  milestones: RelationshipMilestone[];
  loveNotes: LoveNote[];
  memories: MemoryItem[];
  callLogs: CallLogRecord[];
  notifications: AppNotification[];
  calendarEvents: CalendarEvent[];
  deviceSessions: UserDeviceSession[];
  replyingToMessage: Message | null;
  unreadNotificationsCount: number;

  // Supabase Auth Properties & Methods
  isAuthChecking: boolean;
  isPasswordRecovery?: boolean;
  authCallbackError?: string | null;
  clearAuthCallbackError?: () => void;
  authMode: 'supabase' | 'mock';
  isCloudOnly: boolean;
  setAuthMode: (mode: 'supabase' | 'mock') => void;
  supabaseSignIn: (email: string, password: string) => Promise<{ error: string | null }>;
  supabaseSignUp: (
    email: string,
    password: string,
    name: string,
    invitationToken?: string
  ) => Promise<{ error: string | null }>;
  supabaseSignInWithOAuth: (
    provider: 'google' | 'facebook'
  ) => Promise<{ url?: string; error: string | null }>;
  supabaseSignOut: () => Promise<void>;
  supabaseResetPassword: (email: string) => Promise<{ success: boolean; error: string | null }>;
  supabaseUpdatePassword?: (newPassword: string) => Promise<{ success: boolean; error: string | null }>;
  cancelPasswordRecovery?: () => Promise<void>;

  // Navigation & Session
  login: (userId: string) => void;
  logout: () => void;
  setActiveConversationId: (id: string | null) => void;
  setCurrentView: (view: ViewType) => void;
  setIsMobileSidebarOpen: (open: boolean) => void;
  setIsLocationModalOpen: (open: boolean) => void;
  setIsNotificationsModalOpen: (open: boolean) => void;
  setReplyingToMessage: (msg: Message | null) => void;

  // Messaging Actions
  refreshConversations?: () => Promise<void>;
  startDirectConversation?: (
    targetUserId: string
  ) => Promise<{ conversationId: string | null; error: string | null }>;
  startAdminConversation?: () => Promise<{ conversationId: string | null; error: string | null }>;
  adminStartConversation?: (
    targetUserId: string
  ) => Promise<{ conversationId: string | null; error: string | null }>;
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

  // Calling Controls
  startCall: (
    conversationId: string,
    partnerId: string,
    partnerName: string,
    callType: CallType
  ) => void;
  acceptCall: () => void;
  endCall: () => void;
  toggleCallMute: () => void;
  toggleCallVideo: () => void;
  toggleCallScreenShare: () => void;

  // Refresh safe directory
  refreshCircleDirectory: () => Promise<void>;

  // Location & Privacy
  updateLocationSettings: (settings: Partial<UserLocationSettings>) => void;
  stopLocationSharing: () => void;
  recordLocationAudit: (
    action: LocationAuditAction,
    details: string,
    targetUserId?: string,
    targetUserName?: string
  ) => void;
  privacySettings: PrivacySettings;
  updatePrivacySettings: (settings: Partial<PrivacySettings>) => void;
  revokeLocationPermissionForUser: (targetUserId: string) => void;
  revokeAllLocationPermissions: () => void;
  requestAccountDeletion: () => void;

  // Admin Controls
  approveInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  rejectInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  revokeInvitation?: (id: string) => Promise<{ success: boolean; error: string | null }>;
  createInvitationCode: (email?: string) => Promise<{ invitation: Invitation | null; token?: string | null; error: string | null }>;
  toggleSuspendMember: (userId: string) => Promise<{ success: boolean; error: string | null }>;
  removeMember: (userId: string) => void;
  refreshAdminData: () => Promise<void>;

  // Media Storage
  uploadAttachment: (
    file: File | Blob,
    fileType: 'image' | 'video' | 'audio',
    options?: any
  ) => Promise<{ attachment: (Attachment & { filePath?: string }) | null; error: string | null }>;

  // Relationship Hub
  addLoveNote: (content: string) => void;
  toggleFavoriteNote: (noteId: string) => void;
  addMilestone: (
    title: string,
    date: string,
    category: RelationshipMilestone['category'],
    description: string,
    icon?: string
  ) => void;

  // Memories Vault
  addMemory: (
    item: Omit<MemoryItem, 'id' | 'date'> & { filePath?: string }
  ) => Promise<{ memory: MemoryItem | null; error: string | null }>;
  toggleMemoryReaction: (memoryId: string, emoji: string) => void;
  addMemoryComment: (memoryId: string, text: string) => void;
  deleteMemory: (memoryId: string) => void;

  // Calendar & Countdowns
  addCalendarEvent: (event: Omit<CalendarEvent, 'id' | 'ownerId' | 'ownerName'>) => void;
  updateCalendarEvent: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteCalendarEvent: (id: string) => void;

  // Notifications
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;

  // Settings & Profile
  updateUserProfile: (profile: Partial<User>) => void;
  uploadProfileAvatar?: (file: File) => Promise<{ error: string | null }>;
  removeProfileAvatar?: () => Promise<{ error: string | null }>;
  terminateDeviceSession: (sessionId: string) => void;
  terminateAllOtherSessions: () => void;
  resetToMockData: () => void;
}

const AppContext = createContext<AppState | undefined>(undefined);

const AppContextBridge: React.FC<{ children: React.ReactNode; useSupabaseState: boolean }> = ({
  children,
  useSupabaseState,
}) => {
  const auth = useAuth();
  const hub = useCircleHub();
  const chat = useChat();
  const calling = useCalling();

  // Persist demo state only; Supabase sessions stay out of localStorage.
  useEffect(() => {
    if (useSupabaseState) {
      StorageService.remove(STORAGE_KEY);
      return;
    }
    StorageService.save(STORAGE_KEY, {
      users: auth.users,
      conversations: chat.conversations,
      messages: chat.messages,
      invitations: auth.invitations,
      locationAuditLog: auth.locationAuditLog,
      milestones: hub.milestones,
      loveNotes: hub.loveNotes,
      memories: hub.memories,
      callLogs: calling.callLogs,
      notifications: hub.notifications,
      calendarEvents: hub.calendarEvents,
      deviceSessions: auth.deviceSessions,
      currentUserId: auth.currentUserId,
      currentView: hub.currentView,
      authMode: auth.authMode,
    });
  }, [
    useSupabaseState,
    auth.users,
    chat.conversations,
    chat.messages,
    auth.invitations,
    auth.locationAuditLog,
    hub.milestones,
    hub.loveNotes,
    hub.memories,
    calling.callLogs,
    hub.notifications,
    hub.calendarEvents,
    auth.deviceSessions,
    auth.currentUserId,
    hub.currentView,
    auth.authMode,
  ]);

  const supabaseSignIn = async (email: string, password: string) => {
    const res = await auth.supabaseSignIn(email, password);
    if (!res.error) {
      hub.setCurrentView('chat');
    }
    return res;
  };

  const supabaseSignUp = async (
    email: string,
    password: string,
    name: string,
    invitationToken?: string
  ) => {
    const res = await auth.supabaseSignUp(email, password, name, invitationToken);
    if (!res.error) {
      hub.setCurrentView('chat');
    }
    return res;
  };

  const supabaseSignOut = async () => {
    await auth.supabaseSignOut();
    chat.setActiveConversationId(null);
    chat.setReplyingToMessage(null);
    hub.setCurrentView('chat');
  };

  const login = (userId: string) => {
    auth.login(userId);
    hub.setCurrentView('chat');
    hub.setIsMobileSidebarOpen(false);
  };

  const logout = () => {
    if (auth.authMode === 'supabase') {
      void supabaseSignOut();
      return;
    }
    auth.logout();
    chat.setActiveConversationId(null);
    chat.setReplyingToMessage(null);
    hub.setCurrentView('chat');
  };

  const resetToMockData = () => {
    if (useSupabaseState) return;
    StorageService.remove(STORAGE_KEY);
    auth.resetAuthMockState();
    hub.resetHubMockState();
    chat.resetChatMockState();
    calling.resetCallingMockState();
  };

  const startDirectConversation = async (targetUserId: string) => {
    const res = await chat.startDirectConversation(targetUserId);
    if (res.conversationId && !res.error) {
      hub.setCurrentView('chat');
      hub.setIsMobileSidebarOpen(false);
    }
    return res;
  };

  const startAdminConversation = async () => {
    const res = await chat.startAdminConversation();
    if (res.conversationId && !res.error) {
      hub.setCurrentView('chat');
      hub.setIsMobileSidebarOpen(false);
    }
    return res;
  };

  const adminStartConversation = async (targetUserId: string) => {
    const res = await chat.adminStartConversation(targetUserId);
    if (res.conversationId && !res.error) {
      hub.setCurrentView('chat');
      hub.setIsMobileSidebarOpen(false);
    }
    return res;
  };

  return (
    <AppContext.Provider
      value={{
        currentUser: auth.currentUser,
        users: auth.users,
        adminUsers: auth.adminUsers,
        conversations: chat.conversations,
        conversationPeers: chat.conversationPeers,
        messages: chat.messages,
        invitations: auth.invitations,
        activeConversationId: chat.activeConversationId,
        chatError: chat.chatError,
        clearChatError: chat.clearChatError,
        currentView: hub.currentView,
        isMobileSidebarOpen: hub.isMobileSidebarOpen,
        activeCall: calling.activeCall,
        isLocationModalOpen: hub.isLocationModalOpen,
        isNotificationsModalOpen: hub.isNotificationsModalOpen,
        locationAuditLog: auth.locationAuditLog,
        milestones: hub.milestones,
        loveNotes: hub.loveNotes,
        memories: hub.memories,
        callLogs: calling.callLogs,
        notifications: hub.notifications,
        calendarEvents: hub.calendarEvents,
        deviceSessions: auth.deviceSessions,
        replyingToMessage: chat.replyingToMessage,
        unreadNotificationsCount: hub.unreadNotificationsCount,
        isAuthChecking: auth.isAuthChecking,
        isPasswordRecovery: auth.isPasswordRecovery,
        authCallbackError: auth.authCallbackError,
        clearAuthCallbackError: auth.clearAuthCallbackError,
        authMode: auth.authMode,
        isCloudOnly: auth.isCloudOnly,
        setAuthMode: auth.setAuthMode,
        supabaseSignIn,
        supabaseSignUp,
        supabaseSignInWithOAuth: auth.supabaseSignInWithOAuth,
        supabaseSignOut,
        supabaseResetPassword: auth.supabaseResetPassword,
        supabaseUpdatePassword: auth.supabaseUpdatePassword,
        cancelPasswordRecovery: auth.cancelPasswordRecovery,
        login,
        logout,
        setActiveConversationId: chat.setActiveConversationId,
        setCurrentView: hub.setCurrentView,
        setIsMobileSidebarOpen: hub.setIsMobileSidebarOpen,
        setIsLocationModalOpen: hub.setIsLocationModalOpen,
        setIsNotificationsModalOpen: hub.setIsNotificationsModalOpen,
        setReplyingToMessage: chat.setReplyingToMessage,
        refreshConversations: chat.refreshConversations,
        startDirectConversation,
        startAdminConversation,
        adminStartConversation,
        sendMessage: chat.sendMessage,
        toggleReaction: chat.toggleReaction,
        editMessage: chat.editMessage,
        deleteMessage: chat.deleteMessage,
        translateMessage: chat.translateMessage,
        addMemberToGroup: chat.addMemberToGroup,
        startCall: calling.startCall,
        acceptCall: calling.acceptCall,
        endCall: calling.endCall,
        toggleCallMute: calling.toggleCallMute,
        toggleCallVideo: calling.toggleCallVideo,
        toggleCallScreenShare: calling.toggleCallScreenShare,
        refreshCircleDirectory: auth.refreshCircleDirectory,
        updateLocationSettings: auth.updateLocationSettings,
        stopLocationSharing: auth.stopLocationSharing,
        recordLocationAudit: auth.recordLocationAudit,
        privacySettings: auth.privacySettings,
        updatePrivacySettings: auth.updatePrivacySettings,
        revokeLocationPermissionForUser: auth.revokeLocationPermissionForUser,
        revokeAllLocationPermissions: auth.revokeAllLocationPermissions,
        requestAccountDeletion: auth.requestAccountDeletion,
        approveInvitation: auth.approveInvitation,
        rejectInvitation: auth.rejectInvitation,
        revokeInvitation: auth.revokeInvitation,
        createInvitationCode: auth.createInvitationCode,
        toggleSuspendMember: auth.toggleSuspendMember,
        removeMember: auth.removeMember,
        refreshAdminData: auth.refreshAdminData,
        uploadAttachment: chat.uploadAttachment,
        addLoveNote: hub.addLoveNote,
        toggleFavoriteNote: hub.toggleFavoriteNote,
        addMilestone: hub.addMilestone,
        addMemory: hub.addMemory,
        toggleMemoryReaction: hub.toggleMemoryReaction,
        addMemoryComment: hub.addMemoryComment,
        deleteMemory: hub.deleteMemory,
        addCalendarEvent: hub.addCalendarEvent,
        updateCalendarEvent: hub.updateCalendarEvent,
        deleteCalendarEvent: hub.deleteCalendarEvent,
        markNotificationRead: hub.markNotificationRead,
        markAllNotificationsRead: hub.markAllNotificationsRead,
        updateUserProfile: auth.updateUserProfile,
        uploadProfileAvatar: auth.uploadProfileAvatar,
        removeProfileAvatar: auth.removeProfileAvatar,
        terminateDeviceSession: auth.terminateDeviceSession,
        terminateAllOtherSessions: auth.terminateAllOtherSessions,
        resetToMockData,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const isTestEnv = import.meta.env.MODE === 'test';
  const useSupabaseState = !isTestEnv && (isSupabaseConfigured() || import.meta.env.PROD);
  const saved = useSupabaseState ? null : StorageService.load<Record<string, any> | null>(STORAGE_KEY, null);
  const bootstrapProps = { isTestEnv, useSupabaseState, saved };

  return (
    <AuthProvider {...bootstrapProps}>
      <CircleHubProvider {...bootstrapProps}>
        <ChatProvider {...bootstrapProps}>
          <CallingProvider {...bootstrapProps}>
            <AppContextBridge useSupabaseState={useSupabaseState}>{children}</AppContextBridge>
          </CallingProvider>
        </ChatProvider>
      </CircleHubProvider>
    </AuthProvider>
  );
};

export const useApp = (): AppState => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
