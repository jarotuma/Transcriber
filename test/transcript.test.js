import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUtterances,
  transcriptToText,
  meetingToMarkdown,
  speakerKeys,
  formatClock,
  safeFileName,
} from '../src/transcript.js';

const tok = (channel, t, text, extra = {}) => ({ channel, t, end: t + 200, text, speaker: null, language: 'cs', ...extra });

test('interleaves channels by time and labels me vs diarized speakers', () => {
  const tokens = [
    tok('me', 0, 'Ahoj'),
    tok('me', 200, ' všichni'),
    tok('others', 1000, 'Dobrý', { speaker: '1', language: 'sk' }),
    tok('others', 1200, ' deň', { speaker: '1', language: 'sk' }),
    tok('others', 3000, 'Hello', { speaker: '2', language: 'en' }),
    tok('me', 4000, 'Super'),
  ];
  const u = buildUtterances(tokens);
  assert.deepEqual(
    u.map((x) => [x.key, x.text, x.language]),
    [
      ['me', 'Ahoj všichni', 'cs'],
      ['S1', 'Dobrý deň', 'sk'],
      ['S2', 'Hello', 'en'],
      ['me', 'Super', 'cs'],
    ],
  );
  assert.deepEqual(speakerKeys(u), ['me', 'S1', 'S2']);
});

test('skips special tokens and splits on long pauses', () => {
  const tokens = [
    tok('me', 0, 'Jedna'),
    tok('me', 300, '<end>'),
    tok('me', 5000, 'dva'),
    tok('me', 5200, 'cet'),
  ];
  const u = buildUtterances(tokens);
  assert.equal(u.length, 2);
  assert.equal(u[0].text, 'Jedna');
  assert.equal(u[1].text, 'dvacet');
});

test('splits one speaker on long pauses, keeps close tokens together', () => {
  const tokens = [tok('others', 0, 'A', { speaker: '1' }), tok('others', 3000, ' B', { speaker: '1' })];
  const u = buildUtterances(tokens);
  // pauza 2,8 s > limit, zůstanou dvě promluvy
  assert.equal(u.length, 2);
  const close = buildUtterances([tok('others', 0, 'A', { speaker: '1' }), tok('others', 1000, ' B', { speaker: '1' })]);
  assert.equal(close.length, 1);
  assert.equal(close[0].text, 'A B');
});

test('text and markdown export use custom speaker names', () => {
  const utterances = buildUtterances([tok('me', 65000, 'Čau'), tok('others', 70000, 'Nazdar', { speaker: '1' })]);
  const names = { S1: 'Petra' };
  assert.equal(transcriptToText(utterances, names, 'Jaro'), '[01:05] Jaro (CS): Čau\n[01:10] Petra (CS): Nazdar');
  const md = meetingToMarkdown(
    { title: 'Test', startedAt: 0, endedAt: 3_723_000, utterances, speakerNames: names, summary: '## Shrnutí\n- bod' },
    'Jaro',
  );
  assert.match(md, /^# Test/);
  assert.match(md, /délka 1:02:03/);
  assert.match(md, /## Shrnutí\n- bod/);
  assert.match(md, /\*\*\[01:10\] Petra\*\* _\(CS\)_: Nazdar/);
});

test('helpers', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(3_600_000), '1:00:00');
  assert.equal(safeFileName('Schůzka 28. 9. 2026, 10:00'), 'Schuzka-28-9-2026-1000');
  assert.equal(safeFileName('***'), 'prepis');
});
