import { SonioxClient } from '@soniox/client';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

import {
  StreamSource,
  BackupRecorder,
  CaptureError,
  getMicrophoneStream,
  getSystemAudioStream,
  mixStreams,
  watchSilence,
} from './capture.js';
import { summarize, SUMMARY_MODELS } from './summary.js';
import { loadSettings, saveSettings, loadMeetings, getMeeting, saveMeeting, deleteMeeting } from './storage.js';
import {
  buildUtterances,
  isSpecialToken,
  speakerKey,
  speakerKeys,
  resolveName,
  defaultSpeakerName,
  formatClock,
  formatDateTime,
  transcriptToText,
  meetingToMarkdown,
  safeFileName,
  LANGUAGE_LABELS,
} from './transcript.js';

const STT_MODEL = 'stt-rt-v5';
const STOP_TIMEOUT_MS = 20000;
const AUTOSAVE_MS = 10000;
const LIVE_RENDER_MS = 400;
const LIVE_MAX_UTTERANCES = 40;
const SILENCE_WARNING_MS = 30000;

const $ = (id) => document.getElementById(id);

let settings = loadSettings();
let session = null; // probíhající přepis
let meeting = null; // zobrazený hotový přepis
const audioBlobs = new Map(); // id schůzky -> Blob (jen v paměti)
let summaryAbort = null;

// ---------- Obecné UI ----------

function showError(message) {
  const el = $('error');
  el.textContent = message;
  el.hidden = !message;
  if (message) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function showView(name) {
  $('start-view').hidden = name !== 'start';
  $('live-view').hidden = name !== 'live';
  $('result-view').hidden = name !== 'result';
  $('history-view').hidden = name === 'live';
  updateSetupHint();
}

function updateSetupHint() {
  $('setup-hint').hidden = Boolean(settings.sonioxApiKey) || !$('live-view').hidden;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(child);
  }
  return node;
}

function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderUtterance(u, names, extraClass = '') {
  const lang = u.language ? el('span', { class: 'lang' }, LANGUAGE_LABELS[u.language] ?? u.language) : null;
  return el(
    'div',
    { class: `utt ${u.key === 'me' ? 'me' : ''} ${extraClass}` },
    el('span', { class: 'ts' }, formatClock(u.start)),
    el('span', { class: 'who' }, resolveName(u.key, names, settings.myName)),
    lang,
    el('span', { class: 'text' }, u.text),
  );
}

// ---------- Nastavení ----------

function openSettings() {
  const form = $('settings-form');
  const select = $('model-select');
  select.replaceChildren(...SUMMARY_MODELS.map((m) => el('option', { value: m.id }, m.label)));
  if (!SUMMARY_MODELS.some((m) => m.id === settings.claudeModel)) {
    select.append(el('option', { value: settings.claudeModel }, settings.claudeModel));
  }
  for (const input of form.elements) {
    if (!input.name) continue;
    const value = settings[input.name];
    if (input.type === 'checkbox' && input.name === 'languages') input.checked = settings.languages.includes(input.value);
    else if (input.type === 'checkbox') input.checked = Boolean(value);
    else if (value !== undefined) input.value = value;
  }
  $('settings').showModal();
}

function saveSettingsFromForm() {
  const form = $('settings-form');
  const data = new FormData(form);
  settings = {
    ...settings,
    sonioxApiKey: String(data.get('sonioxApiKey') ?? '').trim(),
    sonioxRegion: String(data.get('sonioxRegion') ?? ''),
    languages: data.getAll('languages').map(String),
    contextTerms: String(data.get('contextTerms') ?? ''),
    myName: String(data.get('myName') ?? '').trim(),
    keepAudio: data.get('keepAudio') === 'on',
    claudeApiKey: String(data.get('claudeApiKey') ?? '').trim(),
    claudeModel: String(data.get('claudeModel') ?? settings.claudeModel),
    summaryLanguage: String(data.get('summaryLanguage') ?? 'cs'),
    summaryInstructions: String(data.get('summaryInstructions') ?? ''),
  };
  saveSettings(settings);
  updateSetupHint();
  if (meeting) renderResult();
}

