// VP Inbox — customer messages from WhatsApp, Instagram and TikTok in one place.
const VERSION = "1.0.0";
const SUPABASE_URL = "https://tuyucejsutgjvfwwfexb.supabase.co";
const SUPABASE_KEY = "sb_publishable_igM1QeIxP5KQBKgf7fhn_A_wdFI3s3P";
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// Hours each app lets you reply after the customer's last message
const REPLY_WINDOW = { whatsapp: 24, instagram: 24, tiktok: 48 };
const CH_LABEL = { whatsapp: "WA", instagram: "IG", tiktok: "TT" };
const SECRETS = [
  ["anthropic_key", "Claude API key", "From console.anthropic.com → API keys"],
  ["meta_app_secret", "Meta app secret", "Meta developer app → App settings → Basic"],
  ["wa_token", "WhatsApp access token", "Permanent token from a System User in Business settings"],
  ["wa_phone_number_id", "WhatsApp phone number ID", "WhatsApp → API setup (a long number, not your phone number)"],
  ["ig_token", "Instagram access token", "Instagram → API setup with Instagram login → Generate token"],
  ["ig_app_secret", "Instagram app secret", "Instagram → API setup with Instagram login → App secret"],
  ["tiktok_token", "TikTok access token", "After TikTok approves messaging access"],
  ["tiktok_business_id", "TikTok business ID", "After TikTok approves messaging access"],
];

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const state = { convs: [], sel: null, statusF: "need", channelF: "", q: "", settings: {}, msgs: [] };

function toast(t) { const el = $("#toast"); el.textContent = t; el.classList.remove("hidden"); clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.add("hidden"), 2600); }

async function api(action, payload = {}) {
  const { data, error } = await sb.functions.invoke("inbox-api", { body: { action, ...payload } });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch {}
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

// ---------- time helpers ----------
const SL = "Asia/Colombo";
function dayKey(d) { return new Date(d).toLocaleDateString("en-CA", { timeZone: SL }); }
function dayLabel(d) {
  const k = dayKey(d), today = dayKey(Date.now()), yest = dayKey(Date.now() - 864e5);
  if (k === today) return "Today"; if (k === yest) return "Yesterday";
  return new Date(d).toLocaleDateString("en-GB", { timeZone: SL, weekday: "short", day: "numeric", month: "short" });
}
function clock(d) { return new Date(d).toLocaleTimeString("en-GB", { timeZone: SL, hour: "2-digit", minute: "2-digit" }); }
function ago(d) {
  const m = Math.max(0, Math.round((Date.now() - new Date(d)) / 6e4));
  if (m < 60) return `${m}m`; const h = Math.floor(m / 60); if (h < 24) return `${h}h`; return `${Math.floor(h / 24)}d`;
}

// ---------- auth ----------
async function boot() {
  $("#ver").textContent = VERSION;
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return show("login");
  const { data: isAdmin } = await sb.rpc("inbox_is_admin");
  if (!isAdmin) { await sb.auth.signOut(); $("#loginErr").textContent = "This login is not an admin."; return show("login"); }
  show("main");
  await loadSettings();
  await loadConvs();
  subscribe();
  setInterval(renderList, 60000); // keep waiting times fresh
}
function show(id) { $("#login").classList.toggle("hidden", id !== "login"); $("#main").classList.toggle("hidden", id !== "main"); }

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("#loginErr").textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
  if (error) { $("#loginErr").textContent = error.message; return; }
  boot();
});
$("#logoutBtn").onclick = async () => { await sb.auth.signOut(); location.reload(); };

// ---------- tabs ----------
$$(".tab").forEach((b) => b.onclick = () => {
  $$(".tab").forEach((x) => x.classList.toggle("active", x === b));
  $$(".tabpane").forEach((p) => p.classList.toggle("hidden", p.id !== "tab-" + b.dataset.tab));
  if (b.dataset.tab === "answers") loadAnswers();
  if (b.dataset.tab === "tone") loadTone();
  if (b.dataset.tab === "settings") loadConnections();
});

// ---------- inbox list ----------
async function loadSettings() {
  const { data } = await sb.from("inbox_settings").select("key,value");
  state.settings = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}
