# David — integrazione voce BPCall NOVA 5.4

> Modalità predefinita ora `VOICE_MODE=direct`: gpt-realtime-2.1 risponde subito (circa 1 s) e chiama gli strumenti; Luna (`ask_luna`) solo per i compiti complessi. NOVA resta disponibile con `VOICE_MODE=nova` (2,5–4 s per risposta).

La modalità NOVA è predefinita per il microfono dell'assistente (web, desktop Electron, app mobile dopo ricompilazione). Il sito, l'avatar, il wake word, gli strumenti, le credenziali, i database e le integrazioni originali restano in sede. Il centralino SIP/telefonico conserva il suo percorso originale: non è stato migrato al flusso NOVA.

## Vercel — Settings → Environment Variables

Impostare (oppure lasciare i nuovi valori predefiniti del codice):

```
VOICE_MODE=nova
NOVA_REALTIME_MODEL=gpt-realtime-2.1
NOVA_REASONING_MODEL=gpt-6-luna
NOVA_TRANSCRIBE_MODEL=gpt-4o-mini-transcribe
NOVA_VOICE=marin
```

Mantenere OPENAI_API_KEY, APP_SECRET, Firebase, WhatsApp, Stripe e tutte le variabili esistenti. Non pubblicare chiavi nel repository. Aggiornare il repository GitHub con i file di questo ZIP nella radice esistente, poi effettuare un nuovo deployment di frontend e backend. Per tornare alla modalità precedente: VOICE_MODE=legacy e nuovo deploy. Le impostazioni REALTIME_MODEL / LIVE_MODEL / LIVE_BACKEND_MODEL restano per il percorso precedente e per la telefonia, senza sovrascrivere i parametri NOVA. In modalità NOVA si usa NOVA_VOICE anziché la voce personalizzata del profilo; per confrontare la voce originale lasciare marin. 

## Locale
Node 24 (come il progetto originale), npm ci, npm run dev. Conservare il proprio .env e database. Non copiare .env.example sopra .env. Eseguire npm run lint, npm test, npm run build. 

## Differenze
David originale: GPT-Live 1.1 full-duplex con delega quando necessaria a Luna; fallback Realtime con semantic VAD, lingua di trascrizione fissa. NOVA: ogni trascrizione finale va al backend Luna via Chat Completions, con strumenti CRM. Il browser autorizza solo dopo la risposta del backend un response.create audio, senza generazione autonoma; server VAD 0.67, padding 420 ms, pausa 850 ms, near_field, senza lingua forzata. L'interruzione automatica è disattivata come in NOVA; resta il comando manuale di stop. Le risposte sono serializzate. Il backend controlla utente, sessione, minuti e strumenti disponibili, conserva gli ultimi 24 messaggi nella sessione e blocca richieste duplicate con lo stesso turnId. Viene mantenuto il conteggio esistente dei token vocali e backend via heartbeat; il listino dei token va verificato per il nuovo modello e i costi STT non sono misurati separatamente. Non è una copia dei database o dell'app Python NOVA. Il prompt espressivo aggiunto sia al testo sia alla resa vocale è un adattamento, non un'identità garantita del risultato audio. 

## Prova
1. Aprire David, accedere e avviare il microfono. Console browser: [David] Modalità vocale attiva: nova.
2. Provare una conversazione informale, una battuta, una richiesta seria e un cambio lingua IT/RO/RU/EN.
3. Provare lettura agenda e una prenotazione di prova; verificare risultato e apertura pannello. Non inviare comunicazioni reali durante il test.
4. Verificare consumi, latenza, interruzione manuale e trascrizioni. Se il modello STT storico non è più disponibile nel proprio account, usare un modello compatibile Realtime come gpt-transcribe (NOVA_TRANSCRIBE_MODEL) e riprovare.
5. Per confronto A/B usare VOICE_MODE=legacy, con nuovo deploy.

## Limiti del collaudo
Sintassi TypeScript controllabile offline; il build completo e i test integrati richiedono le dipendenze del progetto. Nessuna chiave reale usata, nessuna prova microfono/telefonia o invio di messaggi. Verificare in staging prima della produzione. Le chiamate di ragionamento e trascrizione aggiungono latenza/costi. Gli strumenti e le regole di conferma sono quelli originali di David, non le regole di prenotazione del CRM Python NOVA.
