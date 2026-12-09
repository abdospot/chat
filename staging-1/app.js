// شات — تطبيق محادثات بحسابات (اسم مستخدم + كلمة سر)
// البيانات على Supabase (Auth + Postgres) وكل محادثة أو جروب مقفول على أعضائه بقواعد RLS.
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
let openConvId = null;         // محادثة 1:1 مفتوحة
let openGroupId = null;        // جروب مفتوح
let openGroupMembers = [];     // أعضاء الجروب المفتوح [{id, username, display_name}]
let convCache = new Map();     // id -> conversation row
let groupCache = new Map();    // id -> group row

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

// عنوان الشات: بنكتب الاسم وبعدين نرجّع سطر الاسم الصغير جواه (textContent بيمسح الأبناء)
function setPeerTitle(title, sub) {
  el.peerTitle.textContent = title || "";
  el.peerTitle.appendChild(el.peerUser);
  el.peerUser.textContent = sub || "";
}

function appError(err) {
  const msg = (err && (err.message || err.error_description || err.msg)) || "";
  const code = (err && (err.code || err.status)) || "";
  const unknown = msg.match(/unknown username:\s*(.+)$/i);
  if (unknown) return "مفيش حد بالاسم ده: " + unknown[1];
  if (/pick at least one member/i.test(msg)) return "اختار عضو واحد على الأقل للجروب";
  if (/group name must be/i.test(msg)) return "اسم الجروب لازم يكون من حرف لـ 60 حرف";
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
  else if (hash.startsWith("#group=")) openGroup(hash.slice(7));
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
  groupCache.clear();
  el.chatList.innerHTML = "";
}

/* ---------------- chat list (1:1 + جروبات) ---------------- */
async function watchChats() {
  if (listChannel) { sb.removeChannel(listChannel); listChannel = null; }
  await refreshChats();
  listChannel = sb.channel("chat-list-" + me.uid)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, () => { refreshChats(); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "conversations" }, () => { refreshChats(); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "group_messages" }, () => { refreshChats(); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "groups" }, () => { refreshChats(); })
    .subscribe();
}

async function refreshChats() {
  if (!me) return;
  const [cRes, gRes] = await Promise.all([
    sb.from("conversations")
      .select("id,member_a,member_b,last_message,last_message_at")
      .or(`member_a.eq.${me.uid},member_b.eq.${me.uid}`),
    sb.from("groups")
      .select("id,name,created_by,last_message,last_message_at,created_at")
  ]);
  if (cRes.error || gRes.error) {
    el.chatList.innerHTML = `<div class="empty"><b>مش قادر أجيب المحادثات</b>${appError(cRes.error || gRes.error)}</div>`;
    return;
  }
  const convs = cRes.data || [];
  const groups = gRes.data || [];
  convCache.clear();
  groupCache.clear();
  convs.forEach((c) => convCache.set(c.id, c));
  groups.forEach((g) => groupCache.set(g.id, g));

  // أعضاء الجروبات اللي أنا فيها (القراءة مسموحة للأعضاء بس)
  const membersByGroup = new Map();
  if (groups.length) {
    const { data: gm } = await sb.from("group_members")
      .select("group_id,user_id")
      .in("group_id", groups.map((g) => g.id));
    (gm || []).forEach((r) => {
      if (!membersByGroup.has(r.group_id)) membersByGroup.set(r.group_id, []);
      membersByGroup.get(r.group_id).push(r.user_id);
    });
  }

  const peerIds = [...new Set(convs.map((c) => (c.member_a === me.uid ? c.member_b : c.member_a)))];
  const memberIds = [...new Set([...membersByGroup.values()].flat())];
  const ids = [...new Set([...peerIds, ...memberIds])];
  const profiles = {};
  if (ids.length) {
    const { data: ps } = await sb.from("profiles").select("id,username,display_name").in("id", ids);
    (ps || []).forEach((p) => { profiles[p.id] = p; });
  }
  renderChats(convs, groups, membersByGroup, profiles);
}

