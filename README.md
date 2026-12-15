# Secret Santa Portal

A lightweight Node.js + SQLite Secret Santa site for:
- Participants selecting their name and using a one-time reveal.
- Organizer-only dashboard showing all assignments and reveal status.
- Server-side enforcement of one-time reveals.
- A locked draw that does not reshuffle on refresh.

## Included participants
- Habeeba
- Joyal Benny
- Vishnu

## Important privacy limitation
You requested name-only participant access. This means the server cannot verify who is actually using a selected name. Anyone who knows a participant's name and reaches the site could reveal on that participant's behalf. The one-time limit is enforced on the server, but name-only access is not identity authentication. For a real private exchange, distribute individual one-time access codes or require a PIN.

## Run locally
Requires Node.js 20+.

```bash
npm install
```

Set a private admin key (at least 24 characters), then run:

```bash
# macOS/Linux
ADMIN_KEY="replace-with-a-long-random-secret-value" npm start

# PowerShell
$env:ADMIN_KEY="replace-with-a-long-random-secret-value"; npm start
```

Open http://localhost:3000

The first start seeds the three names above. The SQLite database is created in `data/secret-santa.sqlite`. Keep this database persistent; deleting it resets the application state.

## Deploy
Deploy this folder to a Node.js host that supports persistent disk storage (for example, a service with a mounted persistent volume).
Set:
- `ADMIN_KEY`: long random secret, at least 24 characters.
- `DB_PATH`: path on the persistent disk, e.g. `/var/data/secret-santa.sqlite`.
- `PORT`: supplied automatically by most hosts.

Do not use ephemeral storage for the database. Without persistent storage, the one-time reveal lock can be lost on restart/redeploy.

After deployment, open the public URL and use the admin key under “Admin access”. Generate & lock the draw only when the participant list is final.

## Current design notes
- Assignments are generated on the server using a randomized derangement, so nobody receives their own name.
- The draw is locked once generated.
- Admin can reset an individual reveal or reset the entire draw.
- A participant who has already revealed can return to the site, but the recipient's name is not displayed again.
- This starter version intentionally has no participant password, in line with the requested flow.
- Names are seeded in the database on first run. To change the list before first start, edit `initialNames` in `server.js`.
