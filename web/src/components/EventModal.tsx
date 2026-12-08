import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { COLORS, addDays, fromLocal, hm, ymd } from '../lib/dates';

export interface Appt {
  id: number;
  title: string;
  starts_at: string;
  ends_at: string;
  all_day: number;
  location: string | null;
  notes: string | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  color: string | null;
  source: string;
  google_event_id: string | null;
}

/** Sul telefono la tastiera si apre solo quando si tocca un campo. */
const touch = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/** Creazione e modifica di un appuntamento (come la finestra evento di Google Calendar). */
export default function EventModal({ appt, start, onClose, onSaved }: { appt?: Appt; start?: Date; onClose: () => void; onSaved: () => void }) {
  const s0 = appt ? new Date(appt.starts_at) : start ?? new Date();
  const e0 = appt ? new Date(appt.ends_at) : new Date(s0.getTime() + 3600000);
  const allDay0 = Boolean(appt?.all_day);
  const [f, setF] = useState({
    title: appt?.title ?? '',
    allDay: allDay0,
    date: ymd(s0),
    from: hm(s0),
    endDate: ymd(allDay0 ? addDays(e0, -1) : e0),
    to: hm(e0),
    location: appt?.location ?? '',
    contact_name: appt?.contact_name ?? '',
    contact_email: appt?.contact_email ?? '',
    contact_phone: appt?.contact_phone ?? '',
    notes: appt?.notes ?? '',
    color: appt?.color ?? '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));

  const save = async (force = false) => {
    setErr('');
    const startsAt = f.allDay ? fromLocal(f.date) : fromLocal(f.date, f.from);
    const endsAt = f.allDay ? addDays(fromLocal(f.endDate), 1) : fromLocal(f.endDate, f.to);
    if (endsAt <= startsAt) return setErr('La fine deve essere dopo l’inizio.');
    const body = {
      title: f.title.trim() || '(senza titolo)',
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      all_day: f.allDay,
      location: f.location,
      contact_name: f.contact_name,
      contact_email: f.contact_email,
      contact_phone: f.contact_phone,
      notes: f.notes,
      color: f.color,
      force,
    };
    setBusy(true);
    try {
      if (appt) await api(`/appointments/${appt.id}`, { method: 'PATCH', body });
      else await api('/appointments', { body });
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !force) {
        if (confirm('In quell’orario c’è già un altro appuntamento. Salvare comunque?')) return void save(true);
      } else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!appt || !confirm('Eliminare questo appuntamento?')) return;
    await api(`/appointments/${appt.id}`, { method: 'DELETE' });
    onSaved();
    onClose();
  };

  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal card"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <button type="button" className="side-close" onClick={onClose}>
          ×
        </button>
        <input className="modal-title" autoFocus={!appt && !touch} placeholder="Aggiungi titolo" value={f.title} onChange={(e) => set('title', e.target.value)} />
        <div className="modal-row">
          <input type="date" value={f.date} onChange={(e) => setF((x) => ({ ...x, date: e.target.value, endDate: e.target.value > x.endDate ? e.target.value : x.endDate }))} />
          {!f.allDay && <input type="time" value={f.from} onChange={(e) => set('from', e.target.value)} />}
          <span className="muted">→</span>
          <input type="date" value={f.endDate} onChange={(e) => set('endDate', e.target.value)} />
          {!f.allDay && <input type="time" value={f.to} onChange={(e) => set('to', e.target.value)} />}
        </div>
        <label className="check">
          <input type="checkbox" checked={f.allDay} onChange={(e) => set('allDay', e.target.checked)} /> Tutto il giorno
        </label>
        <input placeholder="Luogo o link videochiamata" value={f.location} onChange={(e) => set('location', e.target.value)} />
        <div className="modal-row">
          <input placeholder="Cliente" value={f.contact_name} onChange={(e) => set('contact_name', e.target.value)} />
          <input placeholder="Telefono" value={f.contact_phone} onChange={(e) => set('contact_phone', e.target.value)} />
          <input placeholder="Email (promemoria)" type="email" value={f.contact_email} onChange={(e) => set('contact_email', e.target.value)} />
        </div>
        <textarea rows={3} placeholder="Descrizione" value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        <div className="colors">
          {Object.entries(COLORS).map(([id, c]) => (
            <button type="button" key={id} className={`color ${f.color === id ? 'color-on' : ''}`} style={{ background: c }} onClick={() => set('color', id)} aria-label={`Colore ${id || 'predefinito'}`} />
          ))}
        </div>
        {appt?.google_event_id && <p className="muted">Sincronizzato con Google Calendar</p>}
        {err && <div className="alert">{err}</div>}
        <div className="modal-actions">
          {appt && (
            <button type="button" className="btn-danger" onClick={remove}>
              Elimina
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn-ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn" disabled={busy}>
            Salva
          </button>
        </div>
      </form>
    </div>
  );
}