async function loadConvs() {
  const { data, error } = await sb.from("inbox_conversations")
    .select("*, inbox_contacts(name,username,phone,external_id)")
    .order("last_message_at", { ascending: false, nullsFirst: false }).limit(500);
  if (error) return toast(error.message);
  // last message snippet per conversation
  const ids = (data ?? []).map((c) => c.id);
  const snip = {};
  if (ids.length) {
    const { data: m } = await sb.from("inbox_messages").select("conversation_id,body,direction,created_at")
      .in("conversation_id", ids.slice(0, 300)).order("created_at", { ascending: false }).limit(1500);
    for (const x of m ?? []) if (!snip[x.conversation_id]) snip[x.conversation_id] = x;
  }
  state.convs = (data ?? []).map((c) => ({ ...c, last: snip[c.id] }));
  renderList();
  if (state.sel) { const c = state.convs.find((x) => x.id === state.sel); if (c) renderChatHead(c); }
}
function convName(c) { const k = c.inbox_contacts || {}; return k.name || (k.username ? "@" + k.username : k.phone || "Customer"); }
const PRI = { urgent: 0, normal: 1, low: 2 };

function renderList() {
  const late = Number(state.settings.urgent_after_hours || 3);
  let list = state.convs.filter((c) => {
    if (state.statusF === "need" && !c.needs_reply) return false;
    if (state.statusF === "done" && c.needs_reply) return false;
    if (state.channelF && c.channel !== state.channelF) return false;
    if (state.q) { const q = state.q.toLowerCase(); if (!(convName(c).toLowerCase().includes(q) || (c.last?.body || "").toLowerCase().includes(q))) return false; }
    return true;
  });
  const need = state.convs.filter((c) => c.needs_reply).length;
  $("#needCount").textContent = need; $("#needCount").classList.toggle("hidden", !need);
  document.title = need ? `(${need}) VP Inbox` : "VP Inbox";

  if (state.statusF === "need") {
    // Urgent first, then whoever has waited longest
    list.sort((a, b) => (PRI[a.priority] - PRI[b.priority]) || (new Date(a.last_inbound_at) - new Date(b.last_inbound_at)));
  }
  if (!list.length) { $("#convList").innerHTML = `<div class="empty-list">${state.statusF === "need" ? "All caught up ✓" : "Nothing here yet."}</div>`; return; }

  let html = "", lastDay = "";
  for (const c of list) {
    const t = c.last_inbound_at || c.last_message_at;
    const dk = t ? dayLabel(t) : "";
    if (state.statusF !== "need" && dk !== lastDay) { html += `<div class="day">${dk}</div>`; lastDay = dk; }
    const waitH = c.needs_reply && c.last_inbound_at ? (Date.now() - new Date(c.last_inbound_at)) / 36e5 : 0;
    html += `<div class="conv ${c.id === state.sel ? "sel" : ""}" data-id="${c.id}">
      <span class="dot ${c.needs_reply ? c.priority : ""}"></span>
      <div><div class="nm"><span class="ch ${c.channel}">${CH_LABEL[c.channel]}</span>${esc(convName(c))}</div>
        <div class="snip">${c.last ? (c.last.direction === "out" ? "You: " : "") + esc(c.last.body) : ""}</div>
        ${c.category ? `<div class="cat">${esc(c.category)}</div>` : ""}</div>
      <div class="right">${t ? `<span>${dayKey(t) === dayKey(Date.now()) ? clock(t) : dayLabel(t)}</span>` : ""}
        ${c.needs_reply ? `<span class="wait ${waitH >= late ? "late" : ""}">waiting ${ago(c.last_inbound_at)}</span>` : ""}
        ${c.unread_count ? `<span class="unread">${c.unread_count}</span>` : ""}</div>
    </div>`;
  }
  $("#convList").innerHTML = html;
  $$(".conv").forEach((el) => el.onclick = () => openConv(el.dataset.id));
}
$$("#statusChips .chip").forEach((b) => b.onclick = () => { $$("#statusChips .chip").forEach((x) => x.classList.toggle("active", x === b)); state.statusF = b.dataset.f; renderList(); });
$$("#channelChips .chip").forEach((b) => b.onclick = () => { $$("#channelChips .chip").forEach((x) => x.classList.toggle("active", x === b)); state.channelF = b.dataset.c; renderList(); });
$("#search").oninput = (e) => { state.q = e.target.value; renderList(); };

