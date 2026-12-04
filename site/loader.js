// 공개 로더 — 업무 자료도, 화면 코드도 들어 있지 않습니다.
// 하는 일: ① 회사 구글 로그인 ② 공유받은 시트에서 열쇠 읽기 ③ 암호화된 화면(app.sealed)을 풀어 실행.
// 시트를 공유받지 않은 사람은 열쇠를 못 읽으므로 화면 코드조차 볼 수 없습니다.
// 화면 묶음과 이름이 부딪히지 않게 전부 이 안에만 둡니다.
(() => {
"use strict";

// ── 공개돼도 되는 값만 ─────────────────────────────────
// 구글 클라우드 › 클라이언트의 "클라이언트 ID". 보안 비밀번호(GOCSPX-)는 넣지 않습니다.
const CLIENT_ID = "339799394280-p94239bvojc4a7gpnus2tdgdp1re2e21.apps.googleusercontent.com";
// 저장은 기존 앱스크립트 함수를 그대로 부르므로, 그 스크립트가 쓰는 권한을 모두 받아야 합니다.
const SCOPES = [
  "openid", "email",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/script.container.ui",
].join(" ");
const KEY_TAB = "🔑 화면";          // A열 이름 · B열 값: 「열쇠」, 「스크립트 ID」
const MAGIC = "TVSEAL1";
const STORE_KEY = "review-tool.sheetId"; // 시트 ID만(자료 아님)

let token = null, tokenExp = 0, tokenClient = null;
const $ = (id) => document.getElementById(id);
const say = (t, k) => { const n = $("connect-msg"); n.textContent = t || ""; n.className = "msg" + (k ? " " + k : ""); };

function parseSheetId(s) {
  s = (s || "").trim();
  const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  return m ? m[1] : (/^[A-Za-z0-9_-]{20,}$/.test(s) ? s : null);
}

// ── 구글 로그인 (버튼을 누를 때만 구글 스크립트를 불러옴) ──
function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.onload = ok; s.onerror = () => no(new Error("구글 로그인 스크립트를 불러오지 못했습니다."));
    document.head.appendChild(s);
  });
}
let pending = null; // 지금 기다리는 로그인 요청 { ok, no }
function askToken(prompt) {
  if (!tokenClient) {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPES,
      callback: (r) => {
        const p = pending; pending = null; if (!p) return;
        if (r.error) return p.no(new Error("로그인이 취소되었거나 실패했습니다."));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES.split(" ").filter((x) => x.startsWith("https://"))))
          return p.no(new Error("필요한 권한을 모두 허용해야 저장할 수 있습니다. 다시 로그인해 모든 항목에 체크해 주세요."));
        token = r.access_token; tokenExp = Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60000;
        p.ok();
      },
      error_callback: (e) => {
        const p = pending; pending = null; if (!p) return;
        p.no(new Error(e?.type === "popup_failed_to_open" ? "팝업이 막혔습니다. 주소창 오른쪽에서 팝업을 허용하세요." : "로그인 창이 닫혔습니다."));
      },
    });
  }
  return new Promise((ok, no) => { pending = { ok, no }; tokenClient.requestAccessToken({ prompt: prompt || "" }); });
}

// ── 로그인 연장: 한 시간마다 만료 → 화면 위 띠의 버튼으로 연장(보낼 줄은 브라우저에 남아 있다가 다시 보냄) ──
let renewWait = null;
function renewBar() {
  if (renewWait) return renewWait;
  renewWait = new Promise((ok) => {
    const bar = document.createElement("div");
    bar.className = "tv-renew";
    bar.setAttribute("role", "alert");
    bar.textContent = "로그인 시간이 끝났습니다. 작업한 내용은 이 브라우저에 남아 있습니다. ";
    const b = document.createElement("button");
    b.type = "button"; b.textContent = "로그인 연장";
    b.onclick = () => askToken("").then(() => { bar.remove(); renewWait = null; ok(); }, (e) => { bar.firstChild.textContent = e.message + " "; });
    bar.append(b); document.body.append(bar);
  });
  return renewWait;
}

// ── API 호출 (화면 묶음에 넘겨주는 유일한 통로) ──
async function api(url, init = {}, retried) {
  if (!token || Date.now() > tokenExp) await renewBar();
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: "Bearer " + token }, cache: "no-store", referrerPolicy: "no-referrer" });
  if (r.status === 401 && !retried) { token = null; return api(url, init, true); }
  let body = null;
  try { body = await r.json(); } catch { /* 빈 응답 */ }
  if (!r.ok) {
    const m = body?.error?.message || "";
    if (r.status === 403) throw new Error("권한이 없습니다(" + (m || "시트 공유 · API 설정 확인") + ")");
    if (r.status === 404) throw new Error("찾을 수 없습니다(" + (m || url.split("?")[0]) + ")");
    throw new Error("구글 응답 오류 " + r.status + (m ? " — " + m : ""));
  }
  return body;
}

