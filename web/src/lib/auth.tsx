import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, getToken, setToken } from './api';

export interface Me {
  user: { id: number; email: string; name: string; role: 'user' | 'admin' };
  subscription: { plan_id: string | null; minutes_left: number; credits_left: number; renews_at: string | null; status: string };
  lowMinutes: number;
  profile: { assistantName: string; wakeWord: string; ownerName: string; avatarUrl: string; avatarStyle: 'ologramma' | '3d' };
  engineMode: 'veloce' | 'pro';
}

const Ctx = createContext<{ me: Me | null; loading: boolean; refresh: () => Promise<void>; logout: () => void; login: (t: string) => Promise<void> }>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    if (!getToken()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      setMe(await api<Me>('/me'));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const login = async (t: string) => {
    setToken(t);
    await refresh();
  };
  const logout = () => {
    setToken(null);
    setMe(null);
  };
  return <Ctx.Provider value={{ me, loading, refresh, logout, login }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
