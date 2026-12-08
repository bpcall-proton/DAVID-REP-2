# David — assistente personale e segretaria telefonica AI

Il programma si chiama **David**; l'assistente al suo interno è **Sofia** (voce e persona femminile).

Web app + app Android/iOS (Capacitor) con avatar olografico 3D, parola di attivazione «Sofia» e voce GPT Realtime (OpenAI).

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
| `web/android/` | progetto nativo Capacitor (`npm run cap:sync -w web`, poi `./gradlew assembleDebug` con JDK 21) |
| `desktop/` | app Windows (Electron): `cd desktop && npm install && npm run dist:win` → `release/David-<versione>-portable.exe` |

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

Due stili, scelti in Impostazioni → «Avatar»:

- **Ritratto olografico** (predefinito): ritratto NEXORA/BpCall in `web/public/avatar/ologramma/` con pose della bocca, testa che segue lo sguardo, anelli, scanline ed equalizzatore.
- **Viso 3D**: `web/public/avatar/facecap.glb` (52 blendshape ARKit, esempio Three.js — verificare la licenza prima della vendita) oppure un GLB personale (URL in Impostazioni) con blendshape ARKit o visemi Oculus (`viseme_aa`…, gli stessi degli avatar TalkingHead).

Labiale: [HeadAudio](https://github.com/met4citizen/HeadAudio) (MIT, `web/public/vendor/headaudio/`) riconosce i visemi direttamente dall'audio GPT Realtime nel browser, senza server. Se l'AudioWorklet non è disponibile si usa l'analisi a bande di frequenza.

## Wake word

La versione web usa il riconoscimento vocale del browser (Chrome/Edge/Safari). Per la produzione su app è consigliato Picovoice Porcupine con la parola personalizzata «Sofia» (riconoscimento sul dispositivo).

## Test

```bash
npm test
npm run lint
```

## Sofia: attivazione, memoria e consigli

- Finché non dici «Sofia» (o premi Parla) non si apre nessuna sessione GPT Realtime: nessun minuto né credito consumato. Dopo 25 secondi di silenzio la sessione si chiude e Sofia torna in attesa della parola.
- A fine conversazione personale Sofia estrae preferenze, abitudini, usi e persone importanti del titolare e li salva in memoria (Impostazioni → Memoria). Le telefonate con i clienti non vengono mai usate per imparare.
- La memoria entra nelle istruzioni di ogni nuova conversazione personale, insieme ad al massimo 3 consigli preparati da Sofia (ultimi 7 giorni).
- Entrambe le funzioni si spengono in Impostazioni → Automazioni.

## Backup su Google Drive del cliente

Ogni cliente collega il suo Google Drive da Impostazioni → Google Drive (backup). David salva nella cartella «David - Backup» un file JSON con appuntamenti, memoria di Sofia, telefonate, messaggi WhatsApp, compiti e impostazioni (senza chiavi né password). Il backup è automatico una volta al giorno (spegnibile in Automazioni) o manuale con «Backup ora»; restano gli ultimi 14 e ognuno si può ripristinare.

- Usa lo stesso client OAuth di Google Calendar: su Google Cloud abilita anche la Google Drive API.
- Permesso richiesto: `drive.file`, cioè David vede solo i file che crea lui.
- Account, piani, consumi e pagamenti restano sul server: dopo una perdita del database il cliente si registra di nuovo, ricollega Drive e ripristina.

## App Android e Windows

Al primo avvio le app chiedono l'indirizzo del server David (es. `https://david.tuodominio.it`). Il server deve essere pubblicato su un indirizzo pubblico in HTTPS.


## Pubblicazione su Vercel (multi-service)

`vercel.json` definisce due servizi nello stesso progetto:
- `web` (Vite, cartella `web/`) per tutte le pagine;
- `api` (Fastify, cartella `server/`, avviato da `src/index.ts`) per tutto ciò che inizia con `/api`.

Frontend e backend sono sullo stesso dominio, quindi non serve `VITE_API_URL`.

1. Su vercel.com importa il repository `bpcall-proton/david-assistente` (cartella principale, senza impostare un framework).
2. In Settings → Environment Variables inserisci le variabili di `.env.example`. Obbligatorie: `APP_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `PUBLIC_URL` (l'indirizzo Vercel), `OPENAI_API_KEY`, `CRON_SECRET`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_WEB_CONFIG_JSON`.
3. Per promemoria, sincronizzazioni e compiti in background, fai chiamare `GET /api/cron` ogni 5 minuti con l'intestazione `Authorization: Bearer <CRON_SECRET>`: con Vercel Cron (piano Pro) o con un servizio esterno.

Limiti da conoscere:
- **Database:** su Vercel solo `/tmp` è scrivibile e non è persistente, quindi serve Firestore (`FIREBASE_SERVICE_ACCOUNT_JSON`). Senza, David usa SQLite in `/tmp`: utenti e dati si perdono, va bene solo per una demo.

### Firebase (dati e accesso con Google)
1. Firestore in modalità produzione: il browser non legge mai Firestore, scrive solo il server con il service account.
2. Authentication → Metodo di accesso → **Google** attivo; Authentication → Impostazioni → **Domini autorizzati**: aggiungi il dominio Vercel.
3. Test sull'emulatore: `npm run test:firestore -w server` (richiede Java e `firebase-tools`).
- **Telefonate:** una funzione Vercel dura al massimo 300 s sul piano Hobby (800 s sul Pro), quindi le chiamate lunghe possono interrompersi.
