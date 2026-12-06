import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { VISEMES, VISEME_TO_ARKIT, type LipSync } from './lipsync';

export type AvatarState = 'sleeping' | 'idle' | 'listening' | 'thinking' | 'speaking';

export interface AvatarControls {
  state: AvatarState;
  /** Dove guarda, da -1 a 1 (x verso destra, y verso l'alto). */
  look: { x: number; y: number };
  /** Sorriso extra temporaneo (saluto, conferma). */
  smile: number;
  lipsync: LipSync | null;
}

interface Props {
  controls: React.MutableRefObject<AvatarControls>;
  modelUrl?: string;
  onLoaded?: (ok: boolean) => void;
}

const DEFAULT_MODEL = '/avatar/facecap.glb';
const LIP_SHAPES = [...new Set(Object.values(VISEME_TO_ARKIT).flatMap((m) => Object.keys(m)))].filter(
  (k) => !k.startsWith('mouthSmile') && !k.startsWith('mouthPress'),
);

export default function HoloAvatar({ controls, modelUrl, onLoaded }: Props) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
    const key = new THREE.DirectionalLight(0x9be7ff, 1.4);
    key.position.set(1, 1.5, 2);
    const rim = new THREE.DirectionalLight(0x3b82f6, 2.2);
    rim.position.set(-2, 0.5, -1.5);
    scene.add(key, rim, new THREE.AmbientLight(0x406080, 0.6));

    const time = { value: 0 };
    const pivot = new THREE.Group();
    scene.add(pivot);

    let face: THREE.Mesh | null = null;
    let eyes: THREE.Object3D[] = [];
    let dict: Record<string, number> = {};
    let disposed = false;

    const ktx2 = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(renderer);
    const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
    loader.load(
      modelUrl || DEFAULT_MODEL,
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene;
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) {
            if (m.morphTargetDictionary && ('jawOpen' in m.morphTargetDictionary || 'viseme_aa' in m.morphTargetDictionary)) {
              face = m;
              dict = m.morphTargetDictionary;
            }
            hologram(m, time);
          }
        });
        eyes = ['eyeLeft', 'eyeRight'].map((n) => root.getObjectByName(n)).filter(Boolean) as THREE.Object3D[];
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        root.position.sub(center);
        pivot.add(root);
        const dist = (size.y / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * 0.72;
        camera.position.set(0, size.y * 0.06, dist);
        camera.lookAt(0, 0, 0);
        onLoaded?.(true);
      },
      undefined,
      () => onLoaded?.(false),
    );

    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    const cur: Record<string, number> = {};
    const set = (name: string, target: number, speed = 0.2) => {
      if (!face || !(name in dict)) return;
      const v = (cur[name] ?? 0) + (target - (cur[name] ?? 0)) * speed;
      cur[name] = v;
      face.morphTargetInfluences![dict[name]] = v;
    };
    let nextBlink = performance.now() + 2000;
    let blinkUntil = 0;
    let yaw = 0;
    let pitch = 0;
    let raf = 0;
    const clock = new THREE.Clock();

    const loop = () => {
      raf = requestAnimationFrame(loop);
      const t = clock.getElapsedTime();
      time.value = t;
      const now = performance.now();
      const c = controls.current;
      const lip = c.state === 'speaking' && c.lipsync ? c.lipsync.update() : null;
      const talk = lip?.level ?? 0;

      // Sguardo e testa
      const idleX = Math.sin(t * 0.37) * 0.08 + Math.sin(t * 1.13) * 0.03;
      const idleY = Math.sin(t * 0.29) * 0.05;
      const lx = THREE.MathUtils.clamp(c.look.x + idleX, -1, 1);
      const ly = THREE.MathUtils.clamp(c.look.y + idleY, -1, 1);
      const nod = c.state === 'speaking' ? Math.sin(t * 7) * 0.025 * talk : 0;
      const tilt = c.state === 'listening' ? 0.06 : c.state === 'thinking' ? -0.05 : 0;
      yaw += (lx * 0.45 - yaw) * 0.06;
      pitch += (-ly * 0.22 + nod - pitch) * 0.08;
      pivot.rotation.set(pitch, yaw, tilt * 0.6 + Math.sin(t * 0.5) * 0.015);
      pivot.position.y = Math.sin(t * 1.2) * 0.004;
      for (const e of eyes) e.rotation.set(-ly * 0.25, lx * 0.35, 0);
      set('eyeLookOut_L', Math.max(0, lx) * 0.6);
      set('eyeLookIn_R', Math.max(0, lx) * 0.6);
      set('eyeLookIn_L', Math.max(0, -lx) * 0.6);
      set('eyeLookOut_R', Math.max(0, -lx) * 0.6);
      set('eyeLookUp_L', Math.max(0, ly) * 0.5);
      set('eyeLookUp_R', Math.max(0, ly) * 0.5);
      set('eyeLookDown_L', Math.max(0, -ly) * 0.5);
      set('eyeLookDown_R', Math.max(0, -ly) * 0.5);

      // Battito ciglia naturale
      if (now > nextBlink) {
        blinkUntil = now + 130;
        nextBlink = now + 1800 + Math.random() * 4200;
        if (Math.random() < 0.15) nextBlink = now + 260;
      }
      const sleeping = c.state === 'sleeping';
      const blink = now < blinkUntil ? 1 : sleeping ? 0.55 : 0;
      set('eyeBlink_L', blink, 0.55);
      set('eyeBlink_R', blink, 0.55);

      // Espressioni
      const smile = Math.min(1, c.smile + (c.state === 'idle' ? 0.18 : c.state === 'speaking' ? 0.22 + talk * 0.1 : c.state === 'listening' ? 0.12 : 0.05));
      set('mouthSmile_L', smile, 0.08);
      set('mouthSmile_R', smile * 0.95, 0.08);
      set('cheekSquint_L', smile * 0.35, 0.08);
      set('cheekSquint_R', smile * 0.35, 0.08);
      set('mouthDimple_L', smile * 0.3, 0.08);
      set('mouthDimple_R', smile * 0.3, 0.08);
      set('browInnerUp', c.state === 'listening' ? 0.35 : c.state === 'speaking' ? talk * 0.35 : 0.05, 0.1);
      set('browOuterUp_L', c.state === 'listening' ? 0.2 : talk * 0.2, 0.1);
      set('browOuterUp_R', c.state === 'listening' ? 0.2 : talk * 0.2, 0.1);
      set('browDown_L', c.state === 'thinking' ? 0.3 : 0, 0.08);
      set('browDown_R', c.state === 'thinking' ? 0.25 : 0, 0.08);
      set('eyeWide_L', c.state === 'listening' ? 0.15 : 0, 0.1);
      set('eyeWide_R', c.state === 'listening' ? 0.15 : 0, 0.1);
      set('mouthPress_L', c.state === 'thinking' ? 0.35 : 0, 0.1);
      set('mouthPress_R', c.state === 'thinking' ? 0.35 : 0, 0.1);

      // Labbra sincronizzate con la voce
      if (lip?.hasVisemes && 'viseme_aa' in dict) {
        // Modello con visemi Oculus (es. avatar TalkingHead): li usa direttamente
        for (const v of VISEMES) set(v, lip.visemes[v] ?? 0, 0.6);
      } else if (lip?.hasVisemes) {
        const target: Record<string, number> = {};
        for (const v of VISEMES) {
          const w = lip.visemes[v] ?? 0;
          if (!w) continue;
          for (const [k, x] of Object.entries(VISEME_TO_ARKIT[v])) target[k] = Math.min(1, (target[k] ?? 0) + x * w);
        }
        for (const k of LIP_SHAPES) set(k, target[k] ?? 0, 0.5);
      } else {
        for (const v of VISEMES) set(v, 0, 0.3);
        set('jawOpen', lip ? lip.jaw * 0.55 : 0, 0.5);
        set('mouthFunnel', lip ? lip.round * 0.7 : 0, 0.4);
        set('mouthPucker', lip ? lip.round * 0.4 : 0, 0.4);
        set('mouthStretch_L', lip ? lip.wide * 0.4 : 0, 0.4);
        set('mouthStretch_R', lip ? lip.wide * 0.4 : 0, 0.4);
        set('mouthLowerDown_L', lip ? lip.jaw * 0.35 : 0, 0.4);
        set('mouthLowerDown_R', lip ? lip.jaw * 0.35 : 0, 0.4);
        set('mouthUpperUp_L', lip ? lip.wide * 0.25 : 0, 0.4);
        set('mouthUpperUp_R', lip ? lip.wide * 0.25 : 0, 0.4);
        set('mouthClose', lip && lip.level < 0.05 ? 0.1 : 0, 0.3);
      }

      renderer.render(scene, camera);
    };
    loop();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      ktx2.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [controls, modelUrl, onLoaded]);

  return <div ref={host} className="holo-canvas" />;
}

/** Effetto ologramma: bordo luminoso (Fresnel), linee di scansione e leggera trasparenza. */
function hologram(mesh: THREE.Mesh, time: { value: number }) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const mat of mats as THREE.MeshStandardMaterial[]) {
    mat.transparent = true;
    mat.opacity = 0.94;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform float uTime;\nvoid main() {')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float fres = pow(1.0 - clamp(abs(dot(normalize(normal), vec3(0.0, 0.0, 1.0))), 0.0, 1.0), 2.2);
          totalEmissiveRadiance += vec3(0.25, 0.85, 1.0) * fres * 1.4;`,
        )
        .replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          float scan = 0.9 + 0.1 * sin(gl_FragCoord.y * 1.4 - uTime * 8.0);
          float sweep = smoothstep(0.0, 0.04, abs(fract(gl_FragCoord.y * 0.002 - uTime * 0.15) - 0.5));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * vec3(0.75, 1.0, 1.1), 0.35) * scan + (1.0 - sweep) * vec3(0.04, 0.16, 0.2);`,
        );
    };
    mat.needsUpdate = true;
  }
}
