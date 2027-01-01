import { CircleIcon } from '../common/CircleIcon';
import React from 'react';
import { useApp } from '../../context/AppContext';
import { ViewType } from '../../types';
import { Avatar } from '../common/Avatar';

interface NavItem {
  id: ViewType;
  label: string;
  badge?: number;
  adminOnly?: boolean;
}

export const SidebarDock: React.FC = () => {
  const {
    currentView,
    setCurrentView,
    currentUser,
    unreadNotificationsCount,
    setIsNotificationsModalOpen,
  } = useApp();

  if (!currentUser) return null;

  const isAdmin = currentUser.role === 'admin' && currentUser.status === 'active';

  const navItems: NavItem[] = [
    { id: 'home', label: 'Home' },
    { id: 'chat', label: 'Chats' },
    { id: 'groups', label: 'Groups' },
    { id: 'relationship', label: 'Couple' },
    { id: 'memories', label: 'Memories' },
    { id: 'calendar', label: 'Calendar' },
    { id: 'calls', label: 'Calls' },
    { id: 'location', label: 'Distance' },
    { id: 'privacy', label: 'Privacy' },
    { id: 'settings', label: 'Settings' },
    { id: 'admin', label: 'Admin Settings', adminOnly: true },
  ];

  return (
    <aside className="sidebar-dock" aria-label="Main Navigation">
      {/* Brand Logo */}
      <div className="dock-brand">
        <button
          className="dock-logo-btn"
          onClick={() => setCurrentView('home')}
          title="PrivateCircle Home"
        >
          <span className="pc-mark" aria-hidden="true" />
        </button>
      </div>

      {/* Navigation Icons */}
      <nav className="dock-nav-list">
        {navItems.map((item) => {
          if (item.adminOnly && !isAdmin) return null;
          const isActive = currentView === item.id;

          return (
            <button
              key={item.id}
              className={`dock-nav-btn ${isActive ? 'active' : ''}`}
              onClick={() => setCurrentView(item.id)}
              title={item.label}
              aria-label={item.label}
            >
              <CircleIcon name={item.id} size={21}/>
              <span className="dock-nav-label">
                {item.id === 'admin' ? 'Admin' : item.label}
              </span>
              {item.badge !== undefined && item.badge > 0 && (
                <span className="dock-badge-dot" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer / Notifications & Profile */}
      <div className="dock-footer">
        <button
          className="dock-notif-btn"
          onClick={() => setIsNotificationsModalOpen(true)}
          title="Notifications"
          aria-label="Open notifications"
        >
          <CircleIcon name="bell"/>
          {unreadNotificationsCount > 0 && (
            <span className="dock-notif-badge">{unreadNotificationsCount}</span>
          )}
        </button>

        <button
          className="dock-user-btn"
          onClick={() => setCurrentView('settings')}
          title={`Signed in as ${currentUser.name}`}
        >
          <Avatar
            name={currentUser.name}
            avatarBg={currentUser.avatarBg}
            avatarUrl={currentUser.avatarUrl}
            className="dock-avatar"
          />
          <span className="dock-user-status-dot" />
        </button>
      </div>
    </aside>
  );
};
