import { api } from '../lib/api';
import { LipSync } from '../avatar/lipsync';

export type VoiceStatus = 'off' | 'connecting' | 'ready' | 'listening' | 'thinking' | 'speaking';

export interface VoiceEvents {
  status: (s: VoiceStatus) => void;
  transcript: (role: 'user' | 'assistant', text: string, final: boolean) => void;
  panel: (panel: string) => void;
  toolDone: (name: string) => void;
  error: (message: string) => void;
  minutes: (left: number) => void;
}

/** Conversazione vocale diretta con GPT Realtime via WebRTC (latenza minima: voce-a-voce). */
export class RealtimeVoice {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private audio = new Audio();
  private ctx: AudioContext | null = null;
  private sessionId = '';
  private beat = 0;
  private idleTimer = 0;
  private assistantText = '';
  /** Token consumati dall'ultimo battito: il server li usa per misurare il costo reale. */
  private usage: Record<string, number> = {};
  lipsync: LipSync | null = null;
  status: VoiceStatus = 'off';

  constructor(
    private on: VoiceEvents,
    private idleSeconds = 25,
  ) {
    this.audio.autoplay = true;
  }

  private setStatus(s: VoiceStatus) {
    this.status = s;
    this.on.status(s);
    if (s === 'ready') this.armIdle();
    else window.clearTimeout(this.idleTimer);
  }

  private armIdle() {
    window.clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.disconnect(), this.idleSeconds * 1000);
  }

  get connected() {
    return this.status !== 'off' && this.status !== 'connecting';
  }

  async connect(firstText?: string) {
    if (this.status !== 'off') {
      if (firstText) this.sendText(firstText);
      return;
    }
    this.setStatus('connecting');
    try {
      const s = await api<{ clientSecret: string; model: string; sessionId: string; minutesLeft: number }>('/realtime/session', { body: {} });
      this.sessionId = s.sessionId;
      this.on.minutes(s.minutesLeft);
      const pc = new RTCPeerConnection();
      this.pc = pc;
      this.ctx = new AudioContext();
      pc.ontrack = (e) => {
        this.audio.srcObject = e.streams[0];
        const src = this.ctx!.createMediaStreamSource(e.streams[0]);
        this.lipsync = new LipSync(this.ctx!, src);
        this.lipsync.enableVisemes().catch(() => {
          /* browser senza AudioWorklet: resta l'analisi a bande */
        });
      };
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      pc.addTrack(this.mic.getAudioTracks()[0], this.mic);
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onmessage = (m) => this.handle(JSON.parse(m.data));
      dc.onopen = () => {
        this.setStatus('ready');
        if (firstText) this.sendText(firstText);
      };
      await pc.setLocalDescription(await pc.createOffer());
      const r = await fetch(`https://api.openai.com/v1/realtime/calls?model=${encodeURIComponent(s.model)}`, {
        method: 'POST',
        body: pc.localDescription!.sdp,
        headers: { Authorization: `Bearer ${s.clientSecret}`, 'Content-Type': 'application/sdp' },
      });
      if (!r.ok) throw new Error(`Connessione voce rifiutata (${r.status})`);
      await pc.setRemoteDescription({ type: 'answer', sdp: await r.text() });
      pc.onconnectionstatechange = () => ['failed', 'closed', 'disconnected'].includes(pc.connectionState) && this.disconnect();
      this.beat = window.setInterval(() => this.heartbeat(false), 30000);
    } catch (e) {
      this.on.error((e as Error).message);
      this.disconnect();
    }
  }

  private async heartbeat(end: boolean) {
    if (!this.sessionId) return;
    try {
      const usage = this.usage;
      this.usage = {};
      const r = await api<{ minutesLeft: number; stop: boolean }>('/realtime/heartbeat', { body: { sessionId: this.sessionId, end, usage } });
      this.on.minutes(r.minutesLeft);
      if (r.stop && !end) {
        this.on.error('Minuti esauriti: rinnova dalla Pagina Servizio.');
        this.disconnect();
      }
    } catch {
      /* rete assente: riprova al prossimo battito */
    }
  }

  private send(o: unknown) {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(o));
  }

  sendText(text: string) {
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    this.send({ type: 'response.create' });
    this.on.transcript('user', text, true);
  }

  /** Interrompe la risposta in corso (l'utente vuole parlare). */
  interrupt() {
    this.send({ type: 'response.cancel' });
    this.send({ type: 'output_audio_buffer.clear' });
  }

  private async handle(ev: any) {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started':
        this.setStatus('listening');
        break;
      case 'input_audio_buffer.speech_stopped':
      case 'response.created':
        this.setStatus('thinking');
        break;
      case 'output_audio_buffer.started':
        this.setStatus('speaking');
        break;
      case 'output_audio_buffer.stopped':
        this.setStatus('ready');
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (ev.transcript) this.on.transcript('user', ev.transcript.trim(), true);
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        this.assistantText += ev.delta ?? '';
        this.on.transcript('assistant', this.assistantText, false);
        break;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        this.on.transcript('assistant', ev.transcript ?? this.assistantText, true);
        this.assistantText = '';
        break;
      case 'response.done': {
        this.countUsage(ev.response?.usage);
        const calls = (ev.response?.output ?? []).filter((o: any) => o.type === 'function_call');
        if (!calls.length) {
          if (this.status === 'thinking') this.setStatus('ready');
          break;
        }
        await Promise.all(calls.map((c: any) => this.runTool(c)));
        this.send({ type: 'response.create' });
        break;
      }
      case 'error':
        if (ev.error?.message) this.on.error(ev.error.message);
        break;
    }
  }

  private countUsage(u: any) {
    if (!u) return;
    const i = u.input_token_details ?? {};
    const o = u.output_token_details ?? {};
    const ct = i.cached_tokens_details?.text_tokens ?? 0;
    const ca = i.cached_tokens_details?.audio_tokens ?? 0;
    const add = (k: string, n: number) => (this.usage[k] = (this.usage[k] ?? 0) + Math.max(0, Math.round(n || 0)));
    add('text_in', (i.text_tokens ?? 0) - ct);
    add('text_cached', ct);
    add('audio_in', (i.audio_tokens ?? 0) - ca);
    add('audio_cached', ca);
    add('text_out', o.text_tokens ?? 0);
    add('audio_out', o.audio_tokens ?? 0);
  }

  private async runTool(call: { call_id: string; name: string; arguments: string }) {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.arguments || '{}');
    } catch {
      /* argomenti non validi */
    }
    let output: unknown;
    if (call.name === 'open_panel') {
      this.on.panel(String(args.panel ?? 'nessuno'));
      output = { ok: true };
    } else {
      try {
        output = (await api<{ output: unknown }>('/tools/call', { body: { name: call.name, args } })).output;
      } catch (e) {
        output = { error: (e as Error).message };
      }
    }
    this.on.toolDone(call.name);
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(output) } });
  }

  disconnect() {
    window.clearInterval(this.beat);
    window.clearTimeout(this.idleTimer);
    if (this.sessionId) void this.heartbeat(true);
    this.sessionId = '';
    this.dc?.close();
    this.pc?.close();
    this.mic?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    this.pc = this.dc = this.mic = this.ctx = this.lipsync = null;
    this.audio.srcObject = null;
    if (this.status !== 'off') this.setStatus('off');
  }
}
