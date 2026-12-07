// VP Inbox — customer messages from WhatsApp, Instagram and TikTok in one place.
const VERSION = "2.0.1";
const SUPABASE_URL = "https://tuyucejsutgjvfwwfexb.supabase.co";
const SUPABASE_KEY = "sb_publishable_igM1QeIxP5KQBKgf7fhn_A_wdFI3s3P";
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// Hours each app lets you reply after the customer's last message
const REPLY_WINDOW = { whatsapp: 24, instagram: 24, tiktok: 48 };
const CH = { whatsapp: ["WA", "WhatsApp"], instagram: ["IG", "Instagram"], tiktok: ["TT", "TikTok"] };
const PAGES = { inbox: "Inbox", answers: "Answer sheet", tone: "My tone", settings: "Settings" };
const SECRETS = [
  ["anthropic_key", "Claude API key", "From console.anthropic.com → API Keys"],
  ["meta_app_secret", "Meta app secret", "Meta developer app → App settings → Basic"],
  ["wa_token", "WhatsApp access token", "Permanent token from a System User"],
  ["wa_phone_number_id", "WhatsApp phone number ID", "WhatsApp → API setup (long number)"],
  ["ig_token", "Instagram access token", "Instagram → API setup → Generate token"],
  ["ig_app_secret", "Instagram app secret", "Instagram → API setup → App secret"],
  ["tiktok_token", "TikTok access token", "After TikTok approves messaging"],
  ["tiktok_business_id", "TikTok business ID", "After TikTok approves messaging"],
];

// Line icons, same style as the factory app
const ICONS = {
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/><path d="M8 7h7"/>',
  pen: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17l.7 1.8 1.8.7-1.8.7L19 22l-.7-1.8-1.8-.7 1.8-.7z"/>',
  redo: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
  send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
};
function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}
function paintIcons(root = document) { root.querySelectorAll("i[data-icon]").forEach((el) => { el.outerHTML = icon(el.dataset.icon, el.closest(".search") ? 18 : 20); }); }

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const isPhone = () => !matchMedia("(min-width: 960px)").matches;

const state = { page: "inbox", convs: [], sel: null, statusF: "need", channelF: "", q: "", settings: {}, msgs: [] };

function toast(t, kind = "") {
  const el = document.createElement("div"); el.className = "toast " + kind; el.textContent = t;
  $("#toasts").appendChild(el); setTimeout(() => el.remove(), 2800);
}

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

// ---------- time ----------
const SL = "Asia/Colombo";
const dayKey = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: SL });
function dayLabel(d) {
  const k = dayKey(d);
  if (k === dayKey(Date.now())) return "Today";
  if (k === dayKey(Date.now() - 864e5)) return "Yesterday";
  return new Date(d).toLocaleDateString("en-GB", { timeZone: SL, weekday: "short", day: "numeric", month: "short" });
}
const clock = (d) => new Date(d).toLocaleTimeString("en-GB", { timeZone: SL, hour: "2-digit", minute: "2-digit" });
function ago(d) {
  const m = Math.max(0, Math.round((Date.now() - new Date(d)) / 6e4));
  if (m < 60) return `${m}m`; const h = Math.floor(m / 60); if (h < 24) return `${h}h`; return `${Math.floor(h / 24)}d`;
}

// ---------- theme ----------
function getTheme() { try { return localStorage.getItem("vp-inbox-theme") || "system"; } catch { return "system"; } }
function setTheme(t) {
  try { localStorage.setItem("vp-inbox-theme", t); } catch {}
  const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  $$("#themeTabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
}
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (getTheme() === "system") setTheme("system"); });
$$("#themeTabs button").forEach((b) => b.onclick = () => setTheme(b.dataset.t));

// ---------- auth ----------
async function boot() {
  paintIcons();
  $("#ver").textContent = VERSION;
  setTheme(getTheme());
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return show("login");
  const { data: isAdmin } = await sb.rpc("inbox_is_admin");
  if (!isAdmin) { await sb.auth.signOut(); $("#loginErr").textContent = "This login is not an admin."; return show("login"); }
  $("#whoEmail").textContent = session.user.email || "";
  show("shell");
  go("inbox");
  await loadSettings();
  await loadConvs();
  subscribe();
  setInterval(() => { renderList(); if (state.sel) renderChatHead(); }, 60000);
}
function show(id) { $("#login").classList.toggle("hidden", id !== "login"); $("#shell").classList.toggle("hidden", id !== "shell"); }

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("#loginErr").textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
  if (error) { $("#loginErr").textContent = error.message; return; }
  boot();
});
$$("[data-logout]").forEach((b) => b.onclick = async () => { await sb.auth.signOut(); location.reload(); });

