/** Analizza l'audio della voce sintetica e restituisce i valori delle forme della bocca (stile visemi). */
export class LipSync {
  private analyser: AnalyserNode;
  private data: Uint8Array<ArrayBuffer>;
  private binHz: number;
  level = 0;
  jaw = 0;
  round = 0;
  wide = 0;

  constructor(ctx: AudioContext, source: AudioNode) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.5;
    source.connect(this.analyser);
    this.data = new Uint8Array(this.analyser.frequencyBinCount);
    this.binHz = ctx.sampleRate / this.analyser.fftSize;
  }

  private band(from: number, to: number) {
    const a = Math.floor(from / this.binHz);
    const b = Math.min(this.data.length - 1, Math.ceil(to / this.binHz));
    let sum = 0;
    for (let i = a; i <= b; i++) sum += this.data[i];
    return sum / ((b - a + 1) * 255);
  }

  update() {
    this.analyser.getByteFrequencyData(this.data);
    const low = this.band(80, 500);
    const mid = this.band(500, 2000);
    const high = this.band(2000, 5000);
    const level = Math.min(1, (low * 0.5 + mid + high * 0.6) * 1.6);
    const attack = level > this.level ? 0.6 : 0.25;
    this.level += (level - this.level) * attack;
    const total = low + mid + high + 1e-4;
    this.jaw += (Math.min(1, this.level * 1.3) - this.jaw) * attack;
    this.round += (Math.min(1, (low / total) * 1.4 * this.level * 1.5) - this.round) * 0.3;
    this.wide += (Math.min(1, (high / total) * 2.2 * this.level * 1.5) - this.wide) * 0.3;
    return this;
  }
}
