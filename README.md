# TubeNotes AI — Authentication milestone

This milestone preserves the existing TubeNotes UI and adds server-backed authentication:

- User registration and login
- Separate developer login (developer role cannot be self-selected during registration)
- Password policy and bcrypt password hashing
- Server-side sessions in SQLite with HttpOnly, SameSite cookies
- Protected user app and developer account overview
- Logout and login rate limiting
- Server-side YouTube caption retrieval and Gemini-powered structured notes
- Language/style selection, timestamp chapters, key takeaways, optional quiz and glossary

## Requirements

- Node.js 20+

## Setup

1. Extract the ZIP and open this folder in a terminal.
2. Install dependencies: `npm install` (includes `youtube-transcript` for caption retrieval).
3. Copy `.env.example` to `.env`.
4. Add your private `GEMINI_API_KEY` from https://aistudio.google.com/apikey and optionally set `GEMINI_MODEL=gemini-3.5-flash-lite`. Change `SESSION_SECRET` to a long random secret and set a strong `DEVELOPER_EMAIL` and `DEVELOPER_PASSWORD`.
5. Start the app: `npm start`
6. Open `http://localhost:3000`.

The initial developer account is created on first server start if the configured developer email does not already exist. Keep `.env` private. Do not deploy with the example credentials or default session secret. Use HTTPS in production.

## Authentication details

Registration creates only `user` accounts. The developer login endpoint accepts only an account already provisioned with the `developer` role. Passwords are hashed with bcrypt; they are never stored in browser storage. Session data is stored server-side in SQLite. The developer directory endpoint checks the developer role on every request.

## Existing prototype status

The original landing page, language/style controls, YouTube URL preview, sample notes preview, browser-local history and print-to-PDF flow are retained. Actual transcript retrieval uses the `youtube-transcript` package and therefore depends on captions being available and YouTube allowing the request. It uses an unofficial YouTube interface that may break or be rate-limited. Gemini requests run on the server; the API key is never sent to browser JavaScript. Generated notes include sections, takeaways, timestamps, and optional quiz/glossary. PDF export still uses the browser print dialog; review the generated content before relying on it.

## Production hardening before public launch

Use HTTPS, a strong unique session secret, secure environment-variable management, backups and monitoring. Add email verification, password reset, CSRF protection appropriate to your deployment, account lockout/abuse controls, and a production-grade persistent session/database strategy before opening registration publicly. The SQLite session store is suitable for this starter deployment, not a horizontally scaled production cluster.
