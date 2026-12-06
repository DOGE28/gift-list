import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

function ProtectedRoute({ children, allowPasswordChange = false }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="loading">Loading…</div>;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Accounts still carrying the seeded must_change_password flag are pushed to
  // /change-credentials before anything else. That route is itself wrapped in
  // this component, so the guard has to be switchable -- redirecting a flagged
  // user to the page they are already on would loop forever.
  if (!allowPasswordChange && user.mustChangePassword) {
    return <Navigate to="/change-credentials" replace />;
  }

  return children;
}

export default ProtectedRoute;
