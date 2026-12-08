import { getFirestore, type Firestore, type Query as FQuery } from 'firebase-admin/firestore';
import { config } from '../config.js';
import { firebaseApp } from '../services/firebase.js';
import { inRange, keyOf, type Row, type Store, type Table } from './index.js';

const docId = (key: string | number) => encodeURIComponent(String(key));

export function firestoreStore(fs: Firestore = getFirestore(firebaseApp())): Store {
  try {
    fs.settings({ ignoreUndefinedProperties: true, preferRest: !process.env.FIRESTORE_EMULATOR_HOST });
  } catch {
    /* impostazioni già applicate */
  }
  const col = (t: string) => fs.collection(`${config.firebase.prefix}${t}`);
  const ref = (t: Table, key: string | number) => col(t).doc(docId(key));

  return {
    kind: 'firestore',
    async insert(t, row) {
      const counter = col('_counters').doc(t);
      const id = await fs.runTransaction(async (tx) => {
        const n = ((await tx.get(counter)).get('n') as number | undefined) ?? 0;
        tx.set(counter, { n: n + 1 });
        return n + 1;
      });
      const { id: _ignored, ...data } = row;
      await ref(t, id).set({ ...data, id });
      return id;
    },
    async put(t, key, row) {
      await ref(t, key).set({ ...row, [keyOf(t)]: key }, { merge: true });
    },
    async get(t, key) {
      const s = await ref(t, key).get();
      return s.exists ? (s.data() as Row) : undefined;
    },
    async query(t, q) {
      let fq: FQuery = col(t);
      const where = Object.entries(q.where ?? {});
      for (const [k, v] of where) fq = fq.where(k, '==', v);
      // Un intervallo insieme a uguaglianze richiederebbe un indice composto: in quel caso si filtra in memoria
      const r = q.range;
      const pushRange = r && !where.length;
      if (r && pushRange) {
        if (r.gt !== undefined) fq = fq.where(r.field, '>', r.gt);
        if (r.gte !== undefined) fq = fq.where(r.field, '>=', r.gte);
        if (r.lt !== undefined) fq = fq.where(r.field, '<', r.lt);
        if (r.lte !== undefined) fq = fq.where(r.field, '<=', r.lte);
      }
      const rows = (await fq.get()).docs.map((d) => d.data() as Row);
      return pushRange ? rows : rows.filter((x) => inRange(x, r));
    },
    async update(t, key, patch) {
      const { [keyOf(t)]: _k, ...data } = patch;
      if (!Object.keys(data).length) return;
      // Con il client REST un update su un documento assente resta in attesa: prima si controlla che esista
      const r = ref(t, key);
      if ((await r.get()).exists) await r.update(data);
    },
    async remove(t, key) {
      await ref(t, key).delete();
    },
    async removeWhere(t, where) {
      let fq: FQuery = col(t);
      for (const [k, v] of Object.entries(where)) fq = fq.where(k, '==', v);
      const docs = (await fq.get()).docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = fs.batch();
        for (const d of docs.slice(i, i + 400)) batch.delete(d.ref);
        await batch.commit();
      }
      return docs.length;
    },
    async adjust(t, key, deltas, min) {
      const r = ref(t, key);
      await fs.runTransaction(async (tx) => {
        const s = await tx.get(r);
        if (!s.exists) return;
        const next: Row = {};
        for (const [f, d] of Object.entries(deltas)) {
          const v = Number(s.get(f) ?? 0) + d;
          next[f] = min === undefined ? v : Math.max(min, v);
        }
        tx.update(r, next);
      });
    },
    async claim(key, ttlMs) {
      const r = col('kv').doc(docId(`claim:${key}`));
      const exp = ttlMs ? Date.now() + ttlMs : null;
      return fs.runTransaction(async (tx) => {
        const s = await tx.get(r);
        const cur = s.exists ? (s.get('expires_at') as number | null) : 0;
        if (s.exists && (!cur || cur >= Date.now())) return false;
        tx.set(r, { key: `claim:${key}`, value: '1', expires_at: exp });
        return true;
      });
    },
    async close() {
      await fs.terminate();
    },
  };
}
