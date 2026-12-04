#!/usr/bin/env node
// 화면 묶음 암호화. 원본 화면(WebApp.html)과 통신 코드(net.js)는 저장소 "바깥"에 두고,
// 이 도구로 압축 + AES-256-GCM 암호화한 site/app.sealed 만 저장소에 넣습니다.
// 푸는 열쇠는 구글 시트(공유받은 사람만 읽을 수 있는 탭)에만 둡니다. 깃허브에는 없습니다.
//
//   열쇠 새로 만들기(처음 한 번 · 바꿀 때):
//     node tools/seal.mjs --new-key ../review-tool-local/screen.key
//     → 화면에 나온 열쇠 글자를 시트 「🔑 화면」 탭 B1 칸에 붙여 넣습니다.
//   묶기:
//     node tools/seal.mjs --key ../review-tool-local/screen.key \
//       --html ../review-tool-local/apps_script/WebApp.html \
//       --pre ../review-tool-local/app-src/net.js --out site/app.sealed

import { webcrypto as crypto } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const MAGIC = "TVSEAL1";
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const b64 = (u8) => Buffer.from(u8).toString("base64");

if (arg("--new-key")) {
  const p = arg("--new-key");
  if (existsSync(p)) { console.error("이미 열쇠 파일이 있습니다. 바꾸려면 먼저 지우세요: " + p); process.exit(1); }
  const key = crypto.getRandomValues(new Uint8Array(32));
  writeFileSync(p, b64(key) + "\n", { mode: 0o600 });
  console.log("열쇠를 만들었습니다: " + p);
  console.log("시트 「🔑 화면」 탭 B1 칸에 아래 글자를 붙여 넣으세요(채팅·메일로 보내지 마세요):");
  console.log(b64(key));
  process.exit(0);
}

const keyPath = arg("--key"), htmlPath = arg("--html"), prePath = arg("--pre"), outPath = arg("--out") || "site/app.sealed";
if (!keyPath || !htmlPath) { console.error("사용법은 파일 맨 위 설명을 보세요."); process.exit(1); }

// ── WebApp.html 나누기: 스크립트 → 스타일 → 본문 순서로 떼어 냄 ──
const html = readFileSync(htmlPath, "utf8");
const scripts = [];
let rest = html.replace(/<script>([\s\S]*?)<\/script>/g, (_, js) => { scripts.push(js); return ""; });
const styles = [];
rest = rest.replace(/<style>([\s\S]*?)<\/style>/g, (_, css) => { styles.push(css); return ""; });
const body = (/<body[^>]*>([\s\S]*)<\/body>/.exec(rest) || [])[1];
const ver = (/name="tv-ver" content="([^"]*)"/.exec(html) || [])[1] || "";
if (!body || !scripts.length) { console.error("WebApp.html 구조를 읽지 못했습니다(본문 또는 스크립트 없음)."); process.exit(1); }
if (prePath) scripts.unshift(readFileSync(prePath, "utf8"));

const payload = JSON.stringify({ v: 1, ver, css: styles.join("\n"), body: body.replace(/<!--[\s\S]*?-->/g, "").trim(), scripts });

// ── 압축 + 암호화 ──
const raw = Buffer.from(readFileSync(keyPath, "utf8").trim(), "base64");
if (raw.length !== 32) { console.error("열쇠 길이가 맞지 않습니다(32바이트 필요)."); process.exit(1); }
const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
const iv = crypto.getRandomValues(new Uint8Array(12));
const plain = gzipSync(Buffer.from(payload, "utf8"), { level: 9 });
const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(MAGIC) }, key, plain));
const out = new Uint8Array(iv.length + ct.length); out.set(iv); out.set(ct, iv.length);
const text = MAGIC + "\n" + b64(out).replace(/.{1,76}/g, "$&\n");
writeFileSync(outPath, text);
console.log(`묶음 완료: ${outPath} · 판 ${ver || "?"} · 스크립트 ${scripts.length}개 · 원본 ${Math.round(payload.length / 1024)}KB → 암호문 ${Math.round(text.length / 1024)}KB`);
