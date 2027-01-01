import { markConnectedPair } from '../services/loveTouch';
import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  User,
  UserStatus,
  Invitation,
  UserLocationSettings,
  LocationAuditRecord,
  LocationAuditAction,
  PrivacySettings,
  UserDeviceSession,
} from '../types';
import {
  INITIAL_USERS,
  INITIAL_INVITATIONS,
  INITIAL_LOCATION_AUDIT_LOG,
} from '../data/mockData';
import { INITIAL_DEVICE_SESSIONS } from '../services/deviceSessionService';
import { PrivacyService } from '../services/privacyService';
import {
  AuthService,
  extractAuthCallbackError,
  isPasswordRecoveryUrl,
  mapProfileToUser,
} from '../services/authService';
import { AdminService, maskInvitationToken } from '../services/adminService';
import { CircleDataService, isUuid } from '../services/circleDataService';
import { fetchCircleDirectoryForUser, mergeSelfIntoDirectory } from '../services/directoryService';
import { AvatarService } from '../services/avatarService';
import {
  getSupabaseClient,
  INITIAL_AUTH_CALLBACK,
  isSupabaseConfigured,
} from '../services/supabaseClient';
import { ProviderBootstrapProps } from './contextConfig';

export interface AuthContextValue {
  currentUser: User | null;
  users: User[];
  adminUsers: User[];
  invitations: Invitation[];
  locationAuditLog: LocationAuditRecord[];
  deviceSessions: UserDeviceSession[];
  privacySettings: PrivacySettings;
  isAuthChecking: boolean;
  isPasswordRecovery: boolean;
  authCallbackError: string | null;
  clearAuthCallbackError: () => void;
  authMode: 'supabase' | 'mock';
  isCloudOnly: boolean;
  currentUserId: string | null;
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
  supabaseUpdatePassword: (newPassword: string) => Promise<{ success: boolean; error: string | null }>;
  cancelPasswordRecovery: () => Promise<void>;
  login: (userId: string) => void;
  logout: () => void;
  refreshCircleDirectory: () => Promise<void>;
  refreshAdminData: () => Promise<void>;
  approveInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  rejectInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  revokeInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  createInvitationCode: (email?: string) => Promise<{ invitation: Invitation | null; token?: string | null; error: string | null }>;
  toggleSuspendMember: (userId: string) => Promise<{ success: boolean; error: string | null }>;
  removeMember: (userId: string) => void;
  updateLocationSettings: (settings: Partial<UserLocationSettings>) => void;
  stopLocationSharing: () => void;
  recordLocationAudit: (
    action: LocationAuditAction,
    details: string,
    targetUserId?: string,
    targetUserName?: string
  ) => void;
  updatePrivacySettings: (settings: Partial<PrivacySettings>) => void;
  revokeLocationPermissionForUser: (targetUserId: string) => void;
  revokeAllLocationPermissions: () => void;
  requestAccountDeletion: () => void;
  updateUserProfile: (profile: Partial<User>) => void;
  uploadProfileAvatar: (file: File) => Promise<{ error: string | null }>;
  removeProfileAvatar: () => Promise<{ error: string | null }>;
  terminateDeviceSession: (sessionId: string) => void;
  terminateAllOtherSessions: () => void;
  resetAuthMockState: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<ProviderBootstrapProps> = ({
  children,
  isTestEnv,
  useSupabaseState,
  saved,
}) => {
  const [users, setUsers] = useState<User[]>(
    useSupabaseState ? [] : saved?.users || INITIAL_USERS
  );
  const [adminUsers, setAdminUsers] = useState<User[]>(
    useSupabaseState ? [] : saved?.users || INITIAL_USERS
  );
  const [invitations, setInvitations] = useState<Invitation[]>(
    useSupabaseState ? [] : saved?.invitations || INITIAL_INVITATIONS
  );
  const [locationAuditLog, setLocationAuditLog] = useState<LocationAuditRecord[]>(
    useSupabaseState ? [] : saved?.locationAuditLog || INITIAL_LOCATION_AUDIT_LOG
  );
  const [deviceSessions, setDeviceSessions] = useState<UserDeviceSession[]>(
    useSupabaseState ? [] : saved?.deviceSessions || INITIAL_DEVICE_SESSIONS
  );
  const initialHash =
    typeof window !== 'undefined'
      ? INITIAL_AUTH_CALLBACK.hash || window.location.hash
      : '';
  const initialSearch =
    typeof window !== 'undefined'
      ? INITIAL_AUTH_CALLBACK.search || window.location.search
      : '';
  const initialRecovery = Boolean(
    useSupabaseState &&
      !isTestEnv &&
      isPasswordRecoveryUrl(initialHash, initialSearch)
  );
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(!isTestEnv);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(initialRecovery);
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(() =>
    useSupabaseState && !isTestEnv
      ? extractAuthCallbackError(initialHash, initialSearch)
      : null
  );
  const [authMode, setAuthModeState] = useState<'supabase' | 'mock'>(() =>
    useSupabaseState ? 'supabase' : saved?.authMode || 'mock'
  );
  const setAuthMode = (mode: 'supabase' | 'mock') => {
    if (mode === 'mock' && useSupabaseState) return;
    setAuthModeState(mode);
  };

  const [supabaseUser, setSupabaseUser] = useState<User | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(
    useSupabaseState ? null : saved?.currentUserId || 'user-admin'
  );

  const isPasswordRecoveryRef = useRef<boolean>(initialRecovery);
  const setPasswordRecoveryActive = (active: boolean) => {
    isPasswordRecoveryRef.current = active;
    setIsPasswordRecovery(active);
  };
  const clearAuthCallbackError = () => setAuthCallbackError(null);

  const supabaseUserRef = useRef<User | null>(supabaseUser);
  useEffect(() => {
    supabaseUserRef.current = supabaseUser;
  }, [supabaseUser]);

  const currentUser = React.useMemo(() => {
    if (authMode !== 'supabase') return users.find(u => u.id === currentUserId) || null;
    if (!supabaseUser) return null;
    const self = users.find(u => u.id === supabaseUser.id);
    return { ...supabaseUser, partnerId: self?.partnerId };
  }, [authMode, users, currentUserId, supabaseUser]);

  const updateCurrentUserState = (updater: (user: User) => User) => {
    const activeId = currentUser?.id;
    if (!activeId) return;
    if (authMode === 'supabase') {
      setSupabaseUser((prev) => (prev ? updater(prev) : prev));
    }
    setUsers((prev) => prev.map((u) => (u.id === activeId ? updater(u) : u)));
    setAdminUsers((prev) => prev.map((u) => (u.id === activeId ? updater(u) : u)));
  };

  const clearAuthUserState = () => {
    AvatarService.clearCache();
    setSupabaseUser(null);
    setPasswordRecoveryActive(false);
    setAuthCallbackError(null);
    if (useSupabaseState) {
      setUsers([]);
      setAdminUsers([]);
      setInvitations([]);
      setLocationAuditLog([]);
      setDeviceSessions([]);
    } else {
      const restoredUsers = saved?.users || INITIAL_USERS;
      setUsers(restoredUsers);
      setAdminUsers(restoredUsers);
      setInvitations(saved?.invitations || INITIAL_INVITATIONS);
      setLocationAuditLog(saved?.locationAuditLog || INITIAL_LOCATION_AUDIT_LOG);
      setDeviceSessions(saved?.deviceSessions || INITIAL_DEVICE_SESSIONS);
    }
  };

  const fetchDirectoryUsers = async (selfUser: User | null): Promise<User[]> => {
    const directory = await fetchCircleDirectoryForUser(selfUser);
    if (!selfUser || selfUser.status !== 'active') return directory;
    const client = getSupabaseClient();
    // The peer view deliberately omits partner IDs. Read the caller's RLS-scoped links only.
    try {
      if (client && directory.some(u => u.id !== selfUser.id)) {
        const { data, error } = await client.from('couple_connections')
          .select('user1_id,user2_id').eq('status', 'connected');
        if (!error && data) return markConnectedPair(directory, selfUser.id, data);
      }
    } catch {
      // Chat with trusted contacts remains available while couple features stay hidden.
    }
    return markConnectedPair(directory, selfUser.id, []);
  };

  const refreshCircleDirectory = async (): Promise<void> => {
    const viewer = supabaseUserRef.current;
    const mergedUsers = await fetchDirectoryUsers(viewer);
    if (viewer && viewer.id === supabaseUserRef.current?.id && mergedUsers.length > 0) {
      setUsers(mergedUsers);
    }
  };

  const hydrateMappedUserAvatar = async (user: User): Promise<User> => {
    if (!user.avatarPath) return user;
    const resolvedUrl = await AvatarService.resolveAvatarUrl(user.avatarPath);
    return resolvedUrl ? { ...user, avatarUrl: resolvedUrl } : user;
  };

  // Bootstrap Supabase Session on App Mount
  useEffect(() => {
    let isMounted = true;

    const bootstrapAuth = async () => {
      if (isTestEnv) {
        setIsAuthChecking(false);
        return;
      }
      if (isSupabaseConfigured()) {
        try {
          const { session } = await AuthService.getSession();
          if (session?.user && isMounted) {
            const profile = await AuthService.fetchProfile(session.user.id);
            if (!profile || profile.status !== 'active') {
              await AuthService.signOut();
              if (isMounted) clearAuthUserState();
            } else if (isMounted) {
              const hydrated = await hydrateMappedUserAvatar(mapProfileToUser(profile));
              if (!isMounted) return;
              setSupabaseUser(hydrated);
              setAuthMode('supabase');
              void refreshCircleDirectory();
            }
          } else if (isMounted) {
            setPasswordRecoveryActive(false);
          }
        } catch (err) {
          console.warn('[AuthContext] Session bootstrap notice:', err);
        }
      }

      if (isMounted) {
        setIsAuthChecking(false);
      }
    };

    void bootstrapAuth();

    const sub = AuthService.onAuthStateChange(async (event, session) => {
      if (!isMounted || isTestEnv) return;
      if (event === 'SIGNED_OUT' || !session?.user) {
        if (isMounted) clearAuthUserState();
      } else if (
        event === 'PASSWORD_RECOVERY' ||
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED'
      ) {
        if (isMounted && session.user) {
          const profile = await AuthService.fetchProfile(session.user.id);
          if (!profile || profile.status !== 'active') {
            await AuthService.signOut();
            if (isMounted) clearAuthUserState();
            return;
          }
          if (event === 'SIGNED_IN' && !isPasswordRecoveryRef.current) {
            clearAuthUserState();
          }
          if (event === 'PASSWORD_RECOVERY') {
            setPasswordRecoveryActive(true);
          }
          const hydrated = await hydrateMappedUserAvatar(mapProfileToUser(profile));
          if (!isMounted) return;
          setSupabaseUser(hydrated);
          setAuthMode('supabase');
          if (
            event === 'PASSWORD_RECOVERY' ||
            event === 'SIGNED_IN' ||
            event === 'USER_UPDATED'
          ) {
            void refreshCircleDirectory();
          }
        }
      }
    });

    return () => {
      isMounted = false;
      sub.unsubscribe();
    };
  }, []);

  // Hydrate directory, audit logs & device sessions when signed into Supabase
  useEffect(() => {
    if (authMode !== 'supabase' || !currentUser || isTestEnv) return;
    let isMounted = true;

    const hydrateSecuritySlices = async () => {
      const dirUsers = await fetchDirectoryUsers(currentUser);
      if (!isMounted) return;
      if (dirUsers.length > 0) {
        setUsers(dirUsers);
      }

      const resolvedUsers = dirUsers.length > 0 ? dirUsers : [currentUser];
      const [auditsRes, sessionsRes] = await Promise.all([
        CircleDataService.fetchLocationAuditLogs(resolvedUsers),
        CircleDataService.fetchDeviceSessions(currentUser.id),
      ]);
      if (!isMounted) return;

      setLocationAuditLog(auditsRes.data);
      setDeviceSessions(sessionsRes.data);
    };

    void hydrateSecuritySlices();

    return () => {
      isMounted = false;
    };
  }, [authMode, currentUser?.id]);

  // Sync admin directory & invitations separately from peer circle_directory
  const refreshAdminData = async () => {
    const active = supabaseUserRef.current;
    if (authMode !== 'supabase' || active?.role !== 'admin' || active?.status !== 'active') return;
    const [membersRes, invitesRes] = await Promise.all([
      AdminService.fetchCircleMembers(),
      AdminService.fetchInvitations(),
    ]);
    if (!membersRes.error && membersRes.users.length > 0) {
      setAdminUsers(mergeSelfIntoDirectory(membersRes.users, supabaseUserRef.current));
    }
    if (!invitesRes.error) {
      setInvitations(invitesRes.invitations);
    }
  };

  useEffect(() => {
    if (
      authMode !== 'supabase' ||
      currentUser?.role !== 'admin' ||
      currentUser?.status !== 'active' ||
      isTestEnv
    ) {
      return;
    }
    void refreshAdminData();
  }, [authMode, currentUser?.role, currentUser?.status]);

  const supabaseSignIn = async (email: string, password: string) => {
    const res = await AuthService.signIn(email, password);
    if (!res.error && res.user) {
      clearAuthUserState();
      const hydrated = await hydrateMappedUserAvatar(res.user);
      setSupabaseUser(hydrated);
      setAuthMode('supabase');
      void refreshCircleDirectory();
    }
    return { error: res.error };
  };

  const supabaseSignUp = async (
    email: string,
    password: string,
    name: string,
    invitationToken?: string
  ) => {
    const res = await AuthService.signUp(email, password, name, invitationToken);
    if (!res.error && res.user && res.session) {
      clearAuthUserState();
      setSupabaseUser(res.user);
      setAuthMode('supabase');
      void refreshCircleDirectory();
    }
    return { error: res.error };
  };

  const supabaseSignInWithOAuth = async (provider: 'google' | 'facebook') => {
    return await AuthService.signInWithOAuth(provider);
  };

  const supabaseSignOut = async () => {
    await AuthService.signOut();
    clearAuthUserState();
  };

  const supabaseResetPassword = async (email: string) => {
    return await AuthService.resetPassword(email);
  };

  const supabaseUpdatePassword = async (newPassword: string) => {
    const res = await AuthService.updatePassword(newPassword);
    if (res.success) {
      setPasswordRecoveryActive(false);
      setAuthCallbackError(null);
      if (typeof window !== 'undefined' && isPasswordRecoveryUrl(window.location.hash, window.location.search)) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    }
    return res;
  };

  const cancelPasswordRecovery = async () => {
    await supabaseSignOut();
    if (typeof window !== 'undefined' && isPasswordRecoveryUrl(window.location.hash, window.location.search)) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  };

  const login = (userId: string) => {
    if (useSupabaseState) return;
    setAuthMode('mock');
    setCurrentUserId(userId);
  };

  const logout = () => {
    if (authMode === 'supabase') {
      void supabaseSignOut();
      return;
    }
    setCurrentUserId(null);
  };

  const recordLocationAudit = (
    action: LocationAuditAction,
    details: string,
    targetUserId?: string,
    targetUserName?: string
  ) => {
    const resolvedUserId = targetUserId || currentUser?.id || 'unknown';
    const record: LocationAuditRecord = {
      id: `audit-${Date.now()}`,
      userId: resolvedUserId,
      userName: targetUserName || currentUser?.name || 'Unknown User',
      action,
      timestamp: new Date().toLocaleString(),
      details,
    };
    setLocationAuditLog((prev) => [record, ...prev]);

    if (authMode === 'supabase' && isUuid(resolvedUserId)) {
      CircleDataService.createLocationAuditLog(resolvedUserId, action, details).catch(console.warn);
    }
  };

  const updateLocationSettings = (settings: Partial<UserLocationSettings>) => {
    if (!currentUser) return;

    const previousAudience = currentUser.locationSettings?.audience;
    const newAudience = settings.audience || previousAudience || 'off';

    if (newAudience === 'partner_and_admin' && previousAudience !== 'partner_and_admin') {
      recordLocationAudit(
        'granted_admin',
        `${currentUser.name} explicitly enabled location sharing with Circle Administrators.`
      );
    } else if (
      previousAudience === 'partner_and_admin' &&
      newAudience !== 'partner_and_admin'
    ) {
      recordLocationAudit(
        'revoked_admin',
        `${currentUser.name} revoked location sharing permissions for Circle Administrators.`
      );
    } else if (settings.enabled === true && !currentUser.locationSettings?.enabled) {
      recordLocationAudit(
        'started_sharing',
        `${currentUser.name} started location sharing (Audience: ${newAudience}).`
      );
    }

    const currentLoc = currentUser.locationSettings || {
      enabled: false,
      audience: 'off',
      duration: 'always',
    };
    const merged: UserLocationSettings = {
      ...currentLoc,
      ...settings,
      sharedAt: settings.enabled ? new Date().toLocaleString() : undefined,
    };

    updateCurrentUserState((u) => ({
      ...u,
      locationSettings: merged,
    }));

    if (authMode === 'supabase' && isSupabaseConfigured()) {
      AuthService.updateOwnProfile(currentUser.id, { locationSettings: merged }).then(({ error }) => {
        if (error) console.error('Failed to sync location to Supabase profile:', error);
      });
    }
  };

  const stopLocationSharing = () => {
    if (!currentUser) return;
    recordLocationAudit('stopped_sharing', `${currentUser.name} stopped location sharing.`);
    updateLocationSettings({ enabled: false, audience: 'off' });
  };

  const privacySettings: PrivacySettings =
    currentUser?.privacySettings || PrivacyService.getDefaultPrivacySettings(currentUser?.id);

  const updatePrivacySettings = (settings: Partial<PrivacySettings>) => {
    if (!currentUser) return;
    const currentPriv =
      currentUser.privacySettings || PrivacyService.getDefaultPrivacySettings(currentUser.id);
    const merged: PrivacySettings = {
      ...currentPriv,
      ...settings,
    };

    updateCurrentUserState((u) => ({
      ...u,
      privacySettings: merged,
    }));

    if (authMode === 'supabase' && isSupabaseConfigured()) {
      AuthService.updateOwnProfile(currentUser.id, { privacySettings: merged }).then(({ error }) => {
        if (error) console.error('Failed to sync privacy settings to Supabase profile:', error);
      });
    }
  };

  const revokeLocationPermissionForUser = (targetUserId: string) => {
    if (!currentUser) return;
    const targetUser = users.find((u) => u.id === targetUserId);
    const updatedIds = (privacySettings.allowedLocationUserIds || []).filter(
      (id) => id !== targetUserId
    );
    updatePrivacySettings({ allowedLocationUserIds: updatedIds });
    recordLocationAudit(
      'revoked_admin',
      `${currentUser.name} revoked location sharing permission for ${targetUser?.name || targetUserId}.`
    );
  };

  const revokeAllLocationPermissions = () => {
    if (!currentUser) return;
    updatePrivacySettings({
      allowedLocationUserIds: [],
      exactLocationEnabled: false,
      approximateLocationEnabled: false,
    });
    stopLocationSharing();
    recordLocationAudit(
      'stopped_sharing',
      `${currentUser.name} revoked all location sharing permissions immediately.`
    );
  };

  const requestAccountDeletion = () => {
    if (!currentUser) return;
    if (authMode === 'supabase') {
      void AuthService.updateOwnProfile(currentUser.id, {
        locationSettings: { enabled: false, audience: 'off', duration: 'always' },
        privacySettings: {
          ...privacySettings,
          exactLocationEnabled: false,
          approximateLocationEnabled: false,
          allowedLocationUserIds: [],
        },
      }).finally(() => {
        void supabaseSignOut();
      });
      return;
    }
    setUsers((prev) => prev.filter((u) => u.id !== currentUser.id));
    logout();
  };

  const approveInvitation = async (id: string) => {
    if (authMode === 'supabase') {
      const res = await AdminService.updateInvitationStatus(id, 'approved');
      if (res.success) {
        setInvitations((prev) =>
          prev.map((inv) => (inv.id === id ? { ...inv, status: 'approved' } : inv))
        );
      }
      return res;
    }
    setInvitations((prev) =>
      prev.map((inv) => (inv.id === id ? { ...inv, status: 'approved' } : inv))
    );
    return { success: true, error: null };
  };

  const rejectInvitation = async (id: string) => {
    if (authMode === 'supabase') {
      const res = await AdminService.updateInvitationStatus(id, 'rejected');
      if (res.success) {
        setInvitations((prev) =>
          prev.map((inv) => (inv.id === id ? { ...inv, status: 'rejected' } : inv))
        );
      }
      return res;
    }
    setInvitations((prev) =>
      prev.map((inv) => (inv.id === id ? { ...inv, status: 'rejected' } : inv))
    );
    return { success: true, error: null };
  };

  const revokeInvitation = async (id: string) => {
    if (!currentUser || currentUser.role !== 'admin' || currentUser.status !== 'active') {
      return {
        success: false,
        error: 'Unauthorized: only active circle administrators can revoke invitations.',
      };
    }

    if (authMode === 'supabase') {
      const res = await AdminService.revokeMemberInvitation(id);
      if (res.success) {
        const revokedAt = new Date().toLocaleString();
        setInvitations((prev) =>
          prev.map((inv) =>
            inv.id === id ? { ...inv, status: 'revoked', revokedAt } : inv
          )
        );
      }
      return res;
    }

    const revokedAt = new Date().toLocaleString();
    setInvitations((prev) =>
      prev.map((inv) =>
        inv.id === id ? { ...inv, status: 'revoked', revokedAt } : inv
      )
    );
    return { success: true, error: null };
  };

  const generateSecureMockToken = (): string => {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    return `PRIV-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  };

  const createInvitationCode = async (_email?: string) => {
    if (!currentUser || currentUser.role !== 'admin' || currentUser.status !== 'active') {
      return {
        invitation: null,
        token: null,
        error: 'Unauthorized: only active circle administrators can generate invitations.',
      };
    }

    if (authMode === 'supabase') {
      const res = await AdminService.createMemberInvitationLink();
      if (!res.error && res.invitation) {
        setInvitations((prev) => [res.invitation!, ...prev.filter((i) => i.id !== res.invitation!.id)]);
      }
      return {
        invitation: res.invitation,
        token: res.token,
        error: res.error,
      };
    }

    const now = new Date();
    const expires = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    const token = generateSecureMockToken();
    const newInv: Invitation = {
      id: `inv-${Date.now()}`,
      invitedBy: `${currentUser.name || 'Admin'} (${currentUser.email || ''})`,
      status: 'pending',
      createdAt: now.toLocaleString(),
      createdAtIso: now.toISOString(),
      maskedToken: maskInvitationToken(token),
      expiresAt: expires.toLocaleString(),
      expiresAtIso: expires.toISOString(),
    };
    setInvitations((prev) => [newInv, ...prev]);
    return { invitation: newInv, token, error: null };
  };

  const toggleSuspendMember = async (userId: string) => {
    const targetUser = adminUsers.find((u) => u.id === userId) || users.find((u) => u.id === userId);
    const newStatus: UserStatus = targetUser?.status === 'active' ? 'suspended' : 'active';

    if (authMode === 'supabase') {
      const res = await AdminService.toggleUserSuspension(userId, newStatus);
      if (res.success) {
        setAdminUsers((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u))
        );
        if (newStatus === 'suspended') {
          setUsers((prev) => prev.filter((u) => u.id !== userId));
        } else {
          void refreshCircleDirectory();
        }
      }
      return res;
    }

    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u))
    );
    setAdminUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u))
    );
    return { success: true, error: null };
  };

  const removeMember = (userId: string) => {
    setUsers((prev) => prev.filter((u) => u.id !== userId));
    setAdminUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  const updateUserProfile = (profile: Partial<User>) => {
    if (!currentUser) return;
    updateCurrentUserState((u) => ({ ...u, ...profile }));
    if (authMode === 'supabase' && isSupabaseConfigured()) {
      AuthService.updateOwnProfile(currentUser.id, profile).then(({ error }) => {
        if (error) console.error('Failed to persist profile update:', error);
      });
    }
  };

  const uploadProfileAvatar = async (file: File): Promise<{ error: string | null }> => {
    if (!currentUser) {
      return { error: 'You must be signed in to upload a profile picture.' };
    }
    const previousPath = currentUser.avatarPath;
    const uploadRes = await AvatarService.uploadAvatar(currentUser.id, file);
    if (uploadRes.error || (!uploadRes.url && !uploadRes.path)) {
      return { error: uploadRes.error || 'Failed to upload profile picture.' };
    }

    if (authMode === 'supabase' && isSupabaseConfigured()) {
      const { error } = await AuthService.updateOwnProfile(currentUser.id, {
        avatarPath: uploadRes.path || undefined,
      });
      if (error) {
        if (uploadRes.path) {
          await AvatarService.deleteAvatar(uploadRes.path);
        }
        return { error };
      }
      if (previousPath && previousPath !== uploadRes.path) {
        void AvatarService.deleteAvatar(previousPath);
      }
    }

    updateCurrentUserState((u) => ({
      ...u,
      avatarPath: uploadRes.path || undefined,
      avatarUrl: uploadRes.url || u.avatarUrl,
    }));
    return { error: null };
  };

  const removeProfileAvatar = async (): Promise<{ error: string | null }> => {
    if (!currentUser) {
      return { error: 'You must be signed in to remove a profile picture.' };
    }
    const previousPath = currentUser.avatarPath;

    if (authMode === 'supabase' && isSupabaseConfigured()) {
      const { error } = await AuthService.updateOwnProfile(currentUser.id, {
        avatarUrl: '',
      });
      if (error) return { error };
      if (previousPath) {
        void AvatarService.deleteAvatar(previousPath);
      }
    }

    updateCurrentUserState((u) => ({
      ...u,
      avatarPath: undefined,
      avatarUrl: undefined,
    }));
    return { error: null };
  };

  const terminateDeviceSession = (sessionId: string) => {
    setDeviceSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (authMode === 'supabase' && currentUser) {
      CircleDataService.deleteDeviceSession(sessionId, currentUser.id).catch(console.warn);
    }
  };

  const terminateAllOtherSessions = () => {
    setDeviceSessions((prev) =>
      prev.filter((s) => s.isCurrent || (currentUser && s.userId !== currentUser.id))
    );
    if (authMode === 'supabase' && currentUser) {
      CircleDataService.deleteOtherDeviceSessions(currentUser.id).catch(console.warn);
    }
  };

  const resetAuthMockState = () => {
    setUsers(INITIAL_USERS);
    setAdminUsers(INITIAL_USERS);
    setInvitations(INITIAL_INVITATIONS);
    setLocationAuditLog(INITIAL_LOCATION_AUDIT_LOG);
    setDeviceSessions(INITIAL_DEVICE_SESSIONS);
    setCurrentUserId('user-admin');
  };

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        users,
        adminUsers,
        invitations,
        locationAuditLog,
        deviceSessions,
        privacySettings,
        isAuthChecking,
        isPasswordRecovery,
        authCallbackError,
        clearAuthCallbackError,
        authMode,
        isCloudOnly: useSupabaseState,
        currentUserId,
        setAuthMode,
        supabaseSignIn,
        supabaseSignUp,
        supabaseSignInWithOAuth,
        supabaseSignOut,
        supabaseResetPassword,
        supabaseUpdatePassword,
        cancelPasswordRecovery,
        login,
        logout,
        refreshCircleDirectory,
        refreshAdminData,
        approveInvitation,
        rejectInvitation,
        revokeInvitation,
        createInvitationCode,
        toggleSuspendMember,
        removeMember,
        updateLocationSettings,
        stopLocationSharing,
        recordLocationAudit,
        updatePrivacySettings,
        revokeLocationPermissionForUser,
        revokeAllLocationPermissions,
        requestAccountDeletion,
        updateUserProfile,
        uploadProfileAvatar,
        removeProfileAvatar,
        terminateDeviceSession,
        terminateAllOtherSessions,
        resetAuthMockState,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};
