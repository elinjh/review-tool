#!/usr/bin/env node
// 데이터 유출 검사기. 깃에 올라갈 파일에 업무 자료가 섞였는지 봅니다.
//   node tools/guard.mjs            → 깃이 추적하는 모든 파일 검사 (배포 전 CI도 이것)
//   node tools/guard.mjs --staged   → 커밋하려고 올린(stage) 파일만 검사 (커밋 훅)
// 하나라도 걸리면 종료 코드 1로 끝나 커밋·배포가 멈춥니다.
//
// 추가 금지어: 저장소 "바깥" 폴더 ../review-tool-local/guard-denylist.txt 에
// 작업자 이름, 회차 이름, 모델명 같은 단어를 한 줄에 하나씩 적으면 함께 검사합니다.
// 이 목록 자체가 자료이므로 저장소 안에는 두지 않습니다.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STAGED = process.argv.includes("--staged");
const MAX_BYTES = 300 * 1024;

// 올려도 되는 확장자(또는 정확한 파일 이름)
const ALLOWED_EXT = new Set([".html", ".js", ".css", ".md", ".mjs", ".yml", ".yaml"]);
const ALLOWED_NAMES = new Set([".gitignore", ".gitattributes", ".githooks/pre-commit", "site/app.sealed"]);
// 암호화 묶음: 이 형식(머리 줄 + base64만)이 아니면 거부 — 평문을 .sealed 이름으로 올리는 실수 방지
const SEALED = "site/app.sealed";
const SEALED_RE = /^TVSEAL1\n(?:[A-Za-z0-9+/=]{1,76}\n)+$/;

// 걸리면 안 되는 내용
const RULES = [
  { name: "이메일 주소", re: /[A-Za-z0-9._%+-]+@(?!example\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { name: "구글 문서·시트 주소", re: /docs\.google\.com\/(?:spreadsheets|document|presentation|forms)\/d\//g },
  { name: "구글 드라이브 주소", re: /drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders|file\/d|open\?id)/g },
  { name: "앱스크립트 웹앱 주소", re: /script\.google\.com\/[^\s"'`]*\/s\/[A-Za-z0-9_-]{20,}/g },
  { name: "trace 주소", re: /trace\?trace-id=|onkakao\.net/g },
  { name: "OAuth 보안 비밀", re: /GOCSPX-[A-Za-z0-9_-]+/g },
  { name: "구글 API 키", re: /AIza[0-9A-Za-z_-]{30,}/g },
  { name: "액세스 토큰", re: /ya29\.[0-9A-Za-z_-]{20,}/g },
  { name: "개인키", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  // 따옴표 안의 25~60자 무작위 문자열 = 시트·폴더 ID일 가능성 (클라이언트 ID는 아래에서 제외)
  { name: "구글 파일 ID로 보이는 값", re: /["'`]([A-Za-z0-9_-]{25,60})["'`]/g, idLike: true },
];

function git(args, opts = {}) {
  return execFileSync("git", args, { cwd: ROOT, encoding: opts.buffer ? undefined : "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function listFiles() {
  if (STAGED) return git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).split("\0").filter(Boolean);
  return git(["ls-files", "-z"]).split("\0").filter(Boolean);
}

function readContent(path) {
  if (STAGED) return git(["show", `:${path}`], { buffer: true });
  return readFileSync(join(ROOT, path));
}

function loadDenylist() {
  const p = resolve(ROOT, "..", "review-tool-local", "guard-denylist.txt");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
}

function looksLikeId(s) {
  if (/\.apps\.googleusercontent\.com$/.test(s)) return false;
  // 대문자·소문자·숫자가 모두 섞여야 ID로 봅니다(일반 단어·변수 이름 제외)
  return /[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s);
}

const problems = [];
const deny = loadDenylist();
const self = "tools/guard.mjs";

for (const path of listFiles()) {
  const ext = extname(path).toLowerCase();
  if (!ALLOWED_EXT.has(ext) && !ALLOWED_NAMES.has(path)) {
    problems.push(`${path}: 올릴 수 없는 파일 종류 (${ext || "확장자 없음"})`);
    continue;
  }
  const buf = readContent(path);
  if (path === SEALED) {
    if (!SEALED_RE.test(buf.toString("latin1"))) problems.push(`${path}: 암호화 묶음 형식이 아님 — tools/seal.mjs 로 만든 파일만 올릴 수 있음`);
    if (buf.length > 2 * 1024 * 1024) problems.push(`${path}: 묶음이 너무 큼`);
    continue; // 암호문이라 내용 규칙은 적용하지 않음
  }
  if (buf.length > MAX_BYTES) problems.push(`${path}: 파일이 너무 큼 (${Math.round(buf.length / 1024)}KB) — 데이터가 섞였는지 확인`);
  const text = buf.toString("utf8");
  if (path === self) continue; // 검사 규칙 자체는 건너뜀
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const r of RULES) {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(line))) {
        if (r.idLike && !looksLikeId(m[1])) continue;
        problems.push(`${path}:${i + 1}: ${r.name}`);
        break;
      }
    }
    for (const w of deny) if (line.includes(w)) problems.push(`${path}:${i + 1}: 금지어 목록에 있는 단어`);
  });
}

if (problems.length) {
  console.error("✗ 데이터 유출 검사 실패 — 아래 내용을 지운 뒤 다시 시도하세요.");
  for (const p of problems) console.error("  - " + p);
  console.error("(걸린 값 자체는 화면에 찍지 않습니다.)");
  process.exit(1);
}
console.log(`✓ 데이터 유출 검사 통과 (${STAGED ? "커밋 대상" : "추적 파일 전체"}, 금지어 ${deny.length}개 포함)`);