// ---------- navigation ----------
function go(page) {
  state.page = page;
  $$("[data-go]").forEach((b) => b.classList.toggle("active", b.dataset.go === page));
  $$(".page").forEach((p) => p.classList.toggle("hidden", p.id !== "page-" + page));
  if (page !== "inbox") closeChat(false);
  setTop();
  window.scrollTo(0, 0);
  if (page === "answers") loadAnswers();
  if (page === "tone") loadTone();
  if (page === "settings") loadConnections();
}
$$("[data-go]").forEach((b) => b.onclick = () => go(b.dataset.go));

/** Top bar: page title, or (on a phone, inside a chat) back + customer name + Mark done. */
function setTop() {
  const inChat = state.page === "inbox" && state.sel && isPhone();
  document.body.classList.toggle("in-chat", Boolean(inChat));
  $("#backBtn").classList.toggle("hidden", !inChat);
  $("#topMark").classList.toggle("hidden", Boolean(inChat));
  $("#topAction").innerHTML = inChat ? `<button class="btn small" data-done>Done</button>` : "";
  $$("#topAction [data-done]").forEach((b) => b.onclick = markDone);
  const c = state.convs.find((x) => x.id === state.sel);
  if (inChat && c) {
    $("#topTitle").textContent = convName(c);
    $("#topSub").textContent = chatMeta(c);
    $("#topSub").classList.remove("hidden");
  } else {
    $("#topTitle").textContent = PAGES[state.page];
    $("#topSub").classList.add("hidden");
  }
}
addEventListener("resize", () => setTop());
$("#backBtn").onclick = () => closeChat(true);
function closeChat(render) {
  state.sel = null;
  $("#chat").classList.add("hidden"); $("#chatEmpty").classList.remove("hidden");
  setTop();
  if (render) renderList();
}

// ---------- inbox list ----------
async function loadSettings() {
  const { data } = await sb.from("inbox_settings").select("key,value");
  state.settings = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}
async function loadConvs() {
  const { data, error } = await sb.from("inbox_conversations")
    .select("*, inbox_contacts(name,username,phone,external_id)")
    .order("last_message_at", { ascending: false, nullsFirst: false }).limit(500);
  if (error) return toast(error.message, "bad");
  const ids = (data ?? []).map((c) => c.id);
  const snip = {};
  if (ids.length) {
    const { data: m } = await sb.from("inbox_messages").select("conversation_id,body,direction,created_at")
      .in("conversation_id", ids.slice(0, 300)).order("created_at", { ascending: false }).limit(1500);
    for (const x of m ?? []) if (!snip[x.conversation_id]) snip[x.conversation_id] = x;
  }
  state.convs = (data ?? []).map((c) => ({ ...c, last: snip[c.id] }));
  renderList();
  if (state.sel) { renderChatHead(); setTop(); }
}
const convName = (c) => { const k = c.inbox_contacts || {}; return k.name || (k.username ? "@" + k.username : k.phone || "Customer"); };
const chatMeta = (c) => { const k = c.inbox_contacts || {}; return [CH[c.channel]?.[1], k.phone, k.username ? "@" + k.username : ""].filter(Boolean).join(" · "); };
const PRI = { urgent: 0, normal: 1, low: 2 };