// ---------- Start ----------

function prepareStartView() {
  $('meeting-title').value = `Schůzka ${formatDateTime(Date.now())}`;
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.checked = radio.value === settings.mode;
  }
  showView('start');
}

function contextTerms() {
  return settings.contextTerms
    .split(/[\n,;]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

async function startSession() {
  showError('');
  if (!settings.sonioxApiKey) {
    showError('Chybí Soniox API klíč. Doplňte ho v Nastavení.');
    openSettings();
    return;
  }
  const mode = document.querySelector('input[name="mode"]:checked')?.value ?? 'separate';
  if (mode !== settings.mode) {
    settings.mode = mode;
    saveSettings(settings);
  }

  $('start').disabled = true;
  let mic = null;
  let sys = null;
  try {
    mic = await getMicrophoneStream();
    sys = await getSystemAudioStream();
  } catch (err) {
    mic?.getTracks().forEach((t) => t.stop());
    $('start').disabled = false;
    showError(err instanceof CaptureError ? err.message : `Nepodařilo se spustit nahrávání: ${err?.message ?? err}`);
    return;
  }

  const startedAt = Date.now();
  const audioContext = new AudioContext();
  audioContext.resume().catch(() => {});
  const channelDefs =
    mode === 'mixed'
      ? [{ id: 'all', label: 'Hovor', stream: mixStreams(audioContext, [mic, sys]), diarization: true }]
      : [
          { id: 'me', label: 'Můj mikrofon', stream: mic, diarization: false },
          { id: 'others', label: 'Ostatní (zvuk systému)', stream: sys, diarization: true },
        ];

  session = {
    id: `m${startedAt}`,
    title: $('meeting-title').value.trim() || `Schůzka ${formatDateTime(startedAt)}`,
    mode,
    startedAt,
    tokens: [],
    pending: new Map(),
    streams: [mic, sys],
    audioContext,
    backup: settings.keepAudio ? new BackupRecorder(mixStreams(audioContext, [mic, sys])) : null,
    channels: [],
    errors: [],
    stopping: false,
    timers: [],
    stopSilenceWatch: null,
  };
  session.stopSilenceWatch = watchSilence(audioContext, sys, {
    silenceMs: SILENCE_WARNING_MS,
    onChange: (silent) => {
      $('silence-warning').hidden = !silent;
    },
  });

  const client = new SonioxClient({
    config: { api_key: settings.sonioxApiKey, region: settings.sonioxRegion || undefined },
  });
  const terms = contextTerms();

  for (const def of channelDefs) {
    const source = new StreamSource(def.stream);
    const channel = { ...def, source, state: 'wait', status: 'připojuji…', recording: null };
    channel.recording = client.realtime.record({
      model: STT_MODEL,
      source,
      audio_format: 'auto',
      language_hints: settings.languages.length ? settings.languages : undefined,
      enable_language_identification: true,
      enable_speaker_diarization: def.diarization,
      context: terms.length ? { terms } : undefined,
      auto_reconnect: true,
      max_reconnect_attempts: 10,
      client_reference_id: `${session.id}-${def.id}`,
    });
    wireChannel(channel);
    session.channels.push(channel);
  }

  for (const track of sys.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (session && !session.stopping) stopSession('Sdílení zvuku bylo ukončeno, přepis jsem uložil.');
    });
  }

  $('live-title').textContent = session.title;
  $('live-transcript').replaceChildren();
  $('silence-warning').hidden = true;
  $('stop').disabled = false;
  $('start').disabled = false;
  renderChannels();
  showView('live');

  session.timers.push(setInterval(() => ($('timer').textContent = formatClock(Date.now() - session.startedAt)), 1000));
  session.timers.push(setInterval(renderLive, LIVE_RENDER_MS));
  session.timers.push(setInterval(autosave, AUTOSAVE_MS));
  window.addEventListener('beforeunload', warnBeforeUnload);
}

