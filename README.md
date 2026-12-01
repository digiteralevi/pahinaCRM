# Pahina CRM (protected)

The app is not a public file. Read this before editing.

- `api/_core/app.html` is the real app (the source you edit). It is never served to the public.
- `api/_core/app.min.html` is the built copy. `/api/app?k=KEY` serves it only after the license server says the key is valid.
- `index.html` is only the public lock screen (built from `api/_build/lock-template.html` + `api/_core/lock.json`).
- Every copy is stamped with the buyer's key, encrypted (env `PAHINA_LOCK_SECRET`, same value in every Pahina app; never change it).
- `/api/pass` makes Client Pass links (`APP_URL?pass=...`) so a client can open the app without seeing the owner's key. Revoking the key stops the pass.

## After every change to api/_core/app.html
```
npm i --no-save terser@5        # once
node api/_build/build.js        # rebuilds app.min.html and index.html
```
Commit app.html, app.min.html and index.html together. If app.min.html is not rebuilt, buyers keep getting the old app.
- Team members and clients open the app with the owner's CRM link (?c=...). The server checks that the link's database has Pahina CRM installed (crm_whoami). The install SQL is only in the licensed Pahina Connect.
