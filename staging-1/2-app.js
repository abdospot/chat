// شات — تطبيق محادثات بحسابات (اسم مستخدم + كلمة سر)
// البيانات على Supabase (Auth + Postgres) وكل محادثة مقفولة على طرفيها بقواعد RLS.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { supabaseConfig } from "./supabase-config.js";

if (!supabaseConfig || !supabaseConfig.url || !supabaseConfig.anonKey) {
  document.body.innerHTML = '<div class="empty" style="padding-top:60px"><b>الإعداد لسه مش جاهز</b>لسه بيربط التطبيق بقاعدة البيانات.</div>';
  throw new Error("supabase config missing");
}

const EMAIL_DOMAIN = "chat.abdospot.app";
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

const $ = (id) => document.getElementById(id);
const el = {
  authScreen: $("authScreen"), mainScreen: $("mainScreen"), chatScreen: $("chatScreen"),
  tabLogin: $("tabLogin"), tabSignup: $("tabSignup"), authForm: $("authForm"),
  username: $("username"), displayName: $("displayName"), password: $("password"),
  nameField: $("nameField"), pwHint: $("pwHint"), authSubmit: $("authSubmit"), authMsg: $("authMsg"),
  meAvatar: $("meAvatar"), meLine: $("meLine"), logoutBtn: $("logoutBtn"),
  chatList: $("chatList"), newChatBtn: $("newChatBtn"),
  backBtn: $("backBtn"), peerAvatar: $("peerAvatar"), peerTitle: $("peerTitle"), peerUser: $("peerUser"),
  thread: $("thread"), input: $("input"), sendBtn: $("sendBtn")
};

const sb = createClient(supabaseConfig.url, supabaseConfig.anonKey);

let mode = "login";
let me = null;                 // {uid, username, displayName}
let listChannel = null;
let threadChannel = null;
let openConvId = null;
let convCache = new Map();     // id -> conversation row

/* ---------------- helpers ---------------- */
const normUser = (v) => (v || "").trim().toLowerCase();
const emailFor = (u) => `${u}@${EMAIL_DOMAIN}`;
const initials = (name) => (name || "؟").trim().charAt(0).toUpperCase();

function setMsg(text, kind) {
  el.authMsg.textContent = text || "";
  el.authMsg.className = "msg" + (kind ? " " + kind : "");
}

function toast(text) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

function fmtTime(v) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d)) return "";
  return d.toLocaleTimeString("ar-EG-u-nu-latn", { hour: "2-digit", minute: "2-digit" });
}

function fmtDay(v) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d)) return "";
  const today = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, today)) return "النهاردة";
  const y = new Date(today); y.setDate(y.getDate() - 1);
  if (same(d, y)) return "امبارح";
  return d.toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric" });
}

function appError(err) {
  const msg = (err && (err.message || err.error_description || err.msg)) || "";
  const code = (err && (err.code || err.status)) || "";
  if (/already registered|already been registered|duplicate key.*profiles_username/i.test(msg))
    return "اسم المستخدم ده متاخد، اختار اسم تاني";
  if (/invalid login credentials/i.test(msg)) return "اسم المستخدم أو كلمة السر غلط";
  if (/password should be at least/i.test(msg)) return "كلمة السر قصيرة، 6 حروف أو أرقام على الأقل";
  if (/rate limit|too many/i.test(msg)) return "محاولات كتير، استنى دقيقة وجرب تاني";
  if (/row-level security|permission denied|42501/i.test(msg + " " + code)) return "مش مسموح بالعملية دي";
  if (/failed to fetch|network/i.test(msg)) return "في مشكلة في الاتصال بالنت";
  return "حصلت مشكلة، جرب تاني";
}

/* ---------------- auth screens ---------------- */
function setMode(next) {
  mode = next;
  const isLogin = next === "login";
  el.tabLogin.classList.toggle("on", isLogin);
  el.tabSignup.classList.toggle("on", !isLogin);
  el.nameField.classList.toggle("hidden", isLogin);
  el.authSubmit.textContent = isLogin ? "دخول" : "إنشاء الحساب";
  el.password.autocomplete = isLogin ? "current-password" : "new-password";
  setMsg("");
}
el.tabLogin.addEventListener("click", () => setMode("login"));
el.tabSignup.addEventListener("click", () => setMode("signup"));

