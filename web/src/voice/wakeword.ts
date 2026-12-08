/**
 * Parola di attivazione ("Sofia") con il riconoscimento vocale del browser.
 * Fino alla parola di attivazione non si apre nessuna sessione GPT Realtime: nessun minuto né credito consumato.
 * Per la produzione si consiglia Picovoice Porcupine (riconoscimento sul dispositivo, nessun audio inviato fuori).
 */
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition as NativeSpeech } from '@capacitor-community/speech-recognition';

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

/** Nell'app Android la WebView non ha il riconoscimento del browser: si usa quello del telefono. */
const native = Capacitor.isNativePlatform();

export const wakeWordSupported = native || Boolean(Recognition);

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

  /** Testo dopo la parola di attivazione, oppure null se non c'è. */
  private match(text: string): string | null {
    const t = text.toLowerCase();
    const hit = variants(this.word).find((w) => new RegExp(`(^|\\s)${w}([\\s,.!?]|$)`).test(t));
    if (!hit) return null;
    return t.slice(t.indexOf(hit) + hit.length).replace(/^[\s,.!?]+/, '').trim();
  }

  start() {
    if (this.active) return;
    if (native) return void this.startNative();
    if (!Recognition) return;
    this.active = true;
    const rec = new Recognition();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e: any) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const rest = this.match(e.results[i][0].transcript);
        if (rest === null || !e.results[i].isFinal || Date.now() < this.cooldown) continue;
        this.cooldown = Date.now() + 2500;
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

  /** Ascolto a frasi con il riconoscitore del telefono: ogni frase finita si controlla e si riparte. */
  private async startNative() {
    this.active = true;
    try {
      const perm = await NativeSpeech.requestPermissions();
      if (perm.speechRecognition !== 'granted' || !(await NativeSpeech.available()).available) {
        this.active = false;
        return;
      }
    } catch {
      this.active = false;
      return;
    }
    while (this.active) {
      let heard: string[] = [];
      try {
        heard = (await NativeSpeech.start({ language: this.lang, maxResults: 3, partialResults: false, popup: false })).matches ?? [];
      } catch {
        /* silenzio o nessuna parola riconosciuta: si riascolta */
      }
      if (!this.active) break;
      const rest = heard.map((h) => this.match(h)).find((r) => r !== null);
      if (rest != null) {
        this.active = false;
        await NativeSpeech.stop().catch(() => undefined);
        this.onWake(rest);
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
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
    if (native) void NativeSpeech.stop().catch(() => undefined);
    document.removeEventListener('pointerdown', this.retryOnTap);
    this.rec?.abort();
    this.rec = null;
  }
}
