# 검수 도구 (배포용)

구글 시트의 검수 자료를 빠르게 여는 화면입니다. **이 저장소에는 자료가 없고, 화면 코드도 암호문으로만 있습니다.** 회사 구글 계정으로 로그인한 사람이 공유받은 시트에서 열쇠를 읽어야 화면이 열립니다. 보안 규칙은 [SECURITY.md](SECURITY.md)를 보세요.

## 폴더

```
site/        홈페이지로 배포 (index.html · loader.js · style.css · app.sealed)
tools/       유출 검사기(guard.mjs) · 묶음 암호화(seal.mjs) — 배포되지 않음
.githooks/   커밋할 때 검사기 실행
.github/     배포 순서: 검사 → site만 배포
```

## 처음 받은 PC에서 한 번

```
git config core.hooksPath .githooks
```

## 화면을 고친 뒤

저장소 바깥 폴더의 원본을 고치고 묶음을 다시 만든 뒤, `site/app.sealed`만 커밋합니다.
