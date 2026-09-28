// Zachycení zvuku v prohlížeči: mikrofon + zvuk systému (Teams) přes sdílení obrazovky.

const RECORDER_OPTIONS = { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 64000 };
const TIMESLICE_MS = 120;

function recorderOptions() {
  if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(RECORDER_OPTIONS.mimeType)) {
    return RECORDER_OPTIONS;
  }
  return {};
}

/**
 * AudioSource pro Soniox SDK nad existujícím MediaStreamem.
 * Na rozdíl od MicrophoneSource nezastavuje stopy streamu – ty vlastní aplikace.
 */
export class StreamSource {
  constructor(stream) {
    this.stream = stream;
    this.recorder = null;
    this.handlers = null;
    // Čas (Date.now()), kterému odpovídá start_ms = 0 v aktuální Soniox session.
    this.startedAt = 0;
  }

  async start(handlers) {
    this.handlers = handlers;
    this.#createRecorder();
  }

  #createRecorder() {
    const recorder = new MediaRecorder(this.stream, recorderOptions());
    recorder.addEventListener('dataavailable', (event) => {
      if (recorder !== this.recorder || event.data.size === 0) return;
      event.data.arrayBuffer().then(
        (buffer) => this.handlers?.onData(buffer),
        (err) => this.handlers?.onError(err instanceof Error ? err : new Error(String(err))),
      );
    });
    recorder.addEventListener('error', (event) => {
      this.handlers?.onError(new Error(event.error?.message || 'Chyba nahrávání zvuku'));
    });
    this.recorder = recorder;
    this.startedAt = Date.now();
    recorder.start(TIMESLICE_MS);
  }

  stop() {
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  pause() {
    if (this.recorder?.state === 'recording') this.recorder.pause();
  }

  resume() {
    if (this.recorder?.state === 'paused') this.recorder.resume();
  }

  // Soniox SDK volá po znovupřipojení: nová session potřebuje nový WebM kontejner.
  restart() {
    if (!this.handlers) return;
    this.stop();
    this.#createRecorder();
  }
}

export class CaptureError extends Error {}

export async function getMicrophoneStream() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (err) {
    if (err?.name === 'NotAllowedError') {
      throw new CaptureError('Přístup k mikrofonu byl zamítnut. Povolte ho v adresním řádku prohlížeče (ikona zámku).');
    }
    if (err?.name === 'NotFoundError') throw new CaptureError('Nenašel jsem žádný mikrofon.');
    throw new CaptureError(`Mikrofon nelze použít: ${err?.message ?? err}`);
  }
}

/**
 * Zvuk systému: Chrome/Edge na Windows ho umí sdílet jen se sdílením celé obrazovky
 * (zaškrtávátko „Sdílet také zvuk systému“). Obraz hned zahodíme.
 */
export async function getSystemAudioStream() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new CaptureError('Tento prohlížeč neumí sdílet zvuk systému. Použijte Microsoft Edge nebo Google Chrome.');
  }
  let display;
  try {
    display = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'include',
    });
  } catch (err) {
    if (err?.name === 'NotAllowedError') throw new CaptureError('Sdílení bylo zrušeno.');
    throw new CaptureError(`Sdílení zvuku se nepodařilo: ${err?.message ?? err}`);
  }

  const audioTracks = display.getAudioTracks();
  display.getVideoTracks().forEach((t) => t.stop());
  if (audioTracks.length === 0) {
    throw new CaptureError(
      'Nesdílí se žádný zvuk. V dialogu zvolte „Celá obrazovka“ a zapněte „Sdílet také zvuk systému“.',
    );
  }
  return new MediaStream(audioTracks);
}

/**
 * Smíchá více streamů do jednoho (režim bez sluchátek a záložní nahrávka).
 */
export function mixStreams(context, streams) {
  const destination = context.createMediaStreamDestination();
  for (const stream of streams) {
    context.createMediaStreamSource(stream).connect(destination);
  }
  return destination.stream;
}

/**
 * Záložní nahrávka celého hovoru (smíchaný zvuk) do paměti.
 */
export class BackupRecorder {
  constructor(stream) {
    this.chunks = [];
    this.recorder = new MediaRecorder(stream, { ...recorderOptions(), audioBitsPerSecond: 32000 });
    this.recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    });
    this.recorder.start(5000);
  }

  stop() {
    return new Promise((resolve) => {
      if (this.recorder.state === 'inactive') {
        resolve(this.blob());
        return;
      }
      this.recorder.addEventListener('stop', () => resolve(this.blob()), { once: true });
      this.recorder.stop();
    });
  }

  blob() {
    return new Blob(this.chunks, { type: this.recorder.mimeType || 'audio/webm' });
  }
}

/**
 * Hlídá, jestli ve streamu něco zní. Když je déle než silenceMs úplné ticho
 * (typicky Teams hraje do jiného zařízení, než které se nahrává), zavolá onChange(true).
 * Vrací funkci pro ukončení hlídání.
 */
export function watchSilence(context, stream, { silenceMs = 30000, threshold = 0.0005, onChange }) {
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const source = context.createMediaStreamSource(stream);
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let lastSoundAt = Date.now();
  let silent = false;

  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    const now = Date.now();
    if (rms > threshold) lastSoundAt = now;
    const nowSilent = now - lastSoundAt >= silenceMs;
    if (nowSilent !== silent) {
      silent = nowSilent;
      onChange(silent);
    }
  }, 500);

  return () => {
    clearInterval(timer);
    source.disconnect();
  };
}
