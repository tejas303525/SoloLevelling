# Ascend

A personal "level up" app: turn real-life tasks into ranked quests, earn points and XP, level up your stats, and spend points on rewards you choose for yourself.

It is one static web page. Data is stored in your browser (localStorage); nothing is sent anywhere.

## Features

- **Quests** ranked E to S. Each rank gives points, XP and stat growth:

  | Rank | Points / XP | Stat gain |
  |---|---|---|
  | E | 10 | +1 |
  | D | 20 | +1 |
  | C | 40 | +2 |
  | B | 80 | +3 |
  | A | 150 | +5 |
  | S | 300 | +8 |

- **Stats**: Strength, Intelligence, Vitality, Discipline, Charisma. Each quest trains one.
- **Levels**: XP needed for the next level is `100 × level^1.5`.
- **Daily quests** reset at local midnight. Clearing on consecutive days builds a streak worth +10% points per day (max +50%).
- **Penalties**: each missed daily costs 50% of its points. At most the last 7 days are charged. Points can go negative.
- **Reward shop**: add your own treats with a point cost and redeem them.
- **Face tab** (lookmaxxing):
  - *On-device scan* with MediaPipe Face Landmarker (478 points). It reports face shape, symmetry, facial thirds, canthal tilt, eye spacing, nose, mouth and lip ratios, and a 1–10 **proportion score**, then gives rule-based tips (haircut, beard and glasses for your face shape, plus skincare, sleep and posture). The photo never leaves the phone.
  - *AI analysis* (optional): sends the photo to Claude (`claude-opus-5-5`) using **your own API key**, stored only on the device. It returns an overall 1–10 score with its reasoning, observations on skin, hair, grooming and style, and a plan. Cost is roughly a few cents per run.
  - Every suggestion has **+ Quest**, which turns it into a quest with a rank, stat and daily flag.
  - *Progress timeline*: a small thumbnail plus the results of each scan, kept in localStorage.
  - Tips for accurate results: a front-facing photo, head level, the same light each time.
- **Log, export and import** of your data as JSON (face timeline included).
- **Party tab (optional server):** an account with invite-only sign-up, sync between devices, parties with a leaderboard and shared quests, and an admin panel. You host the server yourself with Docker. See [`server/README.md`](server/README.md).

Tune any of these numbers at the top of the `<script>` in `index.html`.

## Files

| Path | What |
|---|---|
| `index.html` | App, quests, levels, shop |
| `face.js` | Face tab |
| `sync.js` | Party tab: account, sync, parties, admin |
| `server/` | Self-hosted API (FastAPI on Ubuntu 24.04) + PostgreSQL, Docker Compose |
| `vendor/` | MediaPipe Tasks Vision 1.4.0 (bundle + wasm) and the Anthropic TypeScript SDK 1.20.0 bundled for the browser |
| `models/face_landmarker.task` | MediaPipe face landmark model |

All dependencies are vendored, so the app works offline after the first load and loads nothing from third-party CDNs.

## Caveats

- Face-shape thresholds and the proportion score are heuristics from classic proportion ratios. They are not validated science, so treat them as rough guides. The same photo setup each month matters more than any single number.
- Calling the API from the browser puts your key in the page's storage. Use a key with a low spending limit set in the Anthropic Console.

## Run locally

```bash
python -m http.server 8000
# open http://localhost:8000  (needs a server: opening index.html as a file won't load the face model)
```

## Put it on your phone (GitHub Pages)

1. Push this repo to GitHub.
2. Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/` on your phone.
4. Add it to the home screen (iOS Safari: Share → Add to Home Screen; Android Chrome: menu → Install app).

It then works offline. When you change a file, bump `VERSION` in `sw.js` so phones get the update.

## Note on data

Data lives only in that browser on that device. Clearing site data, or iOS removing data from an unused home-screen app, erases it, so use **Log → Export** for backups.