// ── 열쇠 읽기 → 묶음 풀기 → 실행 ──
async function readKeyTab(sheetId) {
  const range = encodeURIComponent("'" + KEY_TAB.replace(/'/g, "''") + "'!A1:B10");
  let r;
  try { r = await api("https://sheets.googleapis.com/v4/spreadsheets/" + sheetId + "/values/" + range); }
  catch (e) { throw new Error(/찾을 수 없|Unable to parse range/.test(e.message) ? "시트에 「" + KEY_TAB + "」 탭이 없습니다. 관리자에게 알려 주세요." : e.message); }
  const kv = {};
  (r.values || []).forEach((row) => { if (row[0]) kv[String(row[0]).trim()] = String(row[1] || "").trim(); });
  if (!kv["열쇠"]) throw new Error("「" + KEY_TAB + "」 탭에 열쇠가 없습니다. 관리자에게 알려 주세요.");
  return kv;
}
// 열쇠 칸 점검 — 값 자체는 화면에 보이지 않고, 무엇이 잘못됐는지만 알려 줌
function parseKey(cell) {
  const s = String(cell || "").replace(/[\s​-‍﻿]/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const why = [];
  if (/[^\x00-\x7F]/.test(s)) why.push("한글이나 특수 글자가 섞여 있음");
  else if (/^#/.test(s)) why.push("시트가 수식 오류(#…)로 바꿔 놓음 — 칸 서식을 「일반 텍스트」로 하고 다시 붙여 넣기");
  else if (/[^A-Za-z0-9+/=]/.test(s)) why.push("열쇠에 없는 기호가 섞여 있음");
  let bytes = null;
  if (!why.length) {
    try { bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { why.push("글자 배열이 열쇠 형식이 아님"); }
  }
  if (bytes && bytes.length !== 32) why.push("길이가 맞지 않음(" + s.length + "자, 44자여야 함)");
  if (why.length) throw new Error("「" + KEY_TAB + "」 탭 B1(열쇠) 칸 값이 올바르지 않습니다: " + why.join(", ") + ". 관리자가 열쇠를 다시 붙여 넣어 주세요.");
  return bytes;
}
async function openSealed(keyB64) {
  const res = await fetch("app.sealed", { cache: "no-store" });
  if (!res.ok) throw new Error("화면 묶음을 받지 못했습니다.");
  const text = await res.text();
  if (!text.startsWith(MAGIC + "\n")) throw new Error("화면 묶음 형식이 맞지 않습니다.");
  const bin = Uint8Array.from(atob(text.slice(MAGIC.length + 1).replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  const raw = parseKey(keyB64);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bin.slice(0, 12), additionalData: new TextEncoder().encode(MAGIC) }, key, bin.slice(12));
  } catch {
    throw new Error("화면 묶음을 풀지 못했습니다. 열쇠가 바뀌었다면 관리자가 묶음을 다시 올려야 합니다.");
  }
  const json = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(json);
}
function blobUrl(text, type) { return URL.createObjectURL(new Blob([text], { type })); }
function addScript(code) {
  return new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = blobUrl(code, "text/javascript");
    s.onload = () => { URL.revokeObjectURL(s.src); ok(); };
    s.onerror = () => no(new Error("화면 코드를 실행하지 못했습니다."));
    document.body.appendChild(s);
  });
}
async function launch(app) {
  // 로더 화면을 걷어 내고 원래 화면(WebApp.html 과 같은 것)을 그대로 올림
  document.getElementById("loader-css")?.remove();
  document.title = "Tool 호출 검수대";
  const ver = document.createElement("meta"); ver.name = "tv-ver"; ver.content = app.ver || ""; document.head.append(ver);
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = blobUrl(app.css + RENEW_CSS, "text/css"); document.head.append(css);
  document.body.innerHTML = app.body; // 열쇠로만 풀리는(위조 불가) 묶음 안의 고정 화면 틀
  for (const code of app.scripts) await addScript(code);
}
const RENEW_CSS = "\n.tv-renew{position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:9999;background:#8a5a00;color:#fff;padding:8px 14px;border-radius:10px;font:600 14px/1.5 sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.2)}.tv-renew button{margin-left:8px;font:inherit;border:0;border-radius:6px;padding:4px 10px;cursor:pointer}";

async function start() {
  if (!CLIENT_ID) throw new Error("loader.js 의 CLIENT_ID 가 비어 있습니다. 설정 안내를 확인하세요.");
  const sheetId = parseSheetId($("sheet-url").value) || sessionStorage.getItem(STORE_KEY) || localStorage.getItem(STORE_KEY);
  if (!sheetId) throw new Error("검수 시트 주소를 붙여 넣으세요.");
  await loadGis();
  await askToken("");
  say("시트에서 열쇠를 읽는 중…");
  const [info, kv] = await Promise.all([api("https://www.googleapis.com/oauth2/v3/userinfo"), readKeyTab(sheetId)]);
  sessionStorage.setItem(STORE_KEY, sheetId);
  if ($("remember").checked) localStorage.setItem(STORE_KEY, sheetId); else localStorage.removeItem(STORE_KEY);
  say("화면을 여는 중…");
  const app = await openSealed(kv["열쇠"]);
  window.TVNET = Object.freeze({ sheetId, scriptId: kv["스크립트 ID"] || "", email: String(info.email || "").toLowerCase(), api });
  await launch(app);
}

$("btn-login").addEventListener("click", async () => {
  $("btn-login").disabled = true;
  try { await start(); } catch (e) { say(e.message || String(e), "err"); $("btn-login").disabled = false; }
});
if (localStorage.getItem(STORE_KEY)) {
  $("remember").checked = true;
  $("sheet-url").placeholder = "기억해 둔 시트로 연결합니다 (바꾸려면 새 주소를 붙여 넣기)";
}
})();
