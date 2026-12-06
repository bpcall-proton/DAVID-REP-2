import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { num } from './lib/api';
import Login from './pages/Login';
import Assistant from './pages/Assistant';
import Service from './pages/Service';
import Settings from './pages/Settings';
import Admin from './pages/Admin';

export default function App() {
  const { me, loading, logout } = useAuth();
  if (loading) return <div className="splash">David</div>;
  if (!me)
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    );
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" /> {me.profile.assistantName}
        </div>
        <nav>
          <NavLink to="/" end>
            Assistente
          </NavLink>
          <NavLink to="/servizio">Servizio</NavLink>
          <NavLink to="/impostazioni">Impostazioni</NavLink>
          {me.user.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
        </nav>
        <div className="topbar-right">
          <NavLink to="/servizio" className={`pill ${me.subscription.minutes_left <= 5 ? 'pill-warn' : ''}`}>
            {num(me.subscription.minutes_left, 1)} min
          </NavLink>
          <button className="btn-ghost" onClick={logout}>
            Esci
          </button>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Assistant />} />
          <Route path="/servizio" element={<Service />} />
          <Route path="/impostazioni" element={<Settings />} />
          {me.user.role === 'admin' && <Route path="/admin/*" element={<Admin />} />}
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}
