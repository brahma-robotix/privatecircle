import React, { useState, useEffect } from 'react';

interface AvatarProps {
  name?: string;
  avatarBg?: string;
  avatarUrl?: string | null;
  className?: string;
  style?: React.CSSProperties;
  alt?: string;
}

/**
 * Shared circular avatar component that displays a profile picture when available
 * and gracefully falls back to the user's initial over their chosen background color.
 */
export const Avatar: React.FC<AvatarProps> = ({
  name = '',
  avatarBg = '#6366f1',
  avatarUrl,
  className = '',
  style,
  alt,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl && !imgFailed);
  const initial = (name || '?').trim().charAt(0).toUpperCase() || '?';

  return (
    <div
      className={className}
      style={{
        backgroundColor: avatarBg,
        overflow: 'hidden',
        ...style,
      }}
    >
      {showImage ? (
        <img
          src={avatarUrl as string}
          alt={alt || `${name || 'Member'} profile picture`}
          onError={() => setImgFailed(true)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
            borderRadius: 'inherit',
          }}
        />
      ) : (
        initial
      )}
    </div>
  );
};
