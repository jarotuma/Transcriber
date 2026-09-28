// Nastavení a historie schůzek v localStorage (zůstává jen v tomto prohlížeči).

const SETTINGS_KEY = 'transcriber.settings.v1';
const MEETINGS_KEY = 'transcriber.meetings.v1';
const MAX_MEETINGS = 30;

export const DEFAULT_SETTINGS = {
  sonioxApiKey: '',
  sonioxRegion: '',
  languages: ['cs', 'sk', 'en'],
  contextTerms: '',
  myName: '',
  mode: 'separate',
  keepAudio: true,
  claudeApiKey: '',
  claudeModel: 'claude-opus-5',
  summaryLanguage: 'cs',
  summaryInstructions: '',
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...read(SETTINGS_KEY, {}) };
}

export function saveSettings(settings) {
  write(SETTINGS_KEY, settings);
}

export function loadMeetings() {
  const list = read(MEETINGS_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function getMeeting(id) {
  return loadMeetings().find((m) => m.id === id) ?? null;
}

/**
 * Uloží (nebo aktualizuje) schůzku. Při zaplnění úložiště maže nejstarší záznamy.
 */
export function saveMeeting(meeting) {
  let list = loadMeetings().filter((m) => m.id !== meeting.id);
  list.unshift(meeting);
  list = list.slice(0, MAX_MEETINGS);
  while (!write(MEETINGS_KEY, list)) {
    if (list.length <= 1) return false;
    list.pop();
  }
  return true;
}

export function deleteMeeting(id) {
  write(
    MEETINGS_KEY,
    loadMeetings().filter((m) => m.id !== id),
  );
}
