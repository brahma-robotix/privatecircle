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
import { AuthService, mapProfileToUser } from '../services/authService';
import { AdminService } from '../services/adminService';
import { CircleDataService, isUuid } from '../services/circleDataService';
import { getSupabaseClient, isSupabaseConfigured } from '../services/supabaseClient';
import { ProviderBootstrapProps } from './contextConfig';

export interface AuthContextValue {
  currentUser: User | null;
  users: User[];
  invitations: Invitation[];
  locationAuditLog: LocationAuditRecord[];
  deviceSessions: UserDeviceSession[];
  privacySettings: PrivacySettings;
  isAuthChecking: boolean;
  authMode: 'supabase' | 'mock';
  isCloudOnly: boolean;
  currentUserId: string | null;
  setAuthMode: (mode: 'supabase' | 'mock') => void;
  supabaseSignIn: (email: string, password: string) => Promise<{ error: string | null }>;
  supabaseSignUp: (
    email: string,
    password: string,
    name: string,
    inviteCode?: string
  ) => Promise<{ error: string | null }>;
  supabaseSignInWithOAuth: (
    provider: 'google' | 'facebook'
  ) => Promise<{ url?: string; error: string | null }>;
  verifyInvitationCode: (
    code: string,
    email?: string
  ) => Promise<{ valid: boolean; isBootstrapAdmin?: boolean; error: string | null }>;
  supabaseSignOut: () => Promise<void>;
  supabaseResetPassword: (email: string) => Promise<{ success: boolean; error: string | null }>;
  login: (userId: string) => void;
  logout: () => void;
  refreshCircleDirectory: () => Promise<void>;
  refreshAdminData: () => Promise<void>;
  approveInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  rejectInvitation: (id: string) => Promise<{ success: boolean; error: string | null }>;
  createInvitationCode: (email: string) => Promise<{ invitation: Invitation | null; error: string | null }>;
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
  const [invitations, setInvitations] = useState<Invitation[]>(
    useSupabaseState ? [] : saved?.invitations || INITIAL_INVITATIONS
  );
  const [locationAuditLog, setLocationAuditLog] = useState<LocationAuditRecord[]>(
    useSupabaseState ? [] : saved?.locationAuditLog || INITIAL_LOCATION_AUDIT_LOG
  );
  const [deviceSessions, setDeviceSessions] = useState<UserDeviceSession[]>(
    useSupabaseState ? [] : saved?.deviceSessions || INITIAL_DEVICE_SESSIONS
  );
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(!isTestEnv);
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

  const supabaseUserRef = useRef<User | null>(supabaseUser);
  useEffect(() => {
    supabaseUserRef.current = supabaseUser;
  }, [supabaseUser]);

  const currentUser =
    authMode === 'supabase'
      ? supabaseUser
      : users.find((u) => u.id === currentUserId) || null;

  const updateCurrentUserState = (updater: (user: User) => User) => {
    const activeId = currentUser?.id;
    if (!activeId) return;
    if (authMode === 'supabase') {
      setSupabaseUser((prev) => (prev ? updater(prev) : prev));
    }
    setUsers((prev) => prev.map((u) => (u.id === activeId ? updater(u) : u)));
  };

  const mergeSelfIntoDirectory = (directoryUsers: User[], selfUser: User | null): User[] => {
    if (!selfUser) return directoryUsers;
    const hasSelf = directoryUsers.some((u) => u.id === selfUser.id);
    const merged = directoryUsers.map((u) =>
      u.id === selfUser.id
        ? {
            ...u,
            email: selfUser.email || u.email,
            role: selfUser.role,
            status: selfUser.status,
            partnerId: selfUser.partnerId ?? u.partnerId,
            relationshipStartDate: selfUser.relationshipStartDate ?? u.relationshipStartDate,
            locationSettings: selfUser.locationSettings ?? u.locationSettings,
            privacySettings: selfUser.privacySettings ?? u.privacySettings,
          }
        : u
    );
    return hasSelf ? merged : [...merged, selfUser];
  };

  const clearAuthUserState = () => {
    setSupabaseUser(null);
    if (useSupabaseState) {
      setUsers([]);
      setInvitations([]);
      setLocationAuditLog([]);
      setDeviceSessions([]);
    } else {
      setUsers(saved?.users || INITIAL_USERS);
      setInvitations(saved?.invitations || INITIAL_INVITATIONS);
      setLocationAuditLog(saved?.locationAuditLog || INITIAL_LOCATION_AUDIT_LOG);
      setDeviceSessions(saved?.deviceSessions || INITIAL_DEVICE_SESSIONS);
    }
  };

  const fetchDirectoryUsers = async (selfUser: User | null): Promise<User[]> => {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) return [];

