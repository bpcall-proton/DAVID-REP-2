import { Capacitor } from '@capacitor/core';
import { SpeechRecognition as NativeSpeech } from '@capacitor-community/speech-recognition';

/** Al primo avvio sul dispositivo chiede il microfono una volta sola: app e browser poi ricordano il permesso. */
export async function askMicOnce() {
  if (localStorage.getItem('david_mic') === 'ok') return;
  try {
    if (Capacitor.isNativePlatform()) {
      if (
        (await NativeSpeech.requestPermissions()).speechRecognition !==
        'granted'
      )
        return;
    } else {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
    }
    localStorage.setItem('david_mic', 'ok');
  } catch {
    /* permesso negato: si richiede alla prossima apertura */
  }
}
