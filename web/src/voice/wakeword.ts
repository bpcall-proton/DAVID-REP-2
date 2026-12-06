/**
 * Parola di attivazione ("David") con il riconoscimento vocale del browser.
 * Per la produzione si consiglia Picovoice Porcupine (riconoscimento sul dispositivo, nessun audio inviato fuori).
 */
type Rec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: any) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: any) => void) | null;
};

const Recognition: (new () => Rec) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export const wakeWordSupported = Boolean(Recognition);

const variants = (word: string) => {
  const w = word.toLowerCase().trim();
  const extra = w === 'david' ? ['davide', 'deivid', 'devid', 'dejvid', 'daivid'] : [];
  return [w, ...extra];
};

export class WakeWord {
  private rec: Rec | null = null;
  private active = false;
  private cooldown = 0;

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
        this.onWake(rest);
      }
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.active = false;
    };
    rec.onend = () => {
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

  stop() {
    this.active = false;
    this.rec?.stop();
    this.rec = null;
  }
}
