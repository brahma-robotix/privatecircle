import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { validateNewPasswordPair } from '../../services/authService';

/**
 * Recovery screen displayed when the user opens a Supabase password reset link
 * (`PASSWORD_RECOVERY`), enforcing password update before entering the circle.
 */
export const PasswordRecoveryScreen: React.FC = () => {
  const {
    currentUser,
    supabaseUpdatePassword,
    cancelPasswordRecovery,
  } = useApp();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const validationError = validateNewPasswordPair(newPassword, confirmPassword);
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    if (!supabaseUpdatePassword) {
      setErrorMessage('Password update is unavailable in this environment.');
      return;
    }

    setLoading(true);
    const { success, error } = await supabaseUpdatePassword(newPassword);
    setLoading(false);

    if (error || !success) {
      setErrorMessage(error || 'Failed to update password. Please try again.');
      return;
    }

    setNewPassword('');
    setConfirmPassword('');
  };

  const handleCancel = async () => {
    setNewPassword('');
    setConfirmPassword('');
    await cancelPasswordRecovery?.();
  };

  return (
    <div className="login-container">
      <div className="login-card">
        <div className="login-header">
          <div className="login-logo-circle">🔐</div>
          <h2>Set New Password</h2>
          <p className="login-subtitle">
            {currentUser?.email
              ? `Choose a new password for ${currentUser.email}.`
              : 'Choose a new password for your PrivateCircle account.'}
          </p>
        </div>

        {errorMessage && (
          <div className="error-alert" role="alert" style={{ marginBottom: '1.25rem' }}>
            <span>⚠️ {errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="login-form">
          <div className="form-group">
            <label htmlFor="recovery-new-password">New Password (min. 6 characters)</label>
            <div className="password-input-wrapper">
              <input
                id="recovery-new-password"
                name="newPassword"
                type={showPassword ? 'text' : 'password'}
                className="text-input"
                placeholder="Enter a new strong password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={6}
                disabled={loading}
                autoComplete="new-password"
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowPassword(!showPassword)}
                tabIndex={-1}
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? '🙈' : '👁️'}
              </button>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="recovery-confirm-password">Confirm New Password</label>
            <div className="password-input-wrapper">
              <input
                id="recovery-confirm-password"
                name="confirmNewPassword"
                type={showPassword ? 'text' : 'password'}
                className="text-input"
                placeholder="Re-enter your new password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={6}
                disabled={loading}
                autoComplete="new-password"
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowPassword(!showPassword)}
                tabIndex={-1}
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? '🙈' : '👁️'}
              </button>
            </div>
            {confirmPassword.length > 0 && (
              <span
                style={{
                  fontSize: '0.75rem',
                  color: newPassword === confirmPassword ? '#10b981' : '#ef4444',
                  marginTop: '4px',
                  display: 'block',
                }}
              >
                {newPassword === confirmPassword ? '✓ Passwords match' : '⚠️ Passwords do not match'}
              </span>
            )}
          </div>

          <button
            type="submit"
            className="btn-primary btn-block"
            disabled={loading}
          >
            {loading ? 'Updating Password...' : 'Save New Password & Continue'}
          </button>

          <button
            type="button"
            className="btn-secondary btn-block"
            onClick={handleCancel}
            disabled={loading}
            style={{ marginTop: '0.75rem' }}
          >
            Cancel &amp; Sign Out
          </button>
        </form>
      </div>
    </div>
  );
};