function renderChats(convs, groups, membersByGroup, profiles) {
  const items = [];
  for (const c of convs) {
    const peerId = c.member_a === me.uid ? c.member_b : c.member_a;
    const p = profiles[peerId] || { display_name: "مستخدم", username: "" };
    items.push({
      kind: "dm", id: c.id, title: p.display_name, sub: c.last_message,
      at: c.last_message_at, initial: initials(p.display_name), count: 0
    });
  }
  for (const g of groups) {
    const members = membersByGroup.get(g.id) || [];
    items.push({
      kind: "group", id: g.id, title: g.name, sub: g.last_message,
      at: g.last_message_at, initial: initials(g.name), count: members.length
    });
  }
  items.sort((a, b) => {
    const ta = a.at ? new Date(a.at).getTime() : 0;
    const tb = b.at ? new Date(b.at).getTime() : 0;
    if (ta !== tb) return tb - ta;
    return String(a.title).localeCompare(String(b.title), "ar");
  });

  if (!items.length) {
    el.chatList.innerHTML = `<div class="empty"><b>مفيش محادثات لسه</b>اضغط + وابدأ محادثة مع صاحبك أو اعمل جروب.</div>`;
    return;
  }
  el.chatList.innerHTML = "";
  for (const it of items) {
    const div = document.createElement("div");
    div.className = "row";
    div.innerHTML = `<div class="avatar"></div><div class="info"><b></b><span></span></div><div class="meta"></div>`;
    const av = div.querySelector(".avatar");
    av.textContent = it.initial;
    if (it.kind === "group") av.classList.add("grp");
    div.querySelector("b").textContent = it.title;
    const sub = div.querySelector("span");
    if (it.kind === "group") {
      const tag = document.createElement("i");
      tag.className = "tag";
      tag.textContent = "جروب · " + it.count;
      sub.appendChild(tag);
      sub.appendChild(document.createTextNode(it.sub || "لسه مفيش رسايل"));
    } else {
      sub.textContent = it.sub || "لسه مفيش رسايل";
    }
    div.querySelector(".meta").textContent = it.at ? fmtTime(it.at) : "";
    div.addEventListener("click", () => {
      if (it.kind === "group") openGroup(it.id);
      else openChat(it.id);
    });
    el.chatList.appendChild(div);
  }
}

