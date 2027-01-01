import { useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { ViewType } from '../../types';
import { CircleIcon } from '../common/CircleIcon';

const tabs = [['home','Home'],['chat','Chats'],['groups','Friends'],['memories','Memories']] as const;
const extra = [['relationship','Couple'],['calendar','Calendar'],['calls','Calls'],
  ['location','Distance'],['privacy','Privacy'],['settings','Settings'],['admin','Admin']] as const;

export function MobileBottomNav() {
  const { currentView, setCurrentView, currentUser, setIsMobileSidebarOpen, logout } = useApp();
  const more = useRef<HTMLDialogElement>(null);
  if (!currentUser) return null;
  const admin = currentUser.role === 'admin' && currentUser.status === 'active';
  function go(id: ViewType) {
    more.current?.close();
    setIsMobileSidebarOpen(id === 'chat');
    setCurrentView(id);
  }
  const inMore = extra.some(([id]) => currentView === id);
  return <>
    <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
      {tabs.map(([id, label]) => (
        <button key={id} className="mobile-nav-item" aria-current={currentView === id ? 'page' : undefined}
          onClick={() => go(id)}>
          <CircleIcon name={id} size={22}/>{label}
        </button>
      ))}
      <button className="mobile-nav-item" aria-current={inMore ? 'page' : undefined}
        onClick={() => more.current?.showModal()} aria-haspopup="dialog">
        <CircleIcon name="more" size={22}/>More
      </button>
    </nav>
    <dialog ref={more} className="pc-more" aria-label="More options" onClick={e => {
      if (e.target === e.currentTarget) more.current?.close();
    }}>
      <div>
        <div className="pc-section"><h3>More</h3><button onClick={() => more.current?.close()}>Close</button></div>
        {extra.map(([id,label]) => (id !== 'admin' || admin) && (
          <button key={id} onClick={() => go(id)}><CircleIcon name={id}/>{label}</button>
        ))}
        <button onClick={() => { more.current?.close(); logout(); }}>Sign out</button>
      </div>
    </dialog>
  </>;
}
