# 🌍 Translator

A simple, friendly translator website for every age.

- **Auto-detects** the language you type or speak — no need to know what it is.
- **🎤 Talk** instead of typing (Chrome, Edge, Safari).
- **🔊 Listen** to the translation read out loud.
- **📋 Copy** with one tap, **⇄ swap** languages, recent translations saved on your device.
- Big buttons, adjustable text size (A− / A+), light & dark mode, works on phones.
- 100+ languages, including right-to-left ones like Arabic and Hebrew.

It's a plain static website (HTML, CSS, JavaScript): no build step, no server, no API key.

## Put it online for free

### GitHub Pages
1. The repository must be **public** (GitHub Pages on private repositories needs a paid plan):
   **Settings → General → Danger Zone → Change visibility → Public**.
2. **Settings → Pages → Build and deployment → Source: “Deploy from a branch”**, Branch: `main`, folder: `/ (root)`, **Save**.
3. After a minute the site is live at `https://<your-username>.github.io/translator/`.

### Netlify or Cloudflare Pages (works with private repos)
Import the repository, leave the build command empty and set the publish directory to `/`.
Or drag the folder onto <https://app.netlify.com/drop>.

## Run it on your computer
Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
```

then visit <http://localhost:8000>. (Voice input needs `https://` or `localhost`.)

## How it works
Translations come from free public translation services (Google Translate's web endpoint, with MyMemory as a backup).
They need an internet connection and may not be perfect for every sentence.

| File | What it does |
| --- | --- |
| `index.html` | The page |
| `style.css` | Look and feel |
| `app.js` | Translating, voice, history, settings |
| `languages.js` | List of languages |