/* ---------------- sheet: محادثة جديدة أو جروب جديد ---------------- */
el.newChatBtn.addEventListener("click", () => {
  const backdrop = document.createElement("div");
  backdrop.className = "backdrop";
  backdrop.innerHTML = `
    <div class="sheet">
      <div class="tabs" style="margin-bottom:14px">
        <button id="tabDm" class="on" type="button">محادثة</button>
        <button id="tabGrp" type="button">جروب جديد</button>
      </div>

      <div id="paneDm">
        <h2>محادثة جديدة</h2>
        <p>اكتب اسم المستخدم بتاع صاحبك.</p>
        <div class="field">
          <input id="peerInput" class="ltr" type="text" placeholder="username" autocapitalize="none" autocorrect="off" spellcheck="false">
        </div>
        <button class="btn" id="startBtn" type="button">ابدأ المحادثة</button>
        <p class="msg" id="dmMsg" style="margin-top:10px"></p>
      </div>

      <div id="paneGrp" class="hidden">
        <h2>جروب جديد</h2>
        <p>اسم الجروب، وبعدين ضيف الأعضاء بأسماء المستخدمين.</p>
        <div class="field">
          <label for="groupName">اسم الجروب</label>
          <input id="groupName" type="text" maxlength="60" placeholder="مثلاً: أصحاب المدرسة">
        </div>
        <div class="field">
          <label for="memberInput">ضيف عضو</label>
          <div class="addrow">
            <input id="memberInput" class="ltr" type="text" placeholder="username" autocapitalize="none" autocorrect="off" spellcheck="false">
            <button class="btn small" id="addMemberBtn" type="button">إضافة</button>
          </div>
          <div class="chips" id="chips"></div>
        </div>
        <button class="btn" id="createGroupBtn" type="button">إنشاء الجروب</button>
        <p class="msg" id="grpMsg" style="margin-top:10px"></p>
      </div>

      <button class="btn ghost" id="cancelBtn" type="button" style="margin-top:8px">إلغاء</button>
    </div>`;
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelector("#cancelBtn").addEventListener("click", close);

  const tabDm = backdrop.querySelector("#tabDm");
  const tabGrp = backdrop.querySelector("#tabGrp");
  const paneDm = backdrop.querySelector("#paneDm");
  const paneGrp = backdrop.querySelector("#paneGrp");
  const toPane = (which) => {
    const dm = which === "dm";
    tabDm.classList.toggle("on", dm);
    tabGrp.classList.toggle("on", !dm);
    paneDm.classList.toggle("hidden", !dm);
    paneGrp.classList.toggle("hidden", dm);
    (dm ? backdrop.querySelector("#peerInput") : backdrop.querySelector("#groupName")).focus();
  };
  tabDm.addEventListener("click", () => toPane("dm"));
  tabGrp.addEventListener("click", () => toPane("grp"));

  /* --- 1:1 --- */
  const input = backdrop.querySelector("#peerInput");
  const msg = backdrop.querySelector("#dmMsg");
  const btn = backdrop.querySelector("#startBtn");
  input.focus();
  const go = async () => {
    const uname = normUser(input.value);
    msg.textContent = ""; msg.className = "msg err";
    if (!USERNAME_RE.test(uname)) { msg.textContent = "اسم المستخدم مش صح"; return; }
    if (uname === me.username) { msg.textContent = "ده اسمك انت"; return; }
    btn.disabled = true; btn.textContent = "بدور…";
    try {
      const { data: found, error } = await sb.rpc("lookup_username", { p_username: uname });
      if (error) throw error;
      const prof = Array.isArray(found) ? found[0] : found;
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

  /* --- جروب --- */
  const picked = [];
  const chips = backdrop.querySelector("#chips");
  const grpMsg = backdrop.querySelector("#grpMsg");
  const memberInput = backdrop.querySelector("#memberInput");
  const addBtn = backdrop.querySelector("#addMemberBtn");
  const createBtn = backdrop.querySelector("#createGroupBtn");

  const drawChips = () => {
    chips.innerHTML = "";
    if (!picked.length) {
      chips.innerHTML = `<span class="chips-empty">لسه مفيش أعضاء</span>`;
      return;
    }
    for (const p of picked) {
      const c = document.createElement("span");
      c.className = "chip";
      const t = document.createElement("span");
      t.textContent = p.display_name + " @" + p.username;
      const x = document.createElement("button");
      x.type = "button";
      x.className = "chip-x";
      x.setAttribute("aria-label", "شيل");
      x.textContent = "×";
      x.addEventListener("click", () => {
        const i = picked.findIndex((q) => q.id === p.id);
        if (i >= 0) picked.splice(i, 1);
        drawChips();
      });
      c.appendChild(t);
      c.appendChild(x);
      chips.appendChild(c);
    }
  };
  drawChips();

  const addMember = async () => {
    const uname = normUser(memberInput.value);
    grpMsg.textContent = ""; grpMsg.className = "msg err";
    if (!USERNAME_RE.test(uname)) { grpMsg.textContent = "اسم المستخدم مش صح"; return; }
    if (uname === me.username) { grpMsg.textContent = "انت عضو في الجروب أصلاً"; return; }
    if (picked.some((p) => p.username === uname)) { grpMsg.textContent = "العضو ده متضاف"; return; }
    addBtn.disabled = true;
    try {
      const { data: found, error } = await sb.rpc("lookup_username", { p_username: uname });
      if (error) throw error;
      const prof = Array.isArray(found) ? found[0] : found;
      if (!prof) { grpMsg.textContent = "مفيش حد بالاسم ده"; return; }
      picked.push({ id: prof.id, username: prof.username, display_name: prof.display_name });
      memberInput.value = "";
      drawChips();
    } catch (err) {
      grpMsg.textContent = appError(err);
    } finally {
      addBtn.disabled = false;
      memberInput.focus();
    }
  };
  addBtn.addEventListener("click", addMember);
  memberInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addMember(); } });

  createBtn.addEventListener("click", async () => {
    const name = backdrop.querySelector("#groupName").value.trim();
    grpMsg.textContent = ""; grpMsg.className = "msg err";
    if (!name) { grpMsg.textContent = "اكتب اسم للجروب"; return; }
    if (!picked.length) { grpMsg.textContent = "ضيف عضو واحد على الأقل"; return; }
    createBtn.disabled = true; createBtn.textContent = "بيعمل الجروب…";
    try {
      const { data: gid, error } = await sb.rpc("create_group", {
        p_name: name,
        p_usernames: picked.map((p) => p.username)
      });
      if (error) throw error;
      close();
      await refreshChats();
      openGroup(gid);
    } catch (err) {
      grpMsg.textContent = appError(err);
    } finally {
      createBtn.disabled = false; createBtn.textContent = "إنشاء الجروب";
    }
  });
});

