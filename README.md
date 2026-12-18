# Narobika – Telebirr H5 Mini App
1. `firebase login`; `firebase use caarraa`; Authentication → Anonymous + Email/Password ON, Sign-up admin qofaaf.
2. Console → Firestore → `admins/{UID kee}` doc uumi (admin).
3. `cp functions/.env.example functions/.env` → guuti (FABRIC_APP_ID, MERCHANT_APP_ID, MERCH_CODE, NOTIFY_URL, SITE_URL).
4. `firebase functions:secrets:set TELEBIRR_APP_SECRET` (+ TELEBIRR_PRIVATE_KEY, TELEBIRR_PUBLIC_KEY, PEM guutuu).
5. `cd functions && npm i && cd ..` → `firebase deploy`.
6. NOTIFY_URL (telebirrNotify) Ethio telecom irratti whitelist godhisiisi; URL H5 (public/index.html) Mini App dashboard irratti galmeessi.
7. Dura TEST environment (BASE_URL test), booda production.