el.authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  setMsg("");
  const username = normUser(el.username.value);
  const pass = el.password.value;
  const displayName = el.displayName.value.trim() || username;

  if (!USERNAME_RE.test(username)) {
    setMsg("اسم المستخدم: حروف إنجليزية صغيرة أو أرقام أو _، من 3 لـ 20 حرف", "err");
    return;
  }
  if (pass.length < 6) { setMsg("كلمة السر 6 حروف أو أرقام على الأقل", "err"); return; }

  el.authSubmit.disabled = true;
  el.authSubmit.textContent = mode === "login" ? "بيدخل…" : "بيعمل الحساب…";
  try {
    if (mode === "login") {
      const { error } = await sb.auth.signInWithPassword({ email: emailFor(username), password: pass });
      if (error) throw error;
    } else {
      const { data, error } = await sb.auth.signUp({ email: emailFor(username), password: pass });
      if (error) throw error;
      if (!data.session || !data.user) {
        setMsg("الحساب اتعمل بس محتاج تأكيد. جرب تسجل دخول.", "err");
        return;
      }
      const { error: pErr } = await sb.from("profiles").insert({
        id: data.user.id, username, display_name: displayName
      });
      if (pErr) throw pErr;
    }
  } catch (err) {
    setMsg(appError(err), "err");
  } finally {
    el.authSubmit.disabled = false;
    el.authSubmit.textContent = mode === "login" ? "دخول" : "إنشاء الحساب";
  }
});

el.logoutBtn.addEventListener("click", async () => {
  await sb.auth.signOut();
});

/* ---------------- session ---------------- */
async function loadMe(user) {
  let username = (user.email || "").split("@")[0];
  let displayName = username;
  const { data } = await sb.from("profiles").select("username,display_name").eq("id", user.id).maybeSingle();
  if (data) {
    username = data.username;
    displayName = data.display_name;
  }
  me = { uid: user.id, username, displayName };
}

async function onSignedIn(user) {
  await loadMe(user);
  el.authScreen.classList.add("hidden");
  el.mainScreen.classList.remove("hidden");
  el.meAvatar.textContent = initials(me.displayName);
  el.meLine.textContent = "@" + me.username;
  await watchChats();
  const hash = location.hash || "";
  if (hash.startsWith("#chat=")) openChat(hash.slice(6));
}

function showAuth() {
  teardown();
  me = null;
  el.mainScreen.classList.add("hidden");
  el.chatScreen.classList.add("hidden");
  el.authScreen.classList.remove("hidden");
  el.password.value = "";
}

sb.auth.onAuthStateChange((event, session) => {
  setTimeout(() => {
    if (session && session.user) onSignedIn(session.user);
    else showAuth();
  }, 0);
});

(async () => {
  const { data } = await sb.auth.getSession();
  if (data && data.session && data.session.user) await onSignedIn(data.session.user);
  else showAuth();
})();

function teardown() {
  if (listChannel) { sb.removeChannel(listChannel); listChannel = null; }
  closeThread();
  convCache.clear();
  el.chatList.innerHTML = "";
}

/* ---------------- chat list ---------------- */
async function watchChats() {
  if (listChannel) { sb.removeChannel(listChannel); listChannel = null; }
  await refreshChats();
  listChannel = sb.channel("chat-list-" + me.uid)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, () => { refreshChats(); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "conversations" }, () => { refreshChats(); })
    .subscribe();
}

async function refreshChats() {
  if (!me) return;
  const { data, error } = await sb.from("conversations")
    .select("id,member_a,member_b,last_message,last_message_at")
    .or(`member_a.eq.${me.uid},member_b.eq.${me.uid}`)
    .order("last_message_at", { ascending: false, nullsFirst: false });
  if (error) {
    el.chatList.innerHTML = `<div class="empty"><b>مش قادر أجيب المحادثات</b>${appError(error)}</div>`;
    return;
  }
  convCache.clear();
  (data || []).forEach((c) => convCache.set(c.id, c));
  const peerIds = [...new Set((data || []).map((c) => c.member_a === me.uid ? c.member_b : c.member_a))];
  let profiles = {};
  if (peerIds.length) {
    const { data: ps } = await sb.from("profiles").select("id,username,display_name").in("id", peerIds);
    (ps || []).forEach((p) => { profiles[p.id] = p; });
  }
  renderChats(data || [], profiles);
}