/* ---------------- conversation 1:1 ---------------- */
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
    setPeerTitle("محادثة مقفولة", "");
    el.peerAvatar.textContent = "!";
    el.peerAvatar.classList.remove("grp");
    el.input.disabled = true;
    el.sendBtn.disabled = true;
    return;
  }
  convCache.set(conv.id, conv);
  const peerId = conv.member_a === me.uid ? conv.member_b : conv.member_a;
  const { data: peer } = await sb.from("profiles").select("username,display_name").eq("id", peerId).maybeSingle();
  el.peerAvatar.classList.remove("grp");
  setPeerTitle((peer && peer.display_name) || "مستخدم", peer ? "@" + peer.username : "");
  el.peerAvatar.textContent = initials(peer && peer.display_name);
  el.peerTitle.classList.remove("tappable");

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

/* ---------------- جروب ---------------- */
async function openGroup(groupId) {
  closeThread();
  openGroupId = groupId;
  el.chatScreen.classList.remove("hidden");
  el.thread.innerHTML = `<div class="empty">بفتح الجروب…</div>`;
  el.input.disabled = false;
  el.sendBtn.disabled = true;

  const { data: g, error } = await sb.from("groups")
    .select("id,name,created_by,last_message,last_message_at")
    .eq("id", groupId).maybeSingle();

  if (error || !g) {
    el.thread.innerHTML = `<div class="empty"><b>مش مسموح</b>الجروب ده مش انت عضو فيه، فمش هتقدر تشوف أعضاؤه ولا رسايله.</div>`;
    setPeerTitle("جروب مقفول", "");
    el.peerAvatar.textContent = "!";
    el.peerAvatar.classList.remove("grp");
    el.input.disabled = true;
    el.sendBtn.disabled = true;
    return;
  }
  groupCache.set(g.id, g);

  const { data: gm } = await sb.from("group_members").select("user_id").eq("group_id", g.id);
  const memberIds = (gm || []).map((r) => r.user_id);
  let people = [];
  if (memberIds.length) {
    const { data: ps } = await sb.from("profiles").select("id,username,display_name").in("id", memberIds);
    people = (ps || []).map((p) => ({ id: p.id, username: p.username, display_name: p.display_name }));
  }
  const order = (p) => (p.id === me.uid ? 0 : 1);
  people.sort((a, b) => order(a) - order(b) || String(a.display_name).localeCompare(String(b.display_name), "ar"));
  openGroupMembers = people;
  const nameById = {};
  people.forEach((p) => { nameById[p.id] = p.display_name; });

  el.peerAvatar.classList.add("grp");
  el.peerAvatar.textContent = initials(g.name);
  el.peerTitle.classList.add("tappable");
  const namesLine = people.map((p) => (p.id === me.uid ? "انت" : p.display_name)).join("، ");
  setPeerTitle(g.name, namesLine.length <= 60 ? namesLine : people.length + " أعضاء");

  const { data: msgs, error: mErr } = await sb.from("group_messages")
    .select("id,sender_id,body,created_at")
    .eq("group_id", g.id)
    .order("created_at", { ascending: true })
    .limit(500);
  if (mErr) {
    el.thread.innerHTML = `<div class="empty"><b>مش مسموح</b>مش هتقدر تقرا رسايل الجروب ده.</div>`;
    return;
  }
  renderThread(msgs || [], nameById);

  threadChannel = sb.channel("group-" + g.id)
    .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "group_messages", filter: `group_id=eq.${g.id}` },
        (payload) => {
          if (!payload || !payload.new) return;
          appendMessage(payload.new, nameById);
        })
    .subscribe();
}

