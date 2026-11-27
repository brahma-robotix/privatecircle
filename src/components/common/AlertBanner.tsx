import React from 'react';
import { useAuth } from '../../context/AppContext';

export const AlertBanner: React.FC = () => {
  const { authMode } = useAuth();

  if (authMode === 'supabase') {
    return null;
  }

  return (
    <div className="alert-banner" role="status">
      <div className="alert-banner-content">
        <span className="alert-icon">🔒</span>
        <span className="alert-text">
          <strong>Prototype Mode:</strong> PrivateCircle is running locally with mock data and browser local storage. No cloud database or external sync.
        </span>
      </div>
    </div>
  );
};
