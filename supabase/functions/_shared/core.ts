// Shared logic for the Vincent Pelle inbox edge functions.
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

export const GRAPH_VER = "v23.0";
export const AI_MODEL = "claude-sonnet-5-5";

export const db: SupabaseClient = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

let secretCache: Record<string, string> | null = null;
export async function secrets(): Promise<Record<string, string>> {
  if (secretCache) return secretCache;
  const { data } = await db.from("inbox_secrets").select("name,value");
  const fresh: Record<string, string> = Object.fromEntries((data ?? []).map((r) => [r.name, r.value]));
  secretCache = fresh;
  return fresh;
}
export function clearSecretCache() { secretCache = null; }

export async function settings(): Promise<Record<string, string>> {
  const { data } = await db.from("inbox_settings").select("key,value");
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value ?? ""]));
}

// ---------- conversations & messages ----------

export async function ensureConversation(
  channel: string,
  externalId: string,
  info: { name?: string; username?: string; phone?: string } = {},
) {
  let { data: contact } = await db.from("inbox_contacts")
    .select("*").eq("channel", channel).eq("external_id", externalId).maybeSingle();
  if (!contact) {
    const ins = await db.from("inbox_contacts").insert({
      channel, external_id: externalId,
      name: info.name ?? null, username: info.username ?? null, phone: info.phone ?? null,
    }).select().single();
    contact = ins.data;
    if (!contact) {
      // race: another request created it
      const again = await db.from("inbox_contacts").select("*")
        .eq("channel", channel).eq("external_id", externalId).single();
      contact = again.data;
    }
  } else if ((info.name && !contact.name) || (info.username && !contact.username)) {
    await db.from("inbox_contacts").update({
      name: contact.name ?? info.name, username: contact.username ?? info.username,
    }).eq("id", contact.id);
  }
  let { data: conv } = await db.from("inbox_conversations")
    .select("*").eq("contact_id", contact.id).maybeSingle();
  if (!conv) {
    const ins = await db.from("inbox_conversations")
      .insert({ contact_id: contact.id, channel }).select().single();
    conv = ins.data ?? (await db.from("inbox_conversations").select("*").eq("contact_id", contact.id).single()).data;
  }
  return { contact, conv };
}

export async function recordInbound(convId: string, channel: string, body: string, mediaType: string | null, externalId: string, at: Date) {
  const { error } = await db.from("inbox_messages").insert({
    conversation_id: convId, channel, direction: "in", body, media_type: mediaType,
    external_id: externalId, sent_by: "customer", created_at: at.toISOString(),
  });
  if (error) return false; // duplicate delivery from Meta -> ignore
  const { data: conv } = await db.from("inbox_conversations").select("unread_count").eq("id", convId).single();
  await db.from("inbox_conversations").update({
    last_message_at: at.toISOString(), last_inbound_at: at.toISOString(),
    needs_reply: true, status: "open", unread_count: (conv?.unread_count ?? 0) + 1,
    updated_at: new Date().toISOString(),
  }).eq("id", convId);
  return true;
}

export async function recordOutbound(convId: string, channel: string, body: string, sentBy: string, externalId: string | null, at = new Date()) {
  const { error } = await db.from("inbox_messages").insert({
    conversation_id: convId, channel, direction: "out", body, external_id: externalId,
    sent_by: sentBy, status: "sent", created_at: at.toISOString(),
  });
  if (error && externalId) return false; // echo of a message we already stored
  await db.from("inbox_conversations").update({
    last_message_at: at.toISOString(), last_outbound_at: at.toISOString(),
    needs_reply: false, unread_count: 0, ai_draft: null, ai_draft_source: null,
    updated_at: new Date().toISOString(),
  }).eq("id", convId);
  return true;
}

// ---------- sending ----------

export async function sendToChannel(channel: string, externalId: string, text: string): Promise<{ id: string | null; error?: string }> {
  const s = await secrets();
  if (channel === "whatsapp") {
    if (!s.wa_token || !s.wa_phone_number_id) return { id: null, error: "WhatsApp is not connected yet (Settings)." };
    const r = await fetch(`https://graph.facebook.com/${GRAPH_VER}/${s.wa_phone_number_id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s.wa_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: externalId, type: "text", text: { body: text } }),
    });
    const j = await r.json();
    if (!r.ok) return { id: null, error: j?.error?.message ?? `WhatsApp error ${r.status}` };
    return { id: j?.messages?.[0]?.id ?? null };
  }
  if (channel === "instagram") {
    if (!s.ig_token) return { id: null, error: "Instagram is not connected yet (Settings)." };
    const r = await fetch(`https://graph.instagram.com/${GRAPH_VER}/me/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s.ig_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: externalId }, message: { text } }),
    });
    const j = await r.json();
    if (!r.ok) return { id: null, error: j?.error?.message ?? `Instagram error ${r.status}` };
    return { id: j?.message_id ?? null };
  }
  if (channel === "tiktok") {
    if (!s.tiktok_token || !s.tiktok_business_id) return { id: null, error: "TikTok is not connected yet (waiting for TikTok approval)." };
    const r = await fetch("https://business-api.tiktok.com/open_api/v1.3/business/message/send/", {
      method: "POST",
      headers: { "Access-Token": s.tiktok_token, "Content-Type": "application/json" },
      body: JSON.stringify({
        business_id: s.tiktok_business_id, recipient_type: "CONVERSATION",
        recipient: externalId, message_type: "TEXT", text: { body: text },
      }),
    });
    const j = await r.json();
    if (!r.ok || (j?.code && j.code !== 0)) return { id: null, error: j?.message ?? `TikTok error ${r.status}` };
    return { id: j?.data?.message?.message_id ?? null };
  }
  return { id: null, error: "Unknown channel" };
}

