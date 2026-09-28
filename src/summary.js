// Shrnutí a úkoly z přepisu přes Claude API.
import Anthropic from '@anthropic-ai/sdk';

export const SUMMARY_MODELS = [
  { id: 'claude-opus-5', label: 'Claude Opus 5 (nejlepší kvalita)' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5 (levnější)' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (nejlevnější)' },
];

const OUTPUT_LANGUAGES = { cs: 'češtině', sk: 'slovenštině', en: 'angličtině' };

// Modely, u kterých při odmítnutí požadavku automaticky zkusíme záložní model na straně API.
const FALLBACK_MODELS = new Set(['claude-opus-5']);

function systemPrompt(outputLanguage) {
  const lang = OUTPUT_LANGUAGES[outputLanguage] ?? OUTPUT_LANGUAGES.cs;
  return `Z přepisu pracovní schůzky připravuješ stručný zápis. Přepis vznikl automaticky, může obsahovat chyby rozpoznávání řeči a mísí se v něm čeština, slovenština a angličtina. Zápis napiš v ${lang}.

Vycházej jen z toho, co ve schůzce zaznělo, a nic nedomýšlej. Když u úkolu není jasné, kdo ho má nebo do kdy, napiš „neurčeno“. Mluvčí jsou v přepisu označeni jmény nebo jako „Mluvčí 1“, „Mluvčí 2“…; pokud z hovoru jednoznačně vyplývá skutečné jméno mluvčího, použij ho.

Odpověz v Markdownu přesně v této struktuře:

## Shrnutí
3–8 odrážek s hlavními body schůzky.

## Rozhodnutí
Odrážky s tím, na čem se účastníci dohodli. Pokud nic, napiš „Žádná výslovná rozhodnutí.“

## Úkoly
Tabulka se sloupci | Úkol | Kdo | Termín |. Pokud žádné úkoly nezazněly, napiš „Žádné úkoly.“

## Otevřené otázky
Odrážky s nevyřešenými body. Sekci vynech, pokud žádné nejsou.`;
}

export class SummaryError extends Error {}

/**
 * Vytvoří zápis ze schůzky. Text průběžně posílá do onText(delta, snapshot).
 */
export async function summarize({ apiKey, model, title, transcriptText, outputLanguage, extraInstructions, onText, signal }) {
  if (!apiKey) throw new SummaryError('Chybí Claude API klíč. Doplňte ho v Nastavení.');
  if (!transcriptText.trim()) throw new SummaryError('Přepis je prázdný, není co shrnout.');

  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  let userContent = `Název schůzky: ${title}\n\n<prepis>\n${transcriptText}\n</prepis>`;
  if (extraInstructions?.trim()) {
    userContent += `\n\nDoplňující pokyny k zápisu: ${extraInstructions.trim()}`;
  }

  const params = {
    model,
    max_tokens: 16000,
    system: systemPrompt(outputLanguage),
    messages: [{ role: 'user', content: userContent }],
  };
  if (FALLBACK_MODELS.has(model)) {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }

  try {
    const stream = client.beta.messages.stream(params, { signal });
    stream.on('text', (delta, snapshot) => onText?.(delta, snapshot));
    const message = await stream.finalMessage();

    if (message.stop_reason === 'refusal') {
      throw new SummaryError('Model odmítl zápis vytvořit. Zkuste jiný model v Nastavení.');
    }
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    if (message.stop_reason === 'max_tokens') {
      return `${text}\n\n_(Zápis byl zkrácen – dosažen limit délky odpovědi.)_`;
    }
    return text;
  } catch (err) {
    if (err instanceof SummaryError) throw err;
    if (err instanceof Anthropic.AuthenticationError) {
      throw new SummaryError('Claude API klíč je neplatný. Zkontrolujte ho v Nastavení.');
    }
    if (err instanceof Anthropic.PermissionDeniedError) {
      throw new SummaryError('Claude API klíč nemá k tomuto modelu přístup. Zkuste jiný model v Nastavení.');
    }
    if (err instanceof Anthropic.NotFoundError) {
      throw new SummaryError(`Model „${model}“ nebyl nalezen. Zvolte jiný model v Nastavení.`);
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw new SummaryError('Překročen limit Claude API. Zkuste to za chvíli znovu.');
    }
    if (err instanceof Anthropic.APIUserAbortError) {
      throw new SummaryError('Shrnutí bylo zrušeno.');
    }
    if (err instanceof Anthropic.APIConnectionError) {
      throw new SummaryError('Nepodařilo se spojit s Claude API. Zkontrolujte připojení (případně firemní proxy).');
    }
    if (err instanceof Anthropic.APIError) {
      throw new SummaryError(`Chyba Claude API (${err.status ?? '?'}): ${err.message}`);
    }
    throw err;
  }
}
