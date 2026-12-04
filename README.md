# VP Inbox

One inbox for Vincent Pelle customer messages from WhatsApp, Instagram and TikTok.

- `index.html`, `app.js`, `style.css` — the dashboard (static site, hosted on Cloudflare Pages)
- `supabase/functions/inbox-webhook` — receives messages from Meta
- `supabase/functions/inbox-api` — send, AI polish, AI drafts, settings (admin only)
- `supabase/functions/_shared/core.ts` — shared logic

Uses the same Supabase project and admin login as the factory app. All `inbox_*` tables are admin-only.