    try {
      const [{ data: directory, error }, { data: sharedLocations }] = await Promise.all([
        supabase
          .from('circle_directory')
          .select('id, name, avatar_bg, bio, created_at')
          .order('created_at', { ascending: true }),
        supabase.from('shared_locations').select('id, location_settings'),
      ]);

      if (error) {
        console.warn('[AuthContext] Could not refresh safe circle directory:', error.message);
        return [];
      }

      const sharedLocationById = new Map(
        (sharedLocations || []).map((row) => [row.id, row.location_settings])
      );
      const safeUsers = (directory || []).map((row) =>
        mapProfileToUser({
          ...row,
          email: '',
          role: 'member',
          status: 'active',
          location_settings: sharedLocationById.get(row.id) || {
            enabled: false,
            audience: 'off',
            duration: 'always',
          },
        })
      );
      return mergeSelfIntoDirectory(safeUsers, selfUser);
    } catch (err) {
      console.warn('[AuthContext] Circle directory refresh failed:', err);
      return [];
    }
  };

  const refreshCircleDirectory = async (): Promise<void> => {
    const mergedUsers = await fetchDirectoryUsers(supabaseUserRef.current);
    if (mergedUsers.length > 0) {
      setUsers(mergedUsers);
    }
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
              setSupabaseUser(mapProfileToUser(profile));
              setAuthMode('supabase');
              void refreshCircleDirectory();
            }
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
          if (event === 'SIGNED_IN') clearAuthUserState();
          setSupabaseUser(mapProfileToUser(profile));
          setAuthMode('supabase');
          if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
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
      if (dirUsers.length > 0 && currentUser.role !== 'admin') {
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

  // Sync admin directory & invitations when role is admin
  const refreshAdminData = async () => {
    if (authMode !== 'supabase') return;
    const [membersRes, invitesRes] = await Promise.all([
      AdminService.fetchCircleMembers(),
      AdminService.fetchInvitations(),
    ]);
    if (!membersRes.error && membersRes.users.length > 0) {
      setUsers(mergeSelfIntoDirectory(membersRes.users, supabaseUserRef.current));
    }
    if (!invitesRes.error) {
      setInvitations(invitesRes.invitations);
    }
  };

  useEffect(() => {
    if (authMode !== 'supabase' || currentUser?.role !== 'admin' || isTestEnv) return;
    void refreshAdminData();
  }, [authMode, currentUser?.role]);

  const supabaseSignIn = async (email: string, password: string) => {
    const res = await AuthService.signIn(email, password);
    if (!res.error && res.user) {
      clearAuthUserState();
      setSupabaseUser(res.user);
      setAuthMode('supabase');
      void refreshCircleDirectory();
    }
    return { error: res.error };
  };

  const supabaseSignUp = async (
    email: string,
    password: string,
    name: string,
    inviteCode?: string
  ) => {
    const res = await AuthService.signUp(email, password, name, inviteCode);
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

  const verifyInvitationCode = async (code: string, email?: string) => {
    return await AuthService.verifyInvitationCode(code, email);
  };

  const supabaseSignOut = async () => {
    await AuthService.signOut();
    clearAuthUserState();
  };

  const supabaseResetPassword = async (email: string) => {
    return await AuthService.resetPassword(email);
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

  const createInvitationCode = async (email: string) => {
    if (authMode === 'supabase' && currentUser) {
      const res = await AdminService.createInvitation(email, currentUser.id);
      if (!res.error && res.invitation) {
        setInvitations((prev) => [res.invitation!, ...prev]);
      }
      return res;
    }

    const newInv: Invitation = {
      id: `inv-${Date.now()}`,
      email: email.trim(),
      invitedBy: `${currentUser?.name || 'Admin'} (${currentUser?.email || ''})`,
      status: 'pending',
      createdAt: new Date().toLocaleString(),
      code: `PRIV-${Math.floor(1000 + Math.random() * 9000)}-${email.substring(0, 3).toUpperCase()}`,
      expiresAt: 'In 48 hours',
    };
    setInvitations((prev) => [newInv, ...prev]);
    return { invitation: newInv, error: null };
  };

  const toggleSuspendMember = async (userId: string) => {
    const targetUser = users.find((u) => u.id === userId);
    const newStatus: UserStatus = targetUser?.status === 'active' ? 'suspended' : 'active';

    if (authMode === 'supabase') {
      const res = await AdminService.toggleUserSuspension(userId, newStatus);
      if (res.success) {
        setUsers((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u))
        );
      }
      return res;
    }

    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u))
    );
    return { success: true, error: null };
  };

  const removeMember = (userId: string) => {
    setUsers((prev) => prev.filter((u) => u.id !== userId));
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
        invitations,
        locationAuditLog,
        deviceSessions,
        privacySettings,
        isAuthChecking,
        authMode,
        isCloudOnly: useSupabaseState,
        currentUserId,
        setAuthMode,
        supabaseSignIn,
        supabaseSignUp,
        supabaseSignInWithOAuth,
        verifyInvitationCode,
        supabaseSignOut,
        supabaseResetPassword,
        login,
        logout,
        refreshCircleDirectory,
        refreshAdminData,
        approveInvitation,
        rejectInvitation,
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