function wireChannel(channel) {
  const rec = channel.recording;
  const setState = (state, status) => {
    channel.state = state;
    channel.status = status;
    renderChannels();
  };
  rec.on('connected', () => setState('ok', 'přepisuje'));
  rec.on('reconnecting', () => setState('wait', 'obnovuji spojení…'));
  rec.on('reconnected', () => setState('ok', 'přepisuje'));
  rec.on('result', (result) => handleResult(channel, result));
  rec.on('error', (err) => {
    setState('err', 'chyba');
    const message = `${channel.label}: ${String(err?.message ?? err).replace(/\.$/, '')}`;
    session?.errors.push(message);
    const nothingYet = session && session.tokens.length === 0;
    const allFailed = session?.channels.every((c) => c.state === 'err');
    if (session && !session.stopping && (allFailed || nothingYet)) {
      stopSession(`Přepis se nepodařilo spustit nebo udržet — ${message}. Zkontrolujte Soniox API klíč a připojení.`, {
        failed: true,
      });
    } else {
      showError(`Přepis kanálu selhal — ${message}`);
    }
  });
}

function handleResult(channel, result) {
  if (!session) return;
  const offset = channel.source.startedAt - session.startedAt;
  const pending = [];
  for (const tok of result.tokens) {
    if (isSpecialToken(tok.text)) continue;
    const entry = {
      text: tok.text,
      t: offset + (tok.start_ms ?? 0),
      end: offset + (tok.end_ms ?? tok.start_ms ?? 0),
      speaker: tok.speaker ?? null,
      language: tok.language ?? null,
      channel: channel.id,
    };
    if (tok.is_final) session.tokens.push(entry);
    else pending.push(entry);
  }
  session.pending.set(channel.id, pending);
}

function renderChannels() {
  if (!session) return;
  $('channels').replaceChildren(
    ...session.channels.map((c) => el('li', { class: `state-${c.state}` }, `${c.label}: ${c.status}`)),
  );
}