// ---------- AI ----------

function slTime() {
  return new Date().toLocaleString("en-GB", { timeZone: "Asia/Colombo", weekday: "long", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
}

async function claude(system: string, user: string, maxTokens = 900): Promise<string> {
  const s = await secrets();
  if (!s.anthropic_key) throw new Error("Claude API key not set yet (Settings).");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": s.anthropic_key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: AI_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? `Claude error ${r.status}`);
  return (j.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
}

async function context(convId: string) {
  const [{ data: conv }, { data: msgs }, { data: answers }, { data: tone }, st] = await Promise.all([
    db.from("inbox_conversations").select("*, inbox_contacts(*)").eq("id", convId).single(),
    db.from("inbox_messages").select("direction,body,created_at").eq("conversation_id", convId).order("created_at", { ascending: false }).limit(20),
    db.from("inbox_answers").select("topic,answer").eq("active", true).order("sort"),
    db.from("inbox_tone_samples").select("sample").order("created_at", { ascending: false }).limit(15),
    settings(),
  ]);
  const history = (msgs ?? []).reverse().map((m) =>
    `${m.direction === "in" ? "CUSTOMER" : "US"} (${new Date(m.created_at).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}): ${m.body ?? ""}`).join("\n");
  const sheet = (answers ?? []).filter((a) => a.answer && !a.answer.startsWith("FILL IN"))
    .map((a) => `- ${a.topic}: ${a.answer}`).join("\n") || "(empty)";
  const toneText = (tone ?? []).map((t) => `"""${t.sample}"""`).join("\n") || "(none yet - write friendly, warm, short, professional)";
  const c = (conv as any)?.inbox_contacts ?? {};
  return { conv, history, sheet, toneText, st, customer: c.name || c.username || "the customer", channel: conv?.channel };
}

function baseSystem(ctx: Awaited<ReturnType<typeof context>>) {
  return `You help ${ctx.st.business_name || "Vincent Pelle"}, a Sri Lankan brand of handmade full-grain leather goods (wallets, belts, accessories), answer customer messages on ${ctx.channel}.
Current time in Sri Lanka: ${slTime()}.

ANSWER SHEET (the only source of facts like prices, delivery, policies):
${ctx.sheet}

HOW THE OWNER WRITES (match this tone, length, emoji use and language mix):
${ctx.toneText}

Rules:
- Never invent prices, stock, delivery dates, specs or policies. If a fact is not in the answer sheet or the chat, leave a clear placeholder like [PRICE] and say so in missing_info.
- Reply in the same language the customer used (English, Sinhala, Singlish, Tamil).
- Use a natural greeting that fits the time of day and whether this is the first reply. Don't greet again mid-conversation.
- Keep it short like a chat message, not an email.`;
}

function parseJson(t: string) {
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI gave no JSON");
  return JSON.parse(m[0]);
}

export async function triage(convId: string) {
  const ctx = await context(convId);
  const system = baseSystem(ctx) + `

Also judge priority:
- urgent: problem with an order, complaint, angry customer, wrong/damaged item, delivery issue, ready to buy now / asking how to pay, time-sensitive gift, bulk/corporate order.
- normal: product questions, prices, availability.
- low: thanks, emojis, "ok", spam.
Return ONLY JSON: {"priority":"urgent|normal|low","category":"2-3 words","reason":"one short line","needs_reply":true|false,"draft":"the reply text","from_answer_sheet":true|false,"missing_info":"what the owner must fill in, or empty"}`;
  const out = parseJson(await claude(system, `Conversation so far:\n${ctx.history}\n\nWrite the next reply from US.`));
  const draft = out.missing_info ? `${out.draft}` : out.draft;
  await db.from("inbox_conversations").update({
    priority: ["urgent", "normal", "low"].includes(out.priority) ? out.priority : "normal",
    category: out.category ?? null,
    ai_reason: out.missing_info ? `${out.reason} · Needs: ${out.missing_info}` : out.reason,
    ai_draft: draft, ai_draft_source: out.from_answer_sheet ? "answer_sheet" : "ai",
    needs_reply: out.needs_reply === false ? false : true,
    updated_at: new Date().toISOString(),
  }).eq("id", convId);

  // Optional: auto-send simple answer-sheet replies (off by default)
  if (ctx.st.auto_send_faq === "on" && out.from_answer_sheet && !out.missing_info && out.priority !== "urgent" && out.needs_reply !== false) {
    const { data: c } = await db.from("inbox_conversations").select("inbox_contacts(external_id)").eq("id", convId).single();
    const ext = (c as any)?.inbox_contacts?.external_id;
    const res = await sendToChannel(ctx.channel, ext, draft);
    if (res.id) await recordOutbound(convId, ctx.channel, draft, "auto", res.id);
  }
  return out;
}

export async function polish(convId: string, rough: string) {
  const ctx = await context(convId);
  const system = baseSystem(ctx) + `

The owner dictated a rough reply (may be messy speech-to-text, missing punctuation, or in Singlish). Turn it into the message he would send: fix grammar, add a proper greeting if needed, keep ALL his facts exactly (numbers, dates, prices), add nothing he didn't say except politeness. Return ONLY the final message text.`;
  return (await claude(system, `Conversation so far:\n${ctx.history}\n\nOwner's rough reply: ${rough}`, 600)).trim();
}
