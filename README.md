# Přepis hovorů

Webová stránka, která přepisuje hovory z Microsoft Teams (desktopové aplikace) a na konci z nich připraví shrnutí a úkoly. Nic se neinstaluje: celá aplikace je jeden soubor [`docs/index.html`](docs/index.html), který běží v Edge nebo Chrome.

- **Přepis:** [Soniox](https://soniox.com) (model `stt-rt-v5`) s automatickým rozpoznáním jazyka, takže zvládne češtinu, slovenštinu i angličtinu, i když se v hovoru střídají.
- **Rozlišení mluvčích:** váš mikrofon a zvuk ostatních se přepisují zvlášť („Já“ vs. „Mluvčí 1, 2…“). Mluvčí můžete po hovoru přejmenovat.
- **Shrnutí a úkoly:** Claude API. Výstupem je shrnutí, rozhodnutí, tabulka úkolů (kdo, co, do kdy) a otevřené otázky.
- **Export:** kopírování nebo stažení jako Markdown, volitelně i zvukový záznam.

## Jak to spustit

1. Stáhněte si soubor [`docs/index.html`](docs/index.html) (tlačítko *Download raw file*) a otevřete ho v **Microsoft Edge** nebo **Google Chrome**. Případně stránku hostujte přes GitHub Pages (Settings → Pages → složka `/docs`).
2. Klikněte na **Nastavení** a vložte:
   - **Soniox API klíč** z [console.soniox.com](https://console.soniox.com),
   - **Claude API klíč** z [platform.claude.com](https://platform.claude.com) (jen pro shrnutí).
3. Kartu si připněte (pravým tlačítkem → *Připnout kartu*), ať je vždy po ruce.

## Použití při hovoru

1. Na začátku hovoru v Teams přepněte na kartu a klikněte na **Spustit přepis**.
2. Povolte mikrofon.
3. V dialogu sdílení zvolte **Celá obrazovka** a zapněte **Sdílet také zvuk systému**. Obraz se nikam neposílá, aplikace ho hned zahodí a použije jen zvuk.
4. Přepis běží na pozadí. Kartu nezavírejte, minimalizovat ji můžete.
5. Po hovoru klikněte na **Ukončit přepis**, případně na **Vytvořit shrnutí a úkoly**.

**Sluchátka vs. reproduktory:** se sluchátky zvolte „Mám sluchátka“, pak se váš hlas spolehlivě označí jako „Já“. Při poslechu z reproduktorů by mikrofon zachytil i ostatní a text by se zdvojoval, proto zvolte „Bez sluchátek“: vše se přepíše jako jedna stopa a mluvčí rozliší Soniox.

**Více monitorů:** nevadí, zvuk systému není vázaný na obrazovku. V dialogu sdílení můžete zvolit kteroukoli.

**Když se nepřepisují ostatní:** prohlížeč nahrává výchozí výstup Windows. Pokud Teams hraje do jiného zařízení (např. sluchátka, zatímco výchozí jsou reproduktory monitoru), ze zvuku systému nic nepřijde. Aplikace na to po 30 sekundách ticha upozorní. Řešení: v Teams zvolte **Nastavení → Zařízení → Reproduktor** stejné zařízení jako ve Windows (nebo „Výchozí zařízení“).

## Omezení

- Aplikace sama nepozná, že začal hovor, protože webová stránka nevidí do aplikace Teams. Přepis je potřeba spustit kliknutím.
- Přepis probíhá během hovoru, stránka proto musí zůstat otevřená a připojená k internetu. Krátké výpadky sítě se samy obnoví.
- Zvukový záznam zůstává jen v paměti stránky. Po zavření karty zmizí, přepisy ale zůstávají uložené.

## Soukromí a náklady

- API klíče a přepisy se ukládají **jen v tomto prohlížeči** (localStorage). Nikam jinam, než přímo do Sonioxu a Claude API, se nic neposílá.
- Zvuk hovoru jde do Sonioxu (USA, případně EU region), text přepisu při shrnutí do Anthropicu. Ověřte, že to odpovídá pravidlům vaší firmy, a účastníky hovoru o přepisu informujte.
- **Orientační náklady:** Soniox řádově 0,1–0,2 $ za hodinu na stopu (v režimu se sluchátky jsou stopy dvě). Shrnutí hodinové schůzky přes Claude Opus 5 vyjde zhruba na 0,1 $, levnější modely lze zvolit v Nastavení.

## Vývoj

```bash
npm install
npm test        # testy logiky přepisu
npm run build   # sestaví docs/index.html ze src/
```

Zdrojáky jsou ve složce `src/`:

| Soubor | Obsah |
|---|---|
| `capture.js` | zachycení mikrofonu a zvuku systému |
| `transcript.js` | skládání tokenů do promluv, export |
| `summary.js` | shrnutí přes Claude |
| `storage.js` | nastavení a historie |
| `main.js` | uživatelské rozhraní |

`build.mjs` vše zabalí do jednoho HTML souboru bez externích závislostí, takže funguje i tam, kde firma blokuje CDN.
