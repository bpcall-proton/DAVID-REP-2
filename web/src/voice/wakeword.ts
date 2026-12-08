/**
 * Parola di attivazione ("Sofia") con il riconoscimento vocale del browser.
 * Fino alla parola di attivazione non si apre nessuna sessione GPT Realtime: nessun minuto né credito consumato.
 * Per la produzione si consiglia Picovoice Porcupine (riconoscimento sul dispositivo, nessun audio inviato fuori).
 */
type Rec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: any) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: any) => void) | null;
};

const Recognition: (new () => Rec) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export const wakeWordSupported = Boolean(Recognition);

const variants = (word: string) => {
  const w = word.toLowerCase().trim();
  const similar: Record<string, string[]> = {
    sofia: ['sophia', 'sofya', 'sofie', 'sophie', 'soffia', 'sofìa'],
    david: ['davide', 'deivid', 'devid', 'dejvid', 'daivid'],
  };
  const extra = similar[w] ?? [];
  return [w, ...extra];
};

export class WakeWord {
  private rec: Rec | null = null;
  private active = false;
  private cooldown = 0;
  /** Risveglio in attesa che il riconoscimento rilasci il microfono (sui telefoni non si può usare in due). */
  private pending: (() => void) | null = null;
  private retryOnTap = () => this.start();

  constructor(
    private word: string,
    private onWake: (rest: string) => void,
    private lang = 'it-IT',
  ) {}

  start() {
    if (!Recognition || this.active) return;
    this.active = true;
    const rec = new Recognition();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    const words = variants(this.word);
    rec.onresult = (e: any) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text: string = e.results[i][0].transcript.toLowerCase();
        const hit = words.find((w) => new RegExp(`(^|\\s)${w}([\\s,.!?]|$)`).test(text));
        if (!hit || !e.results[i].isFinal || Date.now() < this.cooldown) continue;
        this.cooldown = Date.now() + 2500;
        const rest = text.slice(text.indexOf(hit) + hit.length).replace(/^[\s,.!?]+/, '').trim();
        this.wake(rest);
      }
    };
    rec.onerror = (e: any) => {
      if (e.error !== 'not-allowed' && e.error !== 'service-not-allowed') return;
      // Su iPhone e su alcuni Android l'ascolto parte solo dopo un tocco: riprova al prossimo tocco sullo schermo.
      this.active = false;
      this.rec = null;
      document.addEventListener('pointerdown', this.retryOnTap, { once: true });
    };
    rec.onend = () => {
      const go = this.pending;
      this.pending = null;
      if (go) return go();
      if (this.active) setTimeout(() => this.active && this.safeStart(), 250);
    };
    this.rec = rec;
    this.safeStart();
  }

  private safeStart() {
    try {
      this.rec?.start();
    } catch {
      /* già avviato */
    }
  }

  /** Ferma l'ascolto e avvia la conversazione solo quando il microfono è libero. */
  private wake(rest: string) {
    this.active = false;
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      this.onWake(rest);
    };
    this.pending = go;
    setTimeout(go, 600);
    this.rec?.abort();
  }

  stop() {
    this.active = false;
    document.removeEventListener('pointerdown', this.retryOnTap);
    this.rec?.abort();
    this.rec = null;
  }
}
