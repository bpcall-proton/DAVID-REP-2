import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { num } from './lib/api';
import { AssistantProvider } from './assistant/AssistantContext';
import Login from './pages/Login';
import Assistant from './pages/Assistant';
import Calendar from './pages/Calendar';
import Appointments from './pages/Appointments';
import WhatsApp from './pages/WhatsApp';
import Mail from './pages/Mail';
import Contacts from './pages/Contacts';
import Service from './pages/Service';
import Settings from './pages/Settings';
import Admin from './pages/Admin';

export default function App() {
  const { me, loading, logout } = useAuth();
  const { pathname } = useLocation();
  if (loading) return <div className="splash">David</div>;
  const low = Boolean(me) && me!.subscription.minutes_left <= (me!.lowMinutes ?? 5);
  if (!me)
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    );
  return (
    <AssistantProvider>
      <div className={`shell ${pathname === '/' ? 'shell-home' : 'shell-work'}`}>
        <header className="topbar">
          <div className="brand">
            <span className="brand-dot" /> {me.profile.assistantName}
          </div>
          <nav>
            <NavLink to="/" end>
              Assistente
            </NavLink>
            <NavLink to="/agenda">Agenda</NavLink>
            <NavLink to="/appuntamenti">Appuntamenti</NavLink>
            <NavLink to="/mail">Mail</NavLink>
            <NavLink to="/whatsapp">WhatsApp</NavLink>
            <NavLink to="/contatti">Contatti</NavLink>
            <NavLink to="/servizio">Servizio</NavLink>
            <NavLink to="/impostazioni">Impostazioni</NavLink>
            {me.user.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
          </nav>
          <div className="topbar-right">
            <NavLink to="/servizio" className={`pill ${low ? 'pill-warn' : ''}`}>
              {num(me.subscription.minutes_left, 1)} min
            </NavLink>
            <button className="btn-ghost" onClick={logout}>
              Esci
            </button>
          </div>
        </header>
        <main>
          {low && pathname !== '/servizio' && (
            <div className="alert low-banner">
              {me.subscription.minutes_left <= 0
                ? 'I tuoi minuti sono finiti: Sofia non può rispondere né telefonare finché non ricarichi.'
                : `I tuoi crediti stanno per finire: hai ancora ${num(me.subscription.minutes_left, 1)} minuti.`}{' '}
              <NavLink to="/servizio">Ricarica ora</NavLink>
            </div>
          )}
          <Routes>
            <Route path="/" element={<Assistant />} />
            <Route path="/agenda" element={<Calendar />} />
            <Route path="/appuntamenti" element={<Appointments />} />
            <Route path="/mail" element={<Mail />} />
            <Route path="/whatsapp" element={<WhatsApp />} />
            <Route path="/contatti" element={<Contacts />} />
            <Route path="/servizio" element={<Service />} />
            <Route path="/impostazioni" element={<Settings />} />
            {me.user.role === 'admin' && <Route path="/admin/*" element={<Admin />} />}
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </main>
      </div>
    </AssistantProvider>
  );
}
