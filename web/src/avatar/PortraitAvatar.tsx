import { useEffect, useRef } from 'react';
import type { AvatarControls } from './HoloAvatar';
import type { Viseme } from './lipsync';

const BASE = '/avatar/ologramma/';
const IMG_W = 540;
const IMG_H = 660;
/** Riquadro della bocca nel ritratto (pixel dell'immagine originale). */
const MOUTH = { x: 216, y: 341, w: 124, h: 83 };
const POSES = ['rest', 'small', 'wide', 'open', 'round', 'closed'] as const;
type Pose = (typeof POSES)[number];

const VISEME_POSE: Record<Viseme, Pose> = {
  viseme_aa: 'open', viseme_E: 'wide', viseme_I: 'wide', viseme_O: 'round', viseme_U: 'round',
  viseme_PP: 'closed', viseme_FF: 'closed', viseme_SS: 'small', viseme_TH: 'small', viseme_DD: 'small',
  viseme_kk: 'small', viseme_nn: 'small', viseme_RR: 'round', viseme_CH: 'round', viseme_sil: 'rest',
};

const HUE = { sleeping: 200, idle: 190, listening: 166, thinking: 278, speaking: 190 } as const;

/** Ritratto olografico 2D (da NEXORA): pose della bocca guidate dai visemi, testa e sguardo animati. */
export default function PortraitAvatar({ controls, onLoaded }: { controls: React.MutableRefObject<AvatarControls>; onLoaded?: (ok: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = canvas.current!;
    const g = cv.getContext('2d')!;
    const load = (src: string) =>
      new Promise<HTMLImageElement>((ok, ko) => {
        const im = new Image();
        im.onload = () => ok(im);
        im.onerror = ko;
        im.src = src;
      });
    let portrait: HTMLImageElement | null = null;
    const lips: Partial<Record<Pose, HTMLImageElement>> = {};
    let disposed = false;
    Promise.all([load(`${BASE}portrait.jpg`), ...POSES.map((p) => load(`${BASE}lip-${p}.png`))])
      .then(([p, ...ls]) => {
        if (disposed) return;
        portrait = p;
        POSES.forEach((n, i) => (lips[n] = ls[i]));
        onLoaded?.(true);
      })
      .catch(() => onLoaded?.(false));

    const resize = () => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      const w = Math.round(cv.clientWidth * dpr) || 1;
      const h = Math.round(cv.clientHeight * dpr) || 1;
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    resize();

    let pose: Pose = 'rest';
    let prevPose: Pose = 'rest';
    let mix = 1;
    let turn = 0;
    let lift = 0;
    let level = 0;
    let raf = 0;
    const t0 = performance.now();

    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!portrait) return;
      const t = (performance.now() - t0) / 1000;
      const c = controls.current;
      const W = cv.width;
      const H = cv.height;
      const talk = c.state === 'speaking';
      const lip = talk && c.lipsync ? c.lipsync.update() : null;
      level += ((lip?.level ?? 0) - level) * 0.25;

      // Scelta della forma della bocca
      let want: Pose = 'rest';
      if (lip?.hasVisemes) {
        const top = Object.entries(lip.visemes).sort((a, b) => b[1] - a[1])[0] as [Viseme, number] | undefined;
        if (top && top[1] > 0.12) want = VISEME_POSE[top[0]];
      } else if (lip) {
        want = lip.jaw < 0.08 ? 'rest' : lip.round > 0.35 ? 'round' : lip.wide > 0.35 ? 'wide' : lip.jaw > 0.45 ? 'open' : 'small';
      }
      if (want !== pose) {
        prevPose = pose;
        pose = want;
        mix = 0;
      }
      mix = Math.min(1, mix + 0.22);

      // Testa: segue lo sguardo, annuisce mentre ascolta, respira
      turn += (c.look.x * 0.6 + Math.sin(t * 0.75) * 0.12 - turn) * 0.05;
      lift += (c.look.y * 0.5 - lift) * 0.05;
      const nod =
        c.state === 'listening' ? Math.sin(t * 1.9) * 4 : c.state === 'thinking' ? Math.sin(t * 0.9) * 2.4 : talk ? Math.sin(t * 6) * level * 3 : Math.sin(t * 0.75) * 1.4;
      const breathe = Math.sin(t * 1.3) * 1.8;

      const s = Math.max(W / IMG_W, H / IMG_H) * 1.06;
      const dw = IMG_W * s;
      const dh = IMG_H * s;
      const dx = (W - dw) / 2;
      const dy = (H - dh) / 2;

      g.clearRect(0, 0, W, H);
      g.save();
      g.globalAlpha = c.state === 'sleeping' ? 0.75 : 1;
      g.translate(W / 2 + turn * W * 0.012, H / 2 + nod - lift * H * 0.008);
      g.rotate(turn * 0.018);
      g.translate(-W / 2, -H / 2);
      g.drawImage(portrait, dx, dy, dw, dh);
      const lipAt = (name: Pose, alpha: number) => {
        const im = lips[name];
        if (!im || name === 'rest') return;
        g.globalAlpha = alpha;
        g.drawImage(im, dx + MOUTH.x * s, dy + MOUTH.y * s, MOUTH.w * s, MOUTH.h * s);
      };
      lipAt(prevPose, 1 - mix);
      lipAt(pose, mix);
      g.restore();

      // Effetti olografici
      const hue = HUE[c.state];
      g.save();
      g.strokeStyle = `hsla(${hue},95%,62%,${0.17 + level * 0.12})`;
      g.lineWidth = Math.max(2, W * 0.0035);
      for (let i = 0; i < 3; i++) {
        const a = -0.2 + i * 0.7 + t * (i % 2 ? -0.22 : 0.16);
        g.beginPath();
        g.arc(W / 2, H * 0.42, Math.min(W, H) * (0.22 + i * 0.05), a, a + 1.6);
        g.stroke();
      }
      g.restore();
      const glow = g.createRadialGradient(W * 0.5, H * 0.44, Math.min(W, H) * 0.06, W * 0.5, H * 0.47, Math.max(W, H) * 0.55);
      glow.addColorStop(0, `hsla(${hue},95%,60%,${0.06 + level * 0.11})`);
      glow.addColorStop(0.5, 'rgba(0,0,0,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, W, H);
      const scanY = (t * 85) % H;
      const sg = g.createLinearGradient(0, scanY - 18, 0, scanY + 18);
      sg.addColorStop(0, 'transparent');
      sg.addColorStop(0.5, 'rgba(120,255,255,.12)');
      sg.addColorStop(1, 'transparent');
      g.fillStyle = sg;
      g.fillRect(0, scanY - 18, W, 36);
      g.fillStyle = `hsla(${hue},95%,72%,0.86)`;
      const baseY = H * 0.95 + breathe;
      for (let i = 0; i < 34; i++) {
        const bh = 3 + level * H * 0.024 * Math.abs(Math.sin(i * 0.56 + t * 10));
        g.fillRect(W * 0.34 + i * ((W * 0.32) / 34), baseY - bh / 2, Math.max(2, W * 0.004), bh);
      }
    };
    loop();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [controls, onLoaded]);

  return <canvas ref={canvas} className="holo-canvas portrait-canvas" />;
}
