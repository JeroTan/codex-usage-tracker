# Codex Usage Tracker

Local Astro app for tracking Codex usage across ChatGPT accounts.

## Run

npm install
npm run browser:install
npm run browser:install:chrome
npm run dev

Open http://127.0.0.1:4321.

## Storage

- Account cache: .local-data/accounts.json
- Browser sessions: .local-data/profiles/<account-id>
- .local-data/ stays ignored by git.

## Notes

- Login opens Chrome or Edge first when available, falls back to Playwright Chromium, starts at https://chatgpt.com/auth/login, waits for ChatGPT home, then navigates to Codex usage.
- If Cloudflare keeps appearing, install branded Chrome with `npm run browser:install:chrome`; bundled Chromium is more likely to be challenged.
- Refresh reuses saved session; if OpenAI asks for login/challenge, cached stats stay visible with error status.
- If browser says profile already in use, close the Chromium window opened by this app and retry.
- API responses strip raw scraped page text before reaching browser UI.
