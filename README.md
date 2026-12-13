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
- **Log, export and import** of your data as JSON.

Tune any of these numbers at the top of the `<script>` in `index.html`.

## Run locally

```bash
python -m http.server 8000
# open http://localhost:8000
```

## Put it on your phone (GitHub Pages)

1. Push this repo to GitHub.
2. Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/` on your phone.
4. Add it to the home screen (iOS Safari: Share → Add to Home Screen; Android Chrome: menu → Install app).

It then works offline. When you change a file, bump `VERSION` in `sw.js` so phones get the update.

## Note on data

Data lives only in that browser on that device. Clearing site data, or iOS removing data from an unused home-screen app, erases it, so use **Log → Export** for backups.
