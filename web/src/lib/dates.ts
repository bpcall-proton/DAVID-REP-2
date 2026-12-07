export const DAY = 86400000;
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
/** Settimana che inizia di lunedì. */
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
export const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
export const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const fromLocal = (date: string, time = '00:00') => new Date(`${date}T${time}`);
export const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('it-IT', o).format(d);
export const WEEKDAYS = ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];

/** Colori degli eventi (stessi ID di Google Calendar). */
export const COLORS: Record<string, string> = {
  '': '#5ee6ff',
  '1': '#7986cb',
  '2': '#33b679',
  '3': '#8e24aa',
  '4': '#e67c73',
  '5': '#f6bf26',
  '6': '#f4511e',
  '7': '#039be5',
  '8': '#9e9e9e',
  '9': '#3f51b5',
  '10': '#0b8043',
  '11': '#d50000',
};
export const colorOf = (c?: string | null) => COLORS[c ?? ''] ?? COLORS[''];
