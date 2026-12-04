// Receives messages from Meta (WhatsApp + Instagram). Public URL, checks Meta's signature.
import { db, secrets, ensureConversation, recordInbound, recordOutbound, triage, GRAPH_VER } from "../_shared/core.ts";

async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function waBody(m: any): { text: string; media: string | null } {
  switch (m.type) {
    case "text": return { text: m.text?.body ?? "", media: null };
    case "image": return { text: m.image?.caption ? `📷 ${m.image.caption}` : "📷 [Photo — open WhatsApp to view]", media: "image" };
    case "video": return { text: m.video?.caption ? `🎥 ${m.video.caption}` : "🎥 [Video — open WhatsApp to view]", media: "video" };
    case "audio": return { text: "🎤 [Voice message — open WhatsApp to listen]", media: "audio" };
    case "document": return { text: `📄 [Document: ${m.document?.filename ?? "file"}]`, media: "document" };
    case "sticker": return { text: "[Sticker]", media: "sticker" };
    case "location": return { text: `📍 [Location: ${m.location?.name ?? ""} ${m.location?.latitude},${m.location?.longitude}]`, media: "location" };
    case "button": return { text: m.button?.text ?? "[Button]", media: null };
    case "interactive": return { text: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "[Reply]", media: null };
    case "reaction": return { text: `[Reacted ${m.reaction?.emoji ?? ""}]`, media: "reaction" };
    default: return { text: `[${m.type} message]`, media: m.type };
  }
}

async function igProfile(igsid: string) {
  const s = await secrets();
  if (!s.ig_token) return {};
  try {
    const r = await fetch(`https://graph.instagram.com/${GRAPH_VER}/${igsid}?fields=name,username&access_token=${encodeURIComponent(s.ig_token)}`);
    if (!r.ok) return {};
    const j = await r.json();
    return { name: j.name, username: j.username };
  } catch { return {}; }
}

async function handle(payload: any) {
  const toTriage = new Set<string>();

  if (payload.object === "whatsapp_business_account") {
    for (const entry of payload.entry ?? []) {
      for (const ch of entry.changes ?? []) {
        const v = ch.value ?? {};
        if (ch.field === "messages") {
          const names: Record<string, string> = {};
          for (const c of v.contacts ?? []) names[c.wa_id] = c.profile?.name;
          for (const m of v.messages ?? []) {
            const { conv } = await ensureConversation("whatsapp", m.from, { name: names[m.from], phone: "+" + m.from });
            const b = waBody(m);
            const fresh = await recordInbound(conv.id, "whatsapp", b.text, b.media, m.id, new Date(Number(m.timestamp) * 1000));
            if (fresh && m.type !== "reaction") toTriage.add(conv.id);
          }
          for (const st of v.statuses ?? []) {
            await db.from("inbox_messages").update({
              status: st.status, error: st.errors?.[0]?.title ?? st.errors?.[0]?.message ?? null,
            }).eq("channel", "whatsapp").eq("external_id", st.id);
          }
        }
        // Replies typed in the WhatsApp Business app on the phone (coexistence)
        if (ch.field === "smb_message_echoes") {
          for (const m of v.message_echoes ?? []) {
            const { conv } = await ensureConversation("whatsapp", m.to, { phone: "+" + m.to });
            await recordOutbound(conv.id, "whatsapp", waBody(m).text, "phone", m.id, new Date(Number(m.timestamp) * 1000));
          }
        }
      }
    }
  }

  if (payload.object === "instagram") {
    for (const entry of payload.entry ?? []) {
      for (const ev of entry.messaging ?? []) {
        const msg = ev.message;
        if (!msg || msg.is_deleted) continue;
        const text = msg.text ?? (msg.attachments?.length ? `📎 [${msg.attachments[0].type} — open Instagram to view]` : "[message]");
        if (msg.is_echo) {
          const { conv } = await ensureConversation("instagram", ev.recipient.id);
          await recordOutbound(conv.id, "instagram", text, "phone", msg.mid, new Date(ev.timestamp));
        } else {
          const prof = await igProfile(ev.sender.id);
          const { conv } = await ensureConversation("instagram", ev.sender.id, prof);
          const fresh = await recordInbound(conv.id, "instagram", text, msg.attachments ? msg.attachments[0].type : null, msg.mid, new Date(ev.timestamp));
          if (fresh) toTriage.add(conv.id);
        }
      }
    }
  }

  for (const id of toTriage) {
    try { await triage(id); } catch (e) {
      await db.from("inbox_conversations").update({ ai_reason: `AI not available: ${(e as Error).message}` }).eq("id", id);
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const s = await secrets();

  // Meta's one-time check when you add the webhook URL
  if (req.method === "GET") {
    if (url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === s.meta_verify_token) {
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("ok");

  const raw = await req.text();
  const sig = (req.headers.get("x-hub-signature-256") ?? "").replace("sha256=", "");
  const candidates = [s.meta_app_secret, s.ig_app_secret].filter(Boolean) as string[];
  let ok = false;
  for (const c of candidates) if (sig && (await hmacHex(c, raw)) === sig) ok = true;
  if (!ok) return new Response("bad signature", { status: 401 });

  const payload = JSON.parse(raw);
  // Answer Meta fast, keep working in the background
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(handle(payload).catch((e) => console.error("webhook", e)));
  return new Response("EVENT_RECEIVED", { status: 200 });
});