/* شيت بأعضاء الجروب */
el.peerTitle.addEventListener("click", () => {
  if (!openGroupId || !openGroupMembers.length) return;
  const backdrop = document.createElement("div");
  backdrop.className = "backdrop";
  backdrop.innerHTML = `<div class="sheet"><h2>أعضاء الجروب</h2><p id="memberCount"></p><div id="memberList"></div><button class="btn ghost" id="closeMembers" type="button" style="margin-top:12px">تمام</button></div>`;
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelector("#closeMembers").addEventListener("click", close);
  backdrop.querySelector("#memberCount").textContent = openGroupMembers.length + " أعضاء";
  const list = backdrop.querySelector("#memberList");
  for (const p of openGroupMembers) {
    const row = document.createElement("div");
    row.className = "mrow";
    const av = document.createElement("div");
    av.className = "avatar";
    av.textContent = initials(p.display_name);
    const info = document.createElement("div");
    info.className = "info";
    const b = document.createElement("b");
    b.textContent = p.display_name + (p.id === me.uid ? " (انت)" : "");
    const s = document.createElement("span");
    s.textContent = "@" + p.username;
    info.appendChild(b); info.appendChild(s);
    row.appendChild(av); row.appendChild(info);
    list.appendChild(row);
  }
});

/* ---------------- thread ---------------- */
function renderThread(items, nameById) {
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
    el.thread.appendChild(bubbleFor(m, nameById));
  }
  el.thread.scrollTop = el.thread.scrollHeight;
}

function bubbleFor(m, nameById) {
  const mine = m.sender_id === me.uid;
  const b = document.createElement("div");
  b.className = "bubble " + (mine ? "mine" : "theirs");
  b.dataset.id = m.id;
  if (openGroupId && !mine) {
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = (nameById && nameById[m.sender_id]) || "عضو";
    b.appendChild(who);
  }
  const text = document.createElement("div");
  text.textContent = m.body || "";
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = fmtTime(m.created_at);
  b.appendChild(text);
  b.appendChild(t);
  return b;
}

function appendMessage(m, nameById) {
  if (!m || document.querySelector(`.bubble[data-id="${m.id}"]`)) return;
  if (el.thread.querySelector(".empty")) el.thread.innerHTML = "";
  el.thread.appendChild(bubbleFor(m, nameById));
  el.thread.scrollTop = el.thread.scrollHeight;
}

function closeThread() {
  if (threadChannel) { sb.removeChannel(threadChannel); threadChannel = null; }
  openConvId = null;
  openGroupId = null;
  openGroupMembers = [];
  el.thread.innerHTML = "";
  el.input.value = "";
  el.input.style.height = "auto";
  el.sendBtn.disabled = true;
  el.chatScreen.classList.add("hidden");
  el.peerTitle.classList.remove("tappable");
}

el.backBtn.addEventListener("click", () => {
  const had = openConvId || openGroupId;
  closeThread();
  if (had && location.hash) history.replaceState(null, "", location.pathname + location.search);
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
  if (!body || !me) return;
  if (!openConvId && !openGroupId) return;
  el.sendBtn.disabled = true;
  try {
    if (openGroupId) {
      const { error } = await sb.from("group_messages").insert({
        group_id: openGroupId,
        sender_id: me.uid,
        body
      });
      if (error) throw error;
    } else {
      const { error } = await sb.from("messages").insert({
        conversation_id: openConvId,
        sender_id: me.uid,
        body
      });
      if (error) throw error;
      await sb.from("conversations")
        .update({ last_message: body.slice(0, 140), last_message_at: new Date().toISOString() })
        .eq("id", openConvId);
    }
    el.input.value = "";
    el.input.style.height = "auto";
  } catch (err) {
    toast(appError(err));
  } finally {
    el.sendBtn.disabled = !el.input.value.trim();
  }
}

setMode("login");