function renderList() {
  const late = Number(state.settings.urgent_after_hours || 3);
  const list = state.convs.filter((c) => {
    if (state.statusF === "need" && !c.needs_reply) return false;
    if (state.statusF === "done" && c.needs_reply) return false;
    if (state.channelF && c.channel !== state.channelF) return false;
    if (state.q) { const q = state.q.toLowerCase(); if (!(convName(c).toLowerCase().includes(q) || (c.last?.body || "").toLowerCase().includes(q))) return false; }
    return true;
  });
  const need = state.convs.filter((c) => c.needs_reply).length;
  $$("[data-count]").forEach((el) => { el.textContent = need; el.classList.toggle("hidden", !need); });
  document.title = need ? `(${need}) VP Inbox` : "Vincent Pelle · Inbox";

  if (state.statusF === "need") list.sort((a, b) => (PRI[a.priority] - PRI[b.priority]) || (new Date(a.last_inbound_at) - new Date(b.last_inbound_at)));
  if (!list.length) {
    $("#convList").innerHTML = state.statusF === "need"
      ? `<div class="empty"><b>All caught up</b>No one is waiting for a reply.</div>`
      : `<div class="empty"><b>Nothing here yet</b>Messages appear here as customers write in.</div>`;
    return;
  }
  let html = "", lastDay = "";
  for (const c of list) {
    const t = c.last_inbound_at || c.last_message_at;
    const dk = t ? dayLabel(t) : "";
    if (state.statusF !== "need" && dk !== lastDay) { html += `<div class="day">${dk}</div>`; lastDay = dk; }
    const waitH = c.needs_reply && c.last_inbound_at ? (Date.now() - new Date(c.last_inbound_at)) / 36e5 : 0;
    html += `<button class="conv ${c.id === state.sel ? "sel" : ""}" data-id="${c.id}">
      <span class="dot ${c.needs_reply ? c.priority : ""}"></span>
      <span style="min-width:0"><span class="nm"><span class="badge ch-${c.channel}">${CH[c.channel]?.[0] ?? ""}</span><span>${esc(convName(c))}</span></span>
        <span class="snip">${c.last ? (c.last.direction === "out" ? "You: " : "") + esc(c.last.body) : ""}</span>
        ${c.category ? `<span class="cat" style="display:block">${esc(c.category)}</span>` : ""}</span>
      <span class="right">${t ? `<span>${dayKey(t) === dayKey(Date.now()) ? clock(t) : dayLabel(t)}</span>` : ""}
        ${c.needs_reply ? `<span class="badge ${waitH >= late ? "solid-bad" : "warn"}">${ago(c.last_inbound_at)}</span>` : ""}
        ${c.unread_count ? `<span class="unread">${c.unread_count}</span>` : ""}</span>
    </button>`;
  }
  $("#convList").innerHTML = html;
  $$(".conv").forEach((el) => el.onclick = () => openConv(el.dataset.id));
}
$$("#statusTabs button").forEach((b) => b.onclick = () => { $$("#statusTabs button").forEach((x) => x.classList.toggle("on", x === b)); state.statusF = b.dataset.f; renderList(); });
$$("#channelTabs button").forEach((b) => b.onclick = () => { $$("#channelTabs button").forEach((x) => x.classList.toggle("on", x === b)); state.channelF = b.dataset.c; renderList(); });
$("#search").oninput = (e) => { state.q = e.target.value; renderList(); };

