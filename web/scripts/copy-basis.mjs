import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const candidates = ['node_modules/three', '../node_modules/three'].map((p) => path.resolve(p, 'examples/jsm/libs/basis'));
const src = candidates.find((p) => existsSync(p));
if (!src) throw new Error('three/examples/jsm/libs/basis non trovato: esegui npm install');
const dest = path.resolve('public/basis');
if (!existsSync(dest)) mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