// ---------- chat ----------
async function openConv(id) {
  state.sel = id;
  const c = state.convs.find((x) => x.id === id);
  $("#chatEmpty").classList.add("hidden"); $("#chat").classList.remove("hidden");
  $(".inbox-layout").classList.add("open");
  $("#composeErr").textContent = "";
  renderChatHead(c);
  $("#replyText").value = c.ai_draft || "";
  renderList();
  await loadMsgs(id);
  if (c.unread_count) { await sb.from("inbox_conversations").update({ unread_count: 0 }).eq("id", id); c.unread_count = 0; renderList(); }
}
function renderChatHead(c) {
  const k = c.inbox_contacts || {};
  $("#chatName").textContent = convName(c);
  $("#chatMeta").textContent = [{ whatsapp: "WhatsApp", instagram: "Instagram", tiktok: "TikTok" }[c.channel], k.phone, k.username ? "@" + k.username : ""].filter(Boolean).join(" · ");
  // reply window
  const w = REPLY_WINDOW[c.channel] || 24;
  const left = c.last_inbound_at ? w - (Date.now() - new Date(c.last_inbound_at)) / 36e5 : w;
  const warn = $("#windowWarn");
  if (left <= 0) { warn.className = "warn bad"; warn.textContent = `The ${w}-hour reply window has closed. ${c.channel === "whatsapp" ? "Reply from the WhatsApp app instead, or wait for the customer to message again." : "Wait for the customer to message again."}`; }
  else if (left < 4) { warn.className = "warn"; warn.textContent = `Only ${Math.max(1, Math.floor(left * 60))} minutes left to reply here.`; if (left >= 1) warn.textContent = `Only ${left.toFixed(1)} hours left to reply here.`; }
  else warn.className = "warn hidden";
  // AI box
  const box = $("#aiBox");
  if (c.ai_reason || c.category) {
    box.classList.remove("hidden");
    $("#aiTag").className = "tag " + c.priority; $("#aiTag").textContent = c.priority;
    $("#aiReason").textContent = [c.category, c.ai_reason].filter(Boolean).join(" — ") + (c.ai_draft_source === "answer_sheet" ? " · from answer sheet" : "");
  } else box.classList.add("hidden");
}
async function loadMsgs(id) {
  const { data } = await sb.from("inbox_messages").select("*").eq("conversation_id", id).order("created_at").limit(300);
  if (state.sel !== id) return;
  state.msgs = data ?? [];
  let html = "", lastDay = "";
  for (const m of state.msgs) {
    const dk = dayLabel(m.created_at);
    if (dk !== lastDay) { html += `<div class="daysep">${dk}</div>`; lastDay = dk; }
    const via = m.direction === "out" && m.sent_by !== "dashboard" ? ` · ${m.sent_by === "auto" ? "auto" : "from phone"}` : "";
    const st = m.direction === "out" && m.status && m.status !== "sent" ? ` · ${m.status}` : "";
    html += `<div class="msg ${m.direction} ${m.status === "failed" ? "failed" : ""}">${esc(m.body)}<span class="t">${clock(m.created_at)}${via}${st}${m.error ? " · " + esc(m.error) : ""}</span></div>`;
  }
  const box = $("#messages"); box.innerHTML = html; box.scrollTop = box.scrollHeight;
}
$("#backBtn").onclick = () => { $(".inbox-layout").classList.remove("open"); state.sel = null; renderList(); };