function renderLive() {
  if (!session) return;
  const box = $('live-transcript');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const utterances = buildUtterances(session.tokens).slice(-LIVE_MAX_UTTERANCES);
  const nodes = utterances.map((u) => renderUtterance(u, null));
  for (const [channelId, tokens] of session.pending) {
    const text = tokens.map((t) => t.text).join('').trim();
    if (!text) continue;
    const key = speakerKey(channelId, tokens[0].speaker);
    nodes.push(renderUtterance({ key, start: tokens[0].t, language: null, text }, null, 'pending'));
  }
  if (nodes.length === 0) {
    nodes.push(el('p', { class: 'muted' }, 'Čekám na řeč…'));
  }
  box.replaceChildren(...nodes);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function sessionToMeeting(status) {
  return {
    id: session.id,
    title: session.title,
    mode: session.mode,
    startedAt: session.startedAt,
    endedAt: status === 'recording' ? null : Date.now(),
    status,
    utterances: buildUtterances(session.tokens),
    speakerNames: {},
    summary: '',
    warning: session.errors.length ? session.errors.join(' · ') : '',
  };
}

function autosave() {
  if (session && !session.stopping) saveMeeting(sessionToMeeting('recording'));
}

function warnBeforeUnload(event) {
  event.preventDefault();
  event.returnValue = '';
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

async function stopSession(notice = '', { failed = false } = {}) {
  if (!session || session.stopping) return;
  session.stopping = true;
  $('stop').disabled = true;
  $('stop').textContent = 'Dokončuji přepis…';

  await Promise.allSettled(
    session.channels.map(async (c) => {
      try {
        await withTimeout(c.recording.stop(), STOP_TIMEOUT_MS);
      } catch {
        c.recording.cancel();
      }
    }),
  );

  session.timers.forEach(clearInterval);
  session.stopSilenceWatch?.();
  let audio = null;
  if (session.backup) audio = await session.backup.stop();
  session.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  session.audioContext.close().catch(() => {});
  window.removeEventListener('beforeunload', warnBeforeUnload);

  const finished = sessionToMeeting('done');
  if (failed && finished.utterances.length === 0) {
    // Nic se nepřepsalo – nic neukládat a vrátit se na start.
    deleteMeeting(finished.id);
    session = null;
    $('stop').textContent = '■ Ukončit přepis';
    prepareStartView();
    showError(notice);
    renderHistory();
    return;
  }
  if (audio && audio.size > 0) audioBlobs.set(finished.id, audio);
  if (!saveMeeting(finished)) {
    notice = `${notice} Přepis se nepodařilo uložit do prohlížeče (plné úložiště) — stáhněte si ho.`.trim();
  }
  session = null;
  $('stop').textContent = '■ Ukončit přepis';

  openMeeting(finished);
  showError('');
  if (notice) {
    $('result-warning').textContent = notice;
    $('result-warning').hidden = false;
  }
  renderHistory();
}

// ---------- Výsledek ----------

function openMeeting(m) {
  summaryAbort?.abort();
  meeting = { speakerNames: {}, summary: '', ...m };
  renderResult();
  showView('result');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function persistMeeting() {
  if (meeting) saveMeeting(meeting);
  renderHistory();
}

function renderResult() {
  const m = meeting;
  $('result-title').value = m.title;
  const duration = m.endedAt ? ` · ${formatClock(m.endedAt - m.startedAt)}` : '';
  $('result-meta').textContent = `${formatDateTime(m.startedAt)}${duration}`;

  const warning = m.status === 'interrupted' ? 'Přepis byl přerušen (zavřená karta nebo pád prohlížeče). Uložená je část do posledního automatického uložení.' : m.warning;
  $('result-warning').textContent = warning || '';
  $('result-warning').hidden = !warning;

  $('speakers').replaceChildren(
    ...speakerKeys(m.utterances).map((key) =>
      el(
        'label',
        {},
        defaultSpeakerName(key, settings.myName),
        el('input', {
          type: 'text',
          value: m.speakerNames[key] ?? '',
          placeholder: 'jméno',
          'data-key': key,
          onchange: (e) => {
            m.speakerNames[key] = e.target.value.trim();
            renderTranscript();
            persistMeeting();
          },
        }),
      ),
    ),
  );

  $('download-audio').hidden = !audioBlobs.has(m.id);
  renderSummary(m.summary);
  renderTranscript();
}

function renderTranscript() {
  const m = meeting;
  const nodes = m.utterances.map((u) => renderUtterance(u, m.speakerNames));
  if (nodes.length === 0) nodes.push(el('p', { class: 'muted' }, 'Přepis je prázdný — nezachytila se žádná řeč.'));
  $('transcript').replaceChildren(...nodes);
}

function renderSummary(markdown) {
  const box = $('summary');
  box.hidden = !markdown;
  box.innerHTML = markdown ? DOMPurify.sanitize(marked.parse(markdown, { gfm: true })) : '';
}

async function runSummary() {
  const m = meeting;
  if (!settings.claudeApiKey) {
    showError('Chybí Claude API klíč. Doplňte ho v Nastavení.');
    openSettings();
    return;
  }
  showError('');
  const button = $('summarize');
  button.disabled = true;
  button.textContent = 'Připravuji shrnutí…';
  summaryAbort = new AbortController();
  let lastRender = 0;
  try {
    const text = await summarize({
      apiKey: settings.claudeApiKey,
      model: settings.claudeModel,
      title: m.title,
      transcriptText: transcriptToText(m.utterances, m.speakerNames, settings.myName),
      outputLanguage: settings.summaryLanguage,
      extraInstructions: settings.summaryInstructions,
      signal: summaryAbort.signal,
      onText: (_delta, snapshot) => {
        const now = Date.now();
        if (meeting === m && now - lastRender > 150) {
          lastRender = now;
          renderSummary(snapshot);
        }
      },
    });
    m.summary = text;
    saveMeeting(m);
    if (meeting === m) renderSummary(text);
  } catch (err) {
    if (meeting === m) {
      renderSummary(m.summary);
      showError(err?.message ?? String(err));
    }
  } finally {
    button.disabled = false;
    button.textContent = m.summary ? 'Vytvořit shrnutí znovu' : 'Vytvořit shrnutí a úkoly';
  }
}

// ---------- Historie ----------

function renderHistory() {
  const list = loadMeetings();
  $('history-empty').hidden = list.length > 0;
  $('history').replaceChildren(
    ...list.map((m) => {
      const duration = m.endedAt ? ` · ${formatClock(m.endedAt - m.startedAt)}` : '';
      const flag = m.status === 'interrupted' ? ' · přerušeno' : '';
      return el(
        'li',
        {},
        el(
          'button',
          { type: 'button', class: 'open', onclick: () => openMeeting(getMeeting(m.id) ?? m) },
          m.title,
          el('small', {}, `${formatDateTime(m.startedAt)}${duration}${flag}`),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'ghost',
            title: 'Smazat',
            'aria-label': `Smazat ${m.title}`,
            onclick: () => {
              if (!confirm(`Smazat přepis „${m.title}“?`)) return;
              deleteMeeting(m.id);
              audioBlobs.delete(m.id);
              if (meeting?.id === m.id) {
                meeting = null;
                prepareStartView();
              }
              renderHistory();
            },
          },
          '✕',
        ),
      );
    }),
  );
}

// Schůzky, které zůstaly ve stavu „recording“, byly přerušeny (zavřená karta, pád).
function recoverInterrupted() {
  for (const m of loadMeetings()) {
    if (m.status === 'recording') saveMeeting({ ...m, status: 'interrupted', endedAt: m.endedAt ?? null });
  }
}

// ---------- Inicializace ----------

function init() {
  $('open-settings').addEventListener('click', openSettings);
  $('setup-link').addEventListener('click', (e) => {
    e.preventDefault();
    openSettings();
  });
  $('settings-cancel').addEventListener('click', () => $('settings').close());
  $('settings-form').addEventListener('submit', saveSettingsFromForm);

  $('start').addEventListener('click', startSession);
  $('stop').addEventListener('click', () => stopSession());
  $('new-meeting').addEventListener('click', () => {
    summaryAbort?.abort();
    meeting = null;
    showError('');
    prepareStartView();
  });
  $('summarize').addEventListener('click', runSummary);
  $('result-title').addEventListener('change', (e) => {
    meeting.title = e.target.value.trim() || meeting.title;
    persistMeeting();
  });
  $('copy-md').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(meetingToMarkdown(meeting, settings.myName));
      $('copy-md').textContent = 'Zkopírováno ✓';
      setTimeout(() => ($('copy-md').textContent = 'Kopírovat'), 2000);
    } catch {
      showError('Kopírování se nepodařilo. Použijte „Stáhnout .md“.');
    }
  });
  $('download-md').addEventListener('click', () => {
    const md = meetingToMarkdown(meeting, settings.myName);
    download(`${safeFileName(meeting.title)}.md`, new Blob([md], { type: 'text/markdown;charset=utf-8' }));
  });
  $('download-audio').addEventListener('click', () => {
    const blob = audioBlobs.get(meeting.id);
    if (blob) download(`${safeFileName(meeting.title)}.webm`, blob);
  });

  recoverInterrupted();
  renderHistory();
  prepareStartView();
}

init();
