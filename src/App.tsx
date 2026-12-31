import { useCallback, useEffect, useState } from 'react';
import { PublicSite } from './components/PublicSite';
import { AuthPage } from './components/AuthPage';
import { AiAssistantWidget } from './components/AiAssistantWidget';
import { ToastBanner } from './components/ui';
import { StudentDashboard } from './components/dashboards/StudentDashboard';
import { TeacherDashboard } from './components/dashboards/TeacherDashboard';
import { ParentDashboard } from './components/dashboards/ParentDashboard';
import { SchoolAdminDashboard } from './components/dashboards/SchoolAdminDashboard';
import { GlobalAdminDashboard } from './components/dashboards/GlobalAdminDashboard';
import { api, setAuthToken } from './lib/api';
import { ThemeProvider } from './lib/theme';
import type { UserProfile } from './types';

type View = 'public' | 'auth' | 'dashboard';
type PortalMode = 'standard' | 'global_admin';
type ToastState = { type: 'success' | 'error' | 'info'; text: string } | null;

function readInitialRoute(): { view: View; authMode: 'login' | 'register'; portalMode: PortalMode } {
  const path = typeof window !== 'undefined' ? window.location.pathname.toLowerCase() : '/';
  if (path === '/admin-portal') {
    return { view: 'auth', authMode: 'login', portalMode: 'global_admin' };
  }
  if (path === '/register' || path === '/signup') {
    return { view: 'auth', authMode: 'register', portalMode: 'standard' };
  }
  if (path === '/login' || path === '/signin') {
    return { view: 'auth', authMode: 'login', portalMode: 'standard' };
  }
  return { view: 'public', authMode: 'login', portalMode: 'standard' };
}

function pushPath(path: string) {
  if (typeof window !== 'undefined' && window.location.pathname !== path) {
    window.history.pushState({}, '', path);
  }
}

export default function App() {
  const initial = readInitialRoute();
  const [view, setView] = useState<View>(initial.view);
  const [authMode, setAuthMode] = useState<'login' | 'register'>(initial.authMode);
  const [portalMode, setPortalMode] = useState<PortalMode>(initial.portalMode);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [activeModule, setActiveModule] = useState<string>('overview');
  const [toast, setToast] = useState<ToastState>(null);

  const showToast = useCallback((type: 'success' | 'error' | 'info', text: string) => {
    setToast({ type, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onPop = () => {
      if (user) return;
      const next = readInitialRoute();
      setPortalMode(next.portalMode);
      setAuthMode(next.authMode);
      setView(next.view);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [user]);

  const handleOpenLogin = useCallback((mode: 'login' | 'register' = 'login', nextPortal: PortalMode = 'standard') => {
    setPortalMode(nextPortal);
    setAuthMode(mode);
    setView('auth');
    pushPath(nextPortal === 'global_admin' ? '/admin-portal' : mode === 'register' ? '/register' : '/login');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const handleBackHome = useCallback(() => {
    setPortalMode('standard');
    setView('public');
    pushPath('/');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const handleAuthenticated = useCallback(
    (nextUser: UserProfile, token: string) => {
      setAuthToken(token);
      setUser(nextUser);
      setActiveModule('overview');
      setView('dashboard');
      pushPath(nextUser.role === 'global_admin' ? '/admin-portal' : '/dashboard');
      showToast('success', `Welcome back, ${nextUser.full_name}.`);
      window.scrollTo({ top: 0, behavior: 'auto' });
    },
    [showToast]
  );

  const handleLogout = useCallback(async () => {
    const wasGlobal = user?.role === 'global_admin';
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // Session may already be expired or invalidated on server
    } finally {
      setAuthToken(null);
      setUser(null);
      setActiveModule('overview');
      setPortalMode(wasGlobal ? 'global_admin' : 'standard');
      setAuthMode('login');
      setView('auth');
      pushPath(wasGlobal ? '/admin-portal' : '/login');
      showToast('info', 'You have been signed out securely.');
    }
  }, [showToast, user?.role]);

  const renderDashboard = () => {
    if (!user) return null;
    const props = {
      user,
      onLogout: handleLogout,
      onModuleChange: setActiveModule,
      onToast: showToast,
    };
    switch (user.role) {
      case 'student':
        return <StudentDashboard {...props} />;
      case 'teacher':
        return <TeacherDashboard {...props} />;
      case 'parent':
        return <ParentDashboard {...props} />;
      case 'school_admin':
        return <SchoolAdminDashboard {...props} />;
      case 'global_admin':
        return <GlobalAdminDashboard {...props} />;
      default:
        return null;
    }
  };

  return (
    <ThemeProvider>
      {view === 'public' && (
        <PublicSite onOpenLogin={handleOpenLogin} onShowToast={showToast} />
      )}

      {view === 'auth' && (
        <AuthPage
          initialMode={authMode}
          portalMode={portalMode}
          onBackHome={handleBackHome}
          onAuthenticated={handleAuthenticated}
        />
      )}

      {view === 'dashboard' && user && (
        <>
          {renderDashboard()}
          <AiAssistantWidget
            role={user.role}
            activeModule={activeModule}
            onToast={showToast}
          />
        </>
      )}

      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
    </ThemeProvider>
  );
}