function busy(btn, on) { btn.disabled = on; }
$("#sendBtn").onclick = async () => {
  const text = $("#replyText").value.trim(); if (!text || !state.sel) return;
  const b = $("#sendBtn"); busy(b, true); $("#composeErr").textContent = "";
  try {
    await api("send", { conversation_id: state.sel, text, save_tone: $("#saveTone").checked });
    $("#replyText").value = ""; $("#saveTone").checked = false; toast("Sent ✓");
    await loadMsgs(state.sel); await loadConvs();
  } catch (e) { $("#composeErr").textContent = e.message; }
  busy(b, false);
};
$("#polishBtn").onclick = async () => {
  const rough = $("#replyText").value.trim(); if (!rough) { $("#composeErr").textContent = "Say or type what you want to reply first."; return; }
  const b = $("#polishBtn"); busy(b, true); $("#composeErr").textContent = "";
  try { const r = await api("polish", { conversation_id: state.sel, rough }); $("#replyText").value = r.text; }
  catch (e) { $("#composeErr").textContent = e.message; }
  busy(b, false);
};
$("#draftBtn").onclick = async () => {
  const b = $("#draftBtn"); busy(b, true); $("#composeErr").textContent = "";
  try { const r = await api("redraft", { conversation_id: state.sel }); $("#replyText").value = r.draft || ""; await loadConvs(); }
  catch (e) { $("#composeErr").textContent = e.message; }
  busy(b, false);
};
$("#doneBtn").onclick = async () => {
  if (!state.sel) return;
  await api("mark_done", { conversation_id: state.sel }); toast("Marked done"); await loadConvs();
};

// ---------- dictation ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false;
$("#micBtn").onclick = () => {
  if (!SR) { $("#composeErr").textContent = "Voice isn't supported in this browser. Tap the text box and use your keyboard's 🎤 instead, then press Polish."; $("#replyText").focus(); return; }
  if (listening) { rec.stop(); return; }
  rec = new SR(); rec.lang = "en-LK"; rec.interimResults = true; rec.continuous = true;
  // If the box still holds the AI draft, start fresh; otherwise add to what's typed
  const cur = $("#replyText").value.trim();
  const draft = (state.convs.find((x) => x.id === state.sel)?.ai_draft || "").trim();
  const before = cur && cur !== draft ? cur : "";
  let finalText = before ? before + " " : "";
  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finalText += e.results[i][0].transcript + " ";
      else interim += e.results[i][0].transcript;
    }
    $("#replyText").value = (finalText + interim).trim();
  };
  rec.onend = () => {
    listening = false; $("#micBtn").classList.remove("listening"); $("#micBtn span").textContent = "Speak";
    if ($("#replyText").value.trim()) $("#polishBtn").click(); // auto-polish after speaking
  };
  rec.onerror = (e) => { $("#composeErr").textContent = "Mic: " + e.error; };
  $("#replyText").value = finalText.trim();
  rec.start(); listening = true; $("#micBtn").classList.add("listening"); $("#micBtn span").textContent = "Stop";
};

// ---------- realtime ----------
function subscribe() {
  sb.channel("inbox")
    .on("postgres_changes", { event: "*", schema: "public", table: "inbox_conversations" }, () => debounceLoad())
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "inbox_messages" }, (p) => {
      if (p.new.conversation_id === state.sel) loadMsgs(state.sel);
      if (p.new.direction === "in") ping();
      debounceLoad();
    })
    .subscribe();
}
let _dl; function debounceLoad() { clearTimeout(_dl); _dl = setTimeout(async () => {
  const prevDraft = state.convs.find((c) => c.id === state.sel)?.ai_draft;
  await loadConvs();
  const c = state.convs.find((x) => x.id === state.sel);
  // drop in a fresh AI draft if the box is empty or still holds the old draft
  if (c && c.ai_draft && ($("#replyText").value.trim() === "" || $("#replyText").value === prevDraft)) $("#replyText").value = c.ai_draft;
}, 400); }
function ping() { try { const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(); o.connect(g); g.connect(a.destination); o.frequency.value = 880; g.gain.value = .05; o.start(); o.stop(a.currentTime + .15); } catch {} }