function renderChats(rows, profiles) {
  if (!rows.length) {
    el.chatList.innerHTML = `<div class="empty"><b>مفيش محادثات لسه</b>اضغط + واكتب اسم المستخدم بتاع صاحبك عشان تبدأ.</div>`;
    return;
  }
  el.chatList.innerHTML = "";
  for (const c of rows) {
    const peerId = c.member_a === me.uid ? c.member_b : c.member_a;
    const p = profiles[peerId] || { display_name: "مستخدم", username: "" };
    const div = document.createElement("div");
    div.className = "row";
    div.innerHTML = `<div class="avatar"></div><div class="info"><b></b><span></span></div><div class="meta"></div>`;
    div.querySelector(".avatar").textContent = initials(p.display_name);
    div.querySelector("b").textContent = p.display_name;
    div.querySelector("span").textContent = c.last_message || "لسه مفيش رسايل";
    div.querySelector(".meta").textContent = c.last_message_at ? fmtTime(c.last_message_at) : "";
    div.addEventListener("click", () => openChat(c.id));
    el.chatList.appendChild(div);
  }
}

/* ---------------- new chat ---------------- */
el.newChatBtn.addEventListener("click", () => {
  const backdrop = document.createElement("div");
  backdrop.className = "backdrop";
  backdrop.innerHTML = `
    <div class="sheet">
      <h2>محادثة جديدة</h2>
      <p>اكتب اسم المستخدم بتاع صاحبك.</p>
      <div class="field">
        <input id="peerInput" class="ltr" type="text" placeholder="username" autocapitalize="none" autocorrect="off" spellcheck="false">
      </div>
      <button class="btn" id="startBtn" type="button">ابدأ المحادثة</button>
      <p class="msg" id="sheetMsg" style="margin-top:10px"></p>
      <button class="btn ghost" id="cancelBtn" type="button" style="margin-top:8px">إلغاء</button>
    </div>`;
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelector("#cancelBtn").addEventListener("click", close);
  const input = backdrop.querySelector("#peerInput");
  const msg = backdrop.querySelector("#sheetMsg");
  const btn = backdrop.querySelector("#startBtn");
  input.focus();
  const go = async () => {
    const uname = normUser(input.value);
    msg.textContent = ""; msg.className = "msg err";
    if (!USERNAME_RE.test(uname)) { msg.textContent = "اسم المستخدم مش صح"; return; }
    if (uname === me.username) { msg.textContent = "ده اسمك انت"; return; }
    btn.disabled = true; btn.textContent = "بدور…";
    try {
      const { data: prof, error } = await sb.from("profiles").select("id,username,display_name").eq("username", uname).maybeSingle();
      if (error) throw error;
      if (!prof) { msg.textContent = "مفيش حد بالاسم ده"; return; }
      if (prof.id === me.uid) { msg.textContent = "ده اسمك انت"; return; }
      const [a, b] = [me.uid, prof.id].sort();
      const { data: existing } = await sb.from("conversations").select("id").eq("member_a", a).eq("member_b", b).maybeSingle();
      let convId = existing && existing.id;
      if (!convId) {
        const { data: created, error: cErr } = await sb.from("conversations")
          .insert({ member_a: a, member_b: b }).select("id").single();
        if (cErr) {
          if (/duplicate|unique/i.test(cErr.message)) {
            const { data: again } = await sb.from("conversations").select("id").eq("member_a", a).eq("member_b", b).maybeSingle();
            convId = again && again.id;
          } else { throw cErr; }
        } else { convId = created.id; }
      }
      close();
      await refreshChats();
      openChat(convId);
    } catch (err) {
      msg.textContent = appError(err);
    } finally {
      btn.disabled = false; btn.textContent = "ابدأ المحادثة";
    }
  };
  btn.addEventListener("click", go);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
});

