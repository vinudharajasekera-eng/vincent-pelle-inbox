// Called by the dashboard (logged-in admin only).
import { createClient } from "npm:@supabase/supabase-js@2";
import { db, cors, json, secrets, clearSecretCache, sendToChannel, recordOutbound, triage, polish } from "../_shared/core.ts";

const SECRET_NAMES = [
  "anthropic_key", "meta_app_secret", "wa_token", "wa_phone_number_id",
  "ig_token", "ig_app_secret", "tiktok_token", "tiktok_business_id",
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: isAdmin } = await userClient.rpc("inbox_is_admin");
    if (!isAdmin) return json({ error: "Admin only" }, 403);

    const body = await req.json();
    const action = body.action;

    if (action === "send") {
      const { data: conv } = await db.from("inbox_conversations").select("id,channel,inbox_contacts(external_id)").eq("id", body.conversation_id).single();
      if (!conv) return json({ error: "Conversation not found" }, 404);
      const text = String(body.text ?? "").trim();
      if (!text) return json({ error: "Empty message" }, 400);
      const res = await sendToChannel(conv.channel, (conv as any).inbox_contacts.external_id, text);
      if (!res.id) return json({ error: res.error }, 400);
      await recordOutbound(conv.id, conv.channel, text, "dashboard", res.id);
      if (body.save_tone) await db.from("inbox_tone_samples").insert({ sample: text });
      return json({ ok: true });
    }

    if (action === "polish") return json({ text: await polish(body.conversation_id, String(body.rough ?? "")) });

    if (action === "redraft") return json(await triage(body.conversation_id));

    if (action === "mark_done") {
      await db.from("inbox_conversations").update({ needs_reply: false, status: "done", unread_count: 0 }).eq("id", body.conversation_id);
      return json({ ok: true });
    }

    if (action === "set_secret") {
      if (!SECRET_NAMES.includes(body.name)) return json({ error: "Unknown setting" }, 400);
      const value = String(body.value ?? "").trim();
      if (!value) await db.from("inbox_secrets").delete().eq("name", body.name);
      else await db.from("inbox_secrets").upsert({ name: body.name, value, updated_at: new Date().toISOString() });
      clearSecretCache();
      return json({ ok: true });
    }

    if (action === "status") {
      const s = await secrets();
      const set = Object.fromEntries(SECRET_NAMES.map((n) => [n, Boolean(s[n])]));
      return json({
        set,
        verify_token: s.meta_verify_token,
        webhook_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/inbox-webhook`,
      });
    }

    if (action === "test_ai") {
      const s = await secrets();
      if (!s.anthropic_key) return json({ error: "No Claude key saved" }, 400);
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": s.anthropic_key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user", content: "Say OK" }] }),
      });
      const j = await r.json();
      return r.ok ? json({ ok: true }) : json({ error: j?.error?.message ?? "Failed" }, 400);
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
