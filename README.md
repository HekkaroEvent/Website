# HekkaroEvent

Players complete social tasks one by one (Discord → YouTube → Instagram → anything you add), then claim
one unique code like `EventA7K9P2X`. Runs on **Vercel + Turso** (online) or on your own computer.

---------------------------------------------------------------------

## A. Run it on your PC (to test)

1. Install Node.js 18 or newer from https://nodejs.org
2. Open a terminal **inside this folder** and run:

   ```
   npm install
   npm start
   ```
3. The terminal prints a link: **http://localhost:3000**. Open that link in your browser.
   The admin panel is at http://localhost:3000/admin and the password is printed in the terminal.

> **Do not double-click `index.html` and do not use "Live Server".** The site needs the server that `npm start`
> launches. Opened any other way you will see an unstyled white page with a broken logo.
> If port 3000 is busy, run `set PORT=3001 && npm start` (Windows) or `PORT=3001 npm start` (Mac/Linux).

Locally, data is stored in `data/hekkaro.db`. Delete that file to start fresh.

---------------------------------------------------------------------

## B. Put it online with Vercel + Turso (free tiers are enough)

Vercel cannot keep a database file, so the data lives in **Turso**, a hosted SQLite database.

### 1. Create the Turso database
1. Sign up at https://turso.tech and create a database named `hekkaro`.
   Pick a location close to your players (for India: **AWS ap-south-1 / Mumbai**).
2. Copy the database **URL** (starts with `libsql://`).
3. Create an **auth token** for that database and copy it.

(CLI alternative: `turso db create hekkaro --location aws-ap-south-1`, `turso db show hekkaro --url`,
`turso db tokens create hekkaro`.)

The tables and the three starter tasks are created automatically on the first visit.

### 2. Upload this project to GitHub
Put the **contents of this folder** at the root of a GitHub repository (so `package.json` and `vercel.json`
are in the repo root, not inside a sub-folder). `node_modules` and `data` are already git-ignored.

### 3. Import into Vercel
1. Vercel dashboard → **Add New → Project** → pick the repository.
   (Or open your existing project and push the new code to it.)
2. Framework Preset: **Other**. Leave Build Command and Output Directory empty (`vercel.json` handles it).
3. Open **Environment Variables** and add these four:

   | Name | Value |
   |---|---|
   | `TURSO_DATABASE_URL` | the `libsql://...` URL from step 1 |
   | `TURSO_AUTH_TOKEN` | the token from step 1 |
   | `ADMIN_PASSWORD` | the password you want for `/admin` |
   | `SESSION_SECRET` | a long random string (see below) |

   Generate `SESSION_SECRET` with: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

4. Click **Deploy**. If you add or change variables later, **redeploy** so they take effect.

Your site is at `https://your-project.vercel.app` and the admin panel at `/admin`.

### If something goes wrong
- The page says *"Server is not configured yet. Missing environment variable(s): ..."*: add the listed variables and redeploy.
- Vercel → your project → **Logs** shows the exact error for any failing request.
- A wrong Turso URL or token shows up in the logs as a database/authentication error.

---------------------------------------------------------------------

## Managing tasks (no code changes)

`/admin` lets you add, edit, hide, delete and reorder tasks (order = unlock order), edit the headline,
subtitle, code prefix and length, wait time, and per-network limit, and view or download all issued codes.
To offer more built-in icons, add a PNG to `public/assets/icons/` and its name to `public/assets/icons/index.json`
(or paste any https:// image URL in the task form).

## How codes stay fair

- Generated on the server with `crypto.randomInt`; the database enforces `UNIQUE(code)` and `UNIQUE(player_id)`,
  so no two players share a code and each player gets exactly one (double-clicks and refreshes return the same code).
- The server enforces the order. A code is only issued when every live task is completed in the database.
- "I've done it" is accepted only after the task link was opened and the wait time has passed (default 6 s).
- Rate limits are stored in the database, plus an optional cap on codes per network (default 10, `0` = off).
- Codes avoid `0 O 1 I L` so they are easy to type.

## What this cannot verify

Discord, YouTube and Instagram do not let a website check whether someone really joined, subscribed or followed
without each player signing in through that platform. This works on the honour system, hardened by the points above.
A determined person can still click through without following. Players are identified by a browser cookie, so
clearing cookies creates a new player; the per-network cap limits abuse.

## Files

```
api/[...path].js   Vercel serverless entry (all /api/* requests)
lib/handler.js     all API logic          lib/db.js      database + tables     lib/config.js  settings
server.js          local server           vercel.json    Vercel settings
public/            website, admin panel, fonts and icons
```
