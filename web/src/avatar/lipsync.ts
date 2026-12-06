/** Visemi Oculus prodotti da HeadAudio. */
export const VISEMES = [
  'viseme_aa', 'viseme_E', 'viseme_I', 'viseme_O', 'viseme_U', 'viseme_PP', 'viseme_SS', 'viseme_TH',
  'viseme_DD', 'viseme_FF', 'viseme_kk', 'viseme_nn', 'viseme_RR', 'viseme_CH', 'viseme_sil',
] as const;
export type Viseme = (typeof VISEMES)[number];

const HEADAUDIO = '/vendor/headaudio/';

interface HeadAudioNode extends AudioNode {
  onvalue: ((key: Viseme, value: number) => void) | null;
  loadModel(url: string): Promise<void>;
  update(dtMs: number): void;
}

/**
 * Analizza la voce sintetica e restituisce le forme della bocca.
 * Parte subito con un'analisi a bande di frequenza; appena HeadAudio (MIT, nel browser)
 * è caricato, passa ai visemi veri riconosciuti dall'audio.
 */
export class LipSync {
  private analyser: AnalyserNode;
  private data: Uint8Array<ArrayBuffer>;
  private binHz: number;
  private node: HeadAudioNode | null = null;
  private last = performance.now();
  level = 0;
  jaw = 0;
  round = 0;
  wide = 0;
  /** Valori 0–1 dei visemi; vuoto finché HeadAudio non è attivo. */
  visemes: Partial<Record<Viseme, number>> = {};

  constructor(private ctx: AudioContext, private source: AudioNode) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.5;
    source.connect(this.analyser);
    this.data = new Uint8Array(this.analyser.frequencyBinCount);
    this.binHz = ctx.sampleRate / this.analyser.fftSize;
  }

  get hasVisemes() {
    return this.node !== null;
  }

  async enableVisemes() {
    if (this.node || typeof AudioWorkletNode === 'undefined') return;
    await this.ctx.audioWorklet.addModule(`${HEADAUDIO}headworklet.min.mjs`);
    const mod = await import(/* @vite-ignore */ `${HEADAUDIO}headaudio.min.mjs`);
    const node: HeadAudioNode = new mod.HeadAudio(this.ctx, { visemeMinMs: 85 });
    await node.loadModel(`${HEADAUDIO}model-en-mixed.bin`);
    node.onvalue = (key, value) => {
      this.visemes[key] = value;
    };
    this.source.connect(node);
    this.node = node;
  }

  private band(from: number, to: number) {
    const a = Math.floor(from / this.binHz);
    const b = Math.min(this.data.length - 1, Math.ceil(to / this.binHz));
    let sum = 0;
    for (let i = a; i <= b; i++) sum += this.data[i];
    return sum / ((b - a + 1) * 255);
  }

  update() {
    const now = performance.now();
    this.node?.update(now - this.last);
    this.last = now;
    this.analyser.getByteFrequencyData(this.data);
    const low = this.band(80, 500);
    const mid = this.band(500, 2000);
    const high = this.band(2000, 5000);
    const level = Math.min(1, (low * 0.5 + mid + high * 0.6) * 1.6);
    const attack = level > this.level ? 0.6 : 0.25;
    this.level += (level - this.level) * attack;
    if (this.node) {
      const v = (k: Viseme) => this.visemes[k] ?? 0;
      this.jaw = Math.min(1, v('viseme_aa') + v('viseme_O') * 0.7 + v('viseme_E') * 0.5 + v('viseme_I') * 0.35 + v('viseme_kk') * 0.4 + v('viseme_DD') * 0.35 + v('viseme_RR') * 0.3);
      this.round = Math.min(1, v('viseme_O') + v('viseme_U') + v('viseme_CH') * 0.5);
      this.wide = Math.min(1, v('viseme_E') + v('viseme_I') + v('viseme_SS') * 0.6);
      return this;
    }
    const total = low + mid + high + 1e-4;
    this.jaw += (Math.min(1, this.level * 1.3) - this.jaw) * attack;
    this.round += (Math.min(1, (low / total) * 1.4 * this.level * 1.5) - this.round) * 0.3;
    this.wide += (Math.min(1, (high / total) * 2.2 * this.level * 1.5) - this.wide) * 0.3;
    return this;
  }
}

/** Traduzione visemi Oculus → blendshape ARKit (per modelli come FaceCap senza visemi). */
export const VISEME_TO_ARKIT: Record<Viseme, Record<string, number>> = {
  viseme_aa: { jawOpen: 0.6, mouthLowerDown_L: 0.3, mouthLowerDown_R: 0.3 },
  viseme_E: { jawOpen: 0.3, mouthStretch_L: 0.45, mouthStretch_R: 0.45, mouthSmile_L: 0.15, mouthSmile_R: 0.15 },
  viseme_I: { jawOpen: 0.18, mouthStretch_L: 0.55, mouthStretch_R: 0.55, mouthSmile_L: 0.25, mouthSmile_R: 0.25 },
  viseme_O: { jawOpen: 0.4, mouthFunnel: 0.7 },
  viseme_U: { jawOpen: 0.15, mouthPucker: 0.8, mouthFunnel: 0.35 },
  viseme_PP: { mouthClose: 0.5, mouthPress_L: 0.5, mouthPress_R: 0.5 },
  viseme_SS: { jawOpen: 0.08, mouthStretch_L: 0.35, mouthStretch_R: 0.35 },
  viseme_TH: { jawOpen: 0.15, tongueOut: 0.3 },
  viseme_DD: { jawOpen: 0.2, mouthUpperUp_L: 0.2, mouthUpperUp_R: 0.2 },
  viseme_FF: { mouthRollLower: 0.6, mouthUpperUp_L: 0.3, mouthUpperUp_R: 0.3 },
  viseme_kk: { jawOpen: 0.25, mouthStretch_L: 0.2, mouthStretch_R: 0.2 },
  viseme_nn: { jawOpen: 0.12, mouthClose: 0.1 },
  viseme_RR: { jawOpen: 0.2, mouthFunnel: 0.3, mouthPucker: 0.2 },
  viseme_CH: { jawOpen: 0.2, mouthFunnel: 0.4, mouthShrugUpper: 0.2 },
  viseme_sil: {},
};