/* ---------------- conversation ---------------- */
async function openChat(convId) {
  closeThread();
  openConvId = convId;
  el.chatScreen.classList.remove("hidden");
  el.thread.innerHTML = `<div class="empty">بفتح المحادثة…</div>`;
  el.input.disabled = false;
  el.sendBtn.disabled = true;

  const { data: conv, error } = await sb.from("conversations")
    .select("id,member_a,member_b,last_message,last_message_at")
    .eq("id", convId).maybeSingle();

  if (error || !conv) {
    el.thread.innerHTML = `<div class="empty"><b>مش مسموح</b>المحادثة دي مش بتاعتك، فمش هتقدر تشوف رسايلها.</div>`;
    el.peerTitle.textContent = "محادثة مقفولة";
    el.peerUser.textContent = "";
    el.peerAvatar.textContent = "!";
    el.input.disabled = true;
    el.sendBtn.disabled = true;
    return;
  }
  convCache.set(conv.id, conv);
  const peerId = conv.member_a === me.uid ? conv.member_b : conv.member_a;
  const { data: peer } = await sb.from("profiles").select("username,display_name").eq("id", peerId).maybeSingle();
  el.peerTitle.textContent = (peer && peer.display_name) || "مستخدم";
  el.peerUser.textContent = peer ? "@" + peer.username : "";
  el.peerAvatar.textContent = initials(peer && peer.display_name);

  const { data: msgs, error: mErr } = await sb.from("messages")
    .select("id,sender_id,body,created_at")
    .eq("conversation_id", conv.id)
    .order("created_at", { ascending: true })
    .limit(500);
  if (mErr) {
    el.thread.innerHTML = `<div class="empty"><b>مش مسموح</b>مش هتقدر تقرا رسايل المحادثة دي.</div>`;
    return;
  }
  renderThread(msgs || []);

  threadChannel = sb.channel("conv-" + conv.id)
    .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conv.id}` },
        (payload) => {
          if (!payload || !payload.new) return;
          appendMessage(payload.new);
        })
    .subscribe();
}

function renderThread(items) {
  el.thread.innerHTML = "";
  if (!items.length) {
    el.thread.innerHTML = `<div class="empty">مفيش رسايل لسه. اكتب أول رسالة 👋</div>`;
    return;
  }
  let lastDay = "";
  for (const m of items) {
    const day = fmtDay(m.created_at);
    if (day && day !== lastDay) {
      const sep = document.createElement("div");
      sep.className = "day";
      sep.textContent = day;
      el.thread.appendChild(sep);
      lastDay = day;
    }
    el.thread.appendChild(bubbleFor(m));
  }
  el.thread.scrollTop = el.thread.scrollHeight;
}

function bubbleFor(m) {
  const mine = m.sender_id === me.uid;
  const b = document.createElement("div");
  b.className = "bubble " + (mine ? "mine" : "theirs");
  b.dataset.id = m.id;
  const text = document.createElement("div");
  text.textContent = m.body || "";
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = fmtTime(m.created_at);
  b.appendChild(text);
  b.appendChild(t);
  return b;
}

function appendMessage(m) {
  if (!m || document.querySelector(`.bubble[data-id="${m.id}"]`)) return;
  if (el.thread.querySelector(".empty")) el.thread.innerHTML = "";
  el.thread.appendChild(bubbleFor(m));
  el.thread.scrollTop = el.thread.scrollHeight;
}

function closeThread() {
  if (threadChannel) { sb.removeChannel(threadChannel); threadChannel = null; }
  openConvId = null;
  el.thread.innerHTML = "";
  el.input.value = "";
  el.input.style.height = "auto";
  el.sendBtn.disabled = true;
  el.chatScreen.classList.add("hidden");
}

el.backBtn.addEventListener("click", () => {
  const id = openConvId;
  closeThread();
  if (id && location.hash) history.replaceState(null, "", location.pathname + location.search);
});

el.input.addEventListener("input", () => {
  el.sendBtn.disabled = !el.input.value.trim();
  el.input.style.height = "auto";
  el.input.style.height = Math.min(el.input.scrollHeight, 120) + "px";
});

el.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});

el.sendBtn.addEventListener("click", sendMessage);

async function sendMessage() {
  const body = el.input.value.trim();
  if (!body || !openConvId || !me) return;
  el.sendBtn.disabled = true;
  try {
    const { error } = await sb.from("messages").insert({
      conversation_id: openConvId,
      sender_id: me.uid,
      body
    });
    if (error) throw error;
    await sb.from("conversations")
      .update({ last_message: body.slice(0, 140), last_message_at: new Date().toISOString() })
      .eq("id", openConvId);
    el.input.value = "";
    el.input.style.height = "auto";
  } catch (err) {
    toast(appError(err));
  } finally {
    el.sendBtn.disabled = !el.input.value.trim();
  }
}

setMode("login");
