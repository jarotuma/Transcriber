// Skládání tokenů ze Sonioxu do promluv a export přepisu.
// Čistá logika bez DOM, aby šla testovat v Node.

const SPECIAL_TOKEN = /^<[a-z]+>$/;
// Delší pauza jednoho mluvčího začíná novou promluvu.
const PAUSE_BREAK_MS = 1500;

export const LANGUAGE_LABELS = { cs: 'CS', sk: 'SK', en: 'EN', de: 'DE', pl: 'PL', hu: 'HU' };

export function isSpecialToken(text) {
  return SPECIAL_TOKEN.test(text.trim());
}

/**
 * Klíč mluvčího: kanál "me" je vždy uživatel, u ostatních kanálů rozhoduje diarizace.
 */
export function speakerKey(channel, speaker) {
  if (channel === 'me') return 'me';
  return speaker ? `S${speaker}` : 'S?';
}

export function defaultSpeakerName(key, myName) {
  if (key === 'me') return myName || 'Já';
  if (key === 'S?') return 'Mluvčí';
  return `Mluvčí ${key.slice(1)}`;
}

function majorityLanguage(tokens) {
  const counts = new Map();
  for (const t of tokens) {
    if (!t.language) continue;
    counts.set(t.language, (counts.get(t.language) ?? 0) + t.text.length);
  }
  let best = null;
  let bestCount = 0;
  for (const [lang, count] of counts) {
    if (count > bestCount) {
      best = lang;
      bestCount = count;
    }
  }
  return best;
}

function joinText(tokens) {
  let text = '';
  let prevEnd = null;
  for (const t of tokens) {
    // Po pauze nemusí token začínat mezerou, doplníme ji.
    const gap = prevEnd !== null && t.t - prevEnd > PAUSE_BREAK_MS && !/^\s/.test(t.text);
    text += gap ? ` ${t.text}` : t.text;
    prevEnd = t.end;
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Rozdělí finální tokeny jednoho kanálu na promluvy.
 * Token: { text, t (ms od začátku schůzky), end, speaker, language, channel }
 */
function channelUtterances(tokens) {
  const out = [];
  let current = null;
  let prevEnd = 0;
  for (const tok of tokens) {
    const key = speakerKey(tok.channel, tok.speaker);
    const pause = tok.t - prevEnd > PAUSE_BREAK_MS;
    if (!current || current.key !== key || pause) {
      current = { key, start: tok.t, end: tok.end, tokens: [] };
      out.push(current);
    }
    current.tokens.push(tok);
    current.end = Math.max(current.end, tok.end);
    prevEnd = tok.end;
  }
  return out;
}

/**
 * Z finálních tokenů všech kanálů vytvoří seřazený seznam promluv.
 * Výsledek: [{ key, start, end, language, text }]
 */
export function buildUtterances(tokens) {
  const byChannel = new Map();
  for (const tok of tokens) {
    if (isSpecialToken(tok.text)) continue;
    if (!byChannel.has(tok.channel)) byChannel.set(tok.channel, []);
    byChannel.get(tok.channel).push(tok);
  }

  const all = [];
  for (const list of byChannel.values()) all.push(...channelUtterances(list));
  all.sort((a, b) => a.start - b.start);

  // Sloučí sousední promluvy stejného mluvčího (např. po krátké pauze na jiném kanálu).
  const merged = [];
  for (const u of all) {
    const last = merged[merged.length - 1];
    if (last && last.key === u.key && u.start - last.end <= PAUSE_BREAK_MS) {
      last.tokens.push(...u.tokens);
      last.end = Math.max(last.end, u.end);
    } else {
      merged.push({ ...u, tokens: [...u.tokens] });
    }
  }

  return merged
    .map((u) => ({
      key: u.key,
      start: u.start,
      end: u.end,
      language: majorityLanguage(u.tokens),
      text: joinText(u.tokens),
    }))
    .filter((u) => u.text.length > 0);
}

export function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function speakerKeys(utterances) {
  return [...new Set(utterances.map((u) => u.key))].sort((a, b) => {
    if (a === 'me') return -1;
    if (b === 'me') return 1;
    return a.localeCompare(b, 'cs', { numeric: true });
  });
}

export function resolveName(key, names, myName) {
  const custom = names?.[key]?.trim();
  return custom || defaultSpeakerName(key, myName);
}

/**
 * Prostý text přepisu (vstup pro shrnutí).
 */
export function transcriptToText(utterances, names, myName) {
  return utterances
    .map((u) => {
      const lang = u.language ? ` (${LANGUAGE_LABELS[u.language] ?? u.language})` : '';
      return `[${formatClock(u.start)}] ${resolveName(u.key, names, myName)}${lang}: ${u.text}`;
    })
    .join('\n');
}

export function formatDateTime(ts) {
  return new Date(ts).toLocaleString('cs-CZ', {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Markdown pro stažení: hlavička, shrnutí (pokud je) a přepis.
 */
export function meetingToMarkdown(meeting, myName) {
  const utterances = meeting.utterances ?? [];
  const duration = meeting.endedAt ? formatClock(meeting.endedAt - meeting.startedAt) : '';
  const lines = [`# ${meeting.title}`, '', `*${formatDateTime(meeting.startedAt)}${duration ? ` · délka ${duration}` : ''}*`, ''];
  if (meeting.summary?.trim()) {
    lines.push(meeting.summary.trim(), '');
  }
  lines.push('## Přepis', '');
  for (const u of utterances) {
    const lang = u.language ? ` _(${LANGUAGE_LABELS[u.language] ?? u.language})_` : '';
    lines.push(`**[${formatClock(u.start)}] ${resolveName(u.key, meeting.speakerNames, myName)}**${lang}: ${u.text}`, '');
  }
  return lines.join('\n');
}

export function safeFileName(title) {
  const cleaned = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9-_ ]+/g, '')
    .trim()
    .replace(/\s+/g, '-');
  return cleaned || 'prepis';
}