// ---------- answer sheet ----------
async function loadAnswers() {
  const { data } = await sb.from("inbox_answers").select("*").order("sort").order("created_at");
  $("#answersList").innerHTML = (data ?? []).map((a) => `
    <div class="answer ${a.answer.startsWith("FILL IN") ? "fill" : ""}" data-id="${a.id}">
      <input class="topic" value="${esc(a.topic)}" placeholder="Topic (e.g. Delivery charges)">
      <textarea class="ans" rows="3" placeholder="The answer, in plain words">${esc(a.answer.startsWith("FILL IN") ? "" : a.answer)}</textarea>
      <div class="row"><label class="row"><input type="checkbox" class="act" ${a.active ? "checked" : ""}> Use this</label>
        <span style="flex:1"></span><button class="btn ghost sm del">Delete</button><button class="btn gold sm save">Save</button></div>
    </div>`).join("");
  $$("#answersList .answer").forEach((el) => {
    const id = el.dataset.id;
    el.querySelector(".save").onclick = async () => {
      const answer = el.querySelector(".ans").value.trim() || "FILL IN";
      const { error } = await sb.from("inbox_answers").update({ topic: el.querySelector(".topic").value.trim(), answer, active: el.querySelector(".act").checked }).eq("id", id);
      toast(error ? error.message : "Saved ✓"); el.classList.toggle("fill", answer === "FILL IN");
    };
    el.querySelector(".del").onclick = async () => {
      if (!confirm("Delete this topic? This can't be undone.")) return;
      await sb.from("inbox_answers").delete().eq("id", id); loadAnswers();
    };
  });
}
$("#addAnswer").onclick = async () => { await sb.from("inbox_answers").insert({ topic: "New topic", answer: "FILL IN", sort: 99 }); loadAnswers(); };

// ---------- tone ----------
async function loadTone() {
  const { data } = await sb.from("inbox_tone_samples").select("*").order("created_at", { ascending: false });
  $("#toneList").innerHTML = (data ?? []).map((t) => `<div class="tone-item"><div>${esc(t.sample)}</div><button class="btn ghost sm" data-id="${t.id}">Remove</button></div>`).join("") || `<p class="muted">No examples yet.</p>`;
  $$("#toneList button").forEach((b) => b.onclick = async () => { if (!confirm("Remove this example?")) return; await sb.from("inbox_tone_samples").delete().eq("id", b.dataset.id); loadTone(); });
}
$("#addTone").onclick = async () => {
  const v = $("#toneNew").value.trim(); if (!v) return;
  const { error } = await sb.from("inbox_tone_samples").insert({ sample: v });
  if (error) return toast(error.message); $("#toneNew").value = ""; loadTone();
};

// ---------- settings ----------
async function loadConnections() {
  $("#autoSend").checked = state.settings.auto_send_faq === "on";
  $("#lateHours").value = state.settings.urgent_after_hours || 3;
  let st;
  try { st = await api("status"); } catch (e) { $("#secretsCard").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  $("#webhookUrl").textContent = st.webhook_url; $("#verifyToken").textContent = st.verify_token;
  $("#secretsCard").innerHTML = `<h3>Keys</h3>` + SECRETS.map(([k, label, hint]) => `
    <div class="secret">
      <div class="lbl"><span>${label}</span><span class="${st.set[k] ? "ok" : "no"}">${st.set[k] ? "✓ saved" : "not set"}</span></div>
      <input type="password" data-k="${k}" placeholder="${esc(hint)}" autocomplete="off">
      <button class="btn ghost sm" data-save="${k}">Save</button>
    </div>`).join("") + `<button id="testAi" class="btn ghost sm" style="justify-self:start">Test Claude key</button>`;
  $$("[data-save]").forEach((b) => b.onclick = async () => {
    const k = b.dataset.save, inp = document.querySelector(`input[data-k="${k}"]`);
    if (!inp.value.trim()) return toast("Paste a value first");
    try { await api("set_secret", { name: k, value: inp.value }); inp.value = ""; toast("Saved ✓"); loadConnections(); } catch (e) { toast(e.message); }
  });
  $("#testAi").onclick = async () => { try { await api("test_ai"); toast("Claude key works ✓"); } catch (e) { toast("Claude: " + e.message); } };
}
$$("[data-copy]").forEach((b) => b.onclick = () => { navigator.clipboard.writeText($("#" + b.dataset.copy).textContent); toast("Copied"); });
$("#saveAuto").onclick = async () => {
  const rows = [{ key: "auto_send_faq", value: $("#autoSend").checked ? "on" : "off" }, { key: "urgent_after_hours", value: String($("#lateHours").value || 3) }];
  const { error } = await sb.from("inbox_settings").upsert(rows);
  if (error) return toast(error.message); await loadSettings(); renderList(); toast("Saved ✓");
};

boot();
