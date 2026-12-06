# David — assistente personale e segretaria telefonica AI

Web app + app Android/iOS (Capacitor) con avatar olografico 3D, parola di attivazione «David» e voce GPT Realtime (OpenAI).

## Avvio rapido

```bash
nvm use          # Node 24
npm install
cp .env.example .env   # compila almeno APP_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, OPENAI_API_KEY
npm run dev      # server :8787, web :5173
```

Produzione: `npm run build && npm start` (il server serve anche il frontend da `web/dist`).

## Struttura

| Cartella | Contenuto |
| --- | --- |
| `server/` | Fastify + SQLite: auth, piani/minuti/crediti, admin, impostazioni cifrate, token Realtime, strumenti AI, telefonia, webhook, scheduler |
| `web/` | React + Three.js: avatar olografico, voce WebRTC, wake word, Servizio, Impostazioni, Admin |
| `web/android/` | progetto nativo Capacitor (`npm run cap:sync -w web`, poi Android Studio) |

## Voce e velocità

- **Web/app:** il browser parla direttamente con GPT Realtime via WebRTC (client secret effimero emesso da `/api/realtime/session`). Voce: `REALTIME_VOICE` o ID voce personalizzata in Impostazioni.
- **Strumenti** (agenda, email, WhatsApp, ricerca, memoria) eseguiti dal server via `/api/tools/call`.
- **Modalità Pro:** GPT Realtime resta la voce; i compiti lunghi vanno in coda al tuo LLM (endpoint compatibile OpenAI) o Codex, senza bloccare la conversazione.
- **Telefono in arrivo:** trunk SIP → `sip:<OPENAI_PROJECT_ID>@sip.api.openai.com`, webhook OpenAI → `/api/webhooks/openai`.
- **Telefono in uscita:** Twilio (credenziali per utente in Impostazioni).

## Webhook

| Servizio | URL |
| --- | --- |
| Stripe | `/api/webhooks/stripe` |
| OpenAI Realtime SIP | `/api/webhooks/openai` |
| WhatsApp Cloud API | `/api/webhooks/whatsapp` |

## Avatar

Modello predefinito `web/public/avatar/facecap.glb` (52 blendshape ARKit, esempio Three.js). Per un volto fotorealistico personalizzato carica un GLB con blendshape ARKit (es. Avaturn, Ready Player Me, MetaHuman esportato) e indica l'URL in Impostazioni.

## Wake word

La versione web usa il riconoscimento vocale del browser (Chrome/Edge/Safari). Per la produzione su app è consigliato Picovoice Porcupine con la parola personalizzata «David» (riconoscimento sul dispositivo).

## Test

```bash
npm test
npm run lint
```
