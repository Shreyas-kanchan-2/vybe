# VYBE — Setup Guide

## Folder Structure

```
vybe/
├── server/
│   ├── index.js          ← Main server (run this)
│   ├── socket.js         ← All chat/signaling events
│   ├── matchmaking.js    ← Mood-based matching logic
│   ├── package.json      ← Dependencies
│   └── .env              ← Your config (PORT etc.)
├── public/
│   ├── index.html        ← Landing page
│   ├── chat.html         ← Chat room
│   ├── css/
│   │   └── chat.css      ← Chat styles
│   └── js/
│       ├── chat.js       ← Client socket logic
│       └── webrtc.js     ← Video/voice peer logic
└── .gitignore
```

---

## Step 1 — Install Node.js

Download from https://nodejs.org (pick LTS version)

---

## Step 2 — Install dependencies

Open terminal, go into the server folder:

```bash
cd vybe/server
npm install
```

---

## Step 3 — Copy landing page

Copy your `index.html` (landing page) into the `public/` folder.
It should be at: `vybe/public/index.html`

---

## Step 4 — Run the server

```bash
cd vybe/server
node index.js
```

You should see the VYBE logo in terminal.
Open browser at: http://localhost:3000

---

## Step 5 — Deploy (Free on Railway)

1. Go to https://railway.app
2. Sign up with GitHub
3. Click "New Project" → "Deploy from GitHub repo"
4. Push your code to GitHub first:
   ```bash
   git init
   git add .
   git commit -m "first commit"
   git remote add origin YOUR_GITHUB_REPO_URL
   git push -u origin main
   ```
5. Railway auto-detects Node.js and deploys
6. Set root directory to `server/` in Railway settings
7. Add env variable: PORT=3000
8. Done! You get a free .railway.app domain

---

## Free Hosting Options

| Platform | Free tier | Best for |
|---|---|---|
| Railway | 500 hrs/mo | Best option, easy |
| Render | 750 hrs/mo | Good alternative |
| Fly.io | Always free tier | Good for global |

---

## Adding Real Email Storage (Supabase - Free)

1. Go to https://supabase.com, create free project
2. Create a table called `waitlist` with column `email`
3. Get your API URL and key
4. In server/index.js replace the waitlist array with Supabase calls

---

## What each file does

- `index.js` — Starts the server, serves your HTML files, handles API calls
- `socket.js` — All the real-time events (matching, messages, WebRTC signals)
- `matchmaking.js` — The queue system that pairs people by mood + mode
- `chat.js` — Runs in the browser, connects to server via Socket.io
- `webrtc.js` — Handles camera/mic and peer-to-peer video/voice connections