// ---------- chat ----------
async function openConv(id) {
  state.sel = id;
  const c = state.convs.find((x) => x.id === id);
  $("#chatEmpty").classList.add("hidden"); $("#chat").classList.remove("hidden");
  $("#composeErr").textContent = "";
  $("#replyText").value = c.ai_draft || "";
  renderChatHead(); setTop(); renderList();
  await loadMsgs(id);
  if (c.unread_count) { await sb.from("inbox_conversations").update({ unread_count: 0 }).eq("id", id); c.unread_count = 0; renderList(); }
}
function renderChatHead() {
  const c = state.convs.find((x) => x.id === state.sel); if (!c) return;
  $("#chatName").textContent = convName(c);
  $("#chatMeta").textContent = chatMeta(c);
  const w = REPLY_WINDOW[c.channel] || 24;
  const left = c.last_inbound_at ? w - (Date.now() - new Date(c.last_inbound_at)) / 36e5 : w;
  const warn = $("#windowWarn");
  if (left <= 0) {
    warn.className = "notice bad";
    warn.textContent = `The ${w}-hour reply window has closed. ${c.channel === "whatsapp" ? "Reply from the WhatsApp app instead, or wait for the customer to message again." : "Wait for the customer to message again."}`;
  } else if (left < 4) {
    warn.className = "notice warn";
    warn.textContent = left >= 1 ? `Only ${left.toFixed(1)} hours left to reply here.` : `Only ${Math.max(1, Math.floor(left * 60))} minutes left to reply here.`;
  } else warn.className = "notice warn hidden";
  warn.style.margin = "10px 14px 0";
  if (c.ai_reason || c.category) {
    $("#aiLine").classList.remove("hidden");
    $("#aiTag").className = "badge " + ({ urgent: "solid-bad", normal: "warn", low: "" }[c.priority] ?? "");
    $("#aiTag").textContent = c.priority;
    $("#aiReason").textContent = [c.category, c.ai_reason].filter(Boolean).join(" — ") + (c.ai_draft_source === "answer_sheet" ? " · from answer sheet" : "");
  } else $("#aiLine").classList.add("hidden");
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

const busy = (btn, on) => { btn.disabled = on; };
$("#sendBtn").onclick = async () => {
  const text = $("#replyText").value.trim(); if (!text || !state.sel) return;
  const b = $("#sendBtn"); busy(b, true); $("#composeErr").textContent = "";
  try {
    await api("send", { conversation_id: state.sel, text, save_tone: $("#saveTone").checked });
    $("#replyText").value = ""; $("#saveTone").checked = false; toast("Sent", "good");
    await loadMsgs(state.sel); await loadConvs();
  } catch (e) { $("#composeErr").textContent = e.message; }
  busy(b, false);
};
$("#polishBtn").onclick = async () => {
  const rough = $("#replyText").value.trim();
  if (!rough) { $("#composeErr").textContent = "Say or type what you want to reply first."; return; }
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
async function markDone() {
  if (!state.sel) return;
  try { await api("mark_done", { conversation_id: state.sel }); toast("Marked done", "good"); } catch (e) { return toast(e.message, "bad"); }
  if (isPhone()) closeChat(false);
  await loadConvs();
}
$$("[data-done]").forEach((b) => b.onclick = markDone);

// ---------- dictation ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false;
$("#micBtn").onclick = () => {
  if (!SR) { $("#composeErr").textContent = "Voice isn't supported in this browser. Tap the text box and use your keyboard's mic instead, then tap Polish."; $("#replyText").focus(); return; }
  if (listening) { rec.stop(); return; }
  rec = new SR(); rec.lang = "en-LK"; rec.interimResults = true; rec.continuous = true;
  // if the box still holds the AI draft, start fresh; otherwise add to what's typed
  const cur = $("#replyText").value.trim();
  const draft = (state.convs.find((x) => x.id === state.sel)?.ai_draft || "").trim();
  let finalText = cur && cur !== draft ? cur + " " : "";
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
    if ($("#replyText").value.trim()) $("#polishBtn").click(); // tidy it up in your tone straight away
  };
  rec.onerror = (e) => { $("#composeErr").textContent = "Mic: " + e.error; };
  $("#replyText").value = finalText.trim();
  rec.start(); listening = true; $("#micBtn").classList.add("listening"); $("#micBtn span").textContent = "Stop";
};

// ---------- live updates ----------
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
let _dl;
function debounceLoad() {
  clearTimeout(_dl);
  _dl = setTimeout(async () => {
    const prevDraft = state.convs.find((c) => c.id === state.sel)?.ai_draft;
    await loadConvs();
    const c = state.convs.find((x) => x.id === state.sel);
    if (c && c.ai_draft && ($("#replyText").value.trim() === "" || $("#replyText").value === prevDraft)) $("#replyText").value = c.ai_draft;
  }, 400);
}
function ping() { try { const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(); o.connect(g); g.connect(a.destination); o.frequency.value = 880; g.gain.value = 0.05; o.start(); o.stop(a.currentTime + 0.15); } catch {} }

// ---------- answer sheet ----------
async function loadAnswers() {
  const { data } = await sb.from("inbox_answers").select("*").order("sort").order("created_at");
  $("#answersList").innerHTML = (data ?? []).map((a) => {
    const empty = a.answer.startsWith("FILL IN");
    return `<div class="panel ${empty ? "draft" : ""}" data-id="${a.id}"><div class="panel-body">
      <label class="field"><span class="lab">Topic</span><input class="input topic" value="${esc(a.topic)}"></label>
      <label class="field"><span class="lab">Answer${empty ? '<span style="color:var(--warn)">Empty</span>' : ""}</span>
        <textarea class="textarea ans" rows="3" placeholder="The answer, in plain words">${esc(empty ? "" : a.answer)}</textarea></label>
      <div class="answer-foot">
        <label class="check"><input type="checkbox" class="act" ${a.active ? "checked" : ""}> Use this</label>
        <span class="grow"></span>
        <button class="btn quiet small danger del">Delete</button>
        <button class="btn primary small save">Save</button>
      </div></div></div>`;
  }).join("");
  $$("#answersList [data-id]").forEach((el) => {
    const id = el.dataset.id;
    el.querySelector(".save").onclick = async () => {
      const answer = el.querySelector(".ans").value.trim() || "FILL IN";
      const { error } = await sb.from("inbox_answers").update({ topic: el.querySelector(".topic").value.trim(), answer, active: el.querySelector(".act").checked }).eq("id", id);
      if (error) return toast(error.message, "bad");
      toast("Saved", "good"); el.classList.toggle("draft", answer === "FILL IN");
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
  $("#toneList").innerHTML = (data ?? []).map((t) => `<div class="tone-item"><div>${esc(t.sample)}</div><button class="btn quiet small danger" data-id="${t.id}">Remove</button></div>`).join("")
    || `<div class="empty"><b>No examples yet</b>Add a few of your real replies above.</div>`;
  $$("#toneList [data-id]").forEach((b) => b.onclick = async () => { if (!confirm("Remove this example?")) return; await sb.from("inbox_tone_samples").delete().eq("id", b.dataset.id); loadTone(); });
}
$("#addTone").onclick = async () => {
  const v = $("#toneNew").value.trim(); if (!v) return;
  const { error } = await sb.from("inbox_tone_samples").insert({ sample: v });
  if (error) return toast(error.message, "bad");
  $("#toneNew").value = ""; toast("Added", "good"); loadTone();
};

// ---------- settings ----------
async function loadConnections() {
  setTheme(getTheme());
  $("#autoSend").setAttribute("aria-checked", state.settings.auto_send_faq === "on" ? "true" : "false");
  $("#lateHours").value = state.settings.urgent_after_hours || 3;
  let st;
  try { st = await api("status"); } catch (e) { $("#secretsBody").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  $("#webhookUrl").textContent = st.webhook_url; $("#verifyToken").textContent = st.verify_token;
  $("#secretsBody").innerHTML = SECRETS.map(([k, label, hint]) => `
    <div class="field"><span class="lab">${label}<span class="${st.set[k] ? "ok" : "no"}">${st.set[k] ? "✓ Saved" : "Not set"}</span></span>
      <div class="secret-row"><input class="input" type="password" data-k="${k}" placeholder="${esc(hint)}" autocomplete="off">
      <button class="btn small" data-save="${k}">Save</button></div></div>`).join("")
    + `<button id="testAi" class="btn small" style="align-self:flex-start">Test Claude key</button>`;
  $$("[data-save]").forEach((b) => b.onclick = async () => {
    const k = b.dataset.save, inp = document.querySelector(`input[data-k="${k}"]`);
    if (!inp.value.trim()) return toast("Paste a value first");
    try { await api("set_secret", { name: k, value: inp.value }); inp.value = ""; toast("Saved", "good"); loadConnections(); } catch (e) { toast(e.message, "bad"); }
  });
  $("#testAi").onclick = async () => { try { await api("test_ai"); toast("Claude key works", "good"); } catch (e) { toast("Claude: " + e.message, "bad"); } };
}
$("#autoSend").onclick = () => { const b = $("#autoSend"); b.setAttribute("aria-checked", b.getAttribute("aria-checked") === "true" ? "false" : "true"); };
$$("[data-copy]").forEach((b) => b.onclick = () => { navigator.clipboard.writeText($("#" + b.dataset.copy).textContent); toast("Copied"); });
$("#saveAuto").onclick = async () => {
  const rows = [
    { key: "auto_send_faq", value: $("#autoSend").getAttribute("aria-checked") === "true" ? "on" : "off" },
    { key: "urgent_after_hours", value: String($("#lateHours").value || 3) },
  ];
  const { error } = await sb.from("inbox_settings").upsert(rows);
  if (error) return toast(error.message, "bad");
  await loadSettings(); renderList(); toast("Saved", "good");
};

boot();
