# SJ테크 ERP — 외부 호스팅용 (직원용)

Muse 밖에서, 링크만으로 쓸 수 있는 직원용 ERP입니다. 내부용 웹앱(`sjtekeu-erp-naebu-webaeb`)과 같은 화면·규칙으로 만들었습니다.
저장소는 Google Sheets **"작업일보"**(ID `1gK7jhNtdEf-o-uX4rYlfSEMD5cBu9zd3K37hQMrIM-o`)입니다.
**원본 "26작업일보"(`1UvXNO14z3Cq4NwoIsqwq6O0-jVks2Fk6StRp8dhaqcU`)는 이 코드 어디에서도 사용하지 않습니다. `SHEET_ID`에 원본 ID를 넣지 마세요.**

## 기능 (내부용과 동일)

- 왼쪽 메뉴: 현황판 / 2호기 / 5호기 / 3호기 / 입고·출고·재고·기준정보·월별 통계만.
  호기를 누르면 그 호기 작업일보가 뜨고, 페이지 안 `[작업일보 | 작업데이터]` 탭으로 작업데이터로 이동합니다.
- 호기별 입력 버튼 1개. 팝업에 설비 전환 버튼이 없습니다.
- 생산량은 팝업에서 입력하지 않습니다. 작업일보 목록에서 기록마다 생산량 칸에 따로 입력·저장합니다 (`PATCH /api/production/:machine/:row/qty`).
- **Lot No. 자동기입이 없습니다.** 팝업·목록에 생산 Lot No. 칸이 없습니다. 단, 자재별 Lot(알루미늄 Lot, 유리섬유 Lot, 필름 Lot)과 **5호기 생산 Lot 칸**은 시트 구조대로 그대로 있습니다.
- 작업데이터 따로 입력: 2호기 알루미늄·유리섬유·리와인더, 5호기 +프레스·히터온도·보조온도, 3호기 알루미늄·리와인더·리와인더스피드·온도1·온도2, 비고.
- 자재별 거래처·규격 분리 (입력목록 탭에서 실시간으로 읽어옵니다. 시트에서 추가·삭제하면 팝업에도 반영됩니다).
  알루미늄2는 알루미늄 거래처·규격 목록을 공용으로 씁니다. 필름2는 3호기만, 생산 Lot은 5호기만 있습니다.
- 새 기록은 시트 맨 위(첫 데이터 행 위)에 삽입됩니다. `appendRow`가 아닙니다. 2호기 5행, 5·3호기 4행, 작업데이터 3행, 입·출고 3행 위입니다.
- 최신순 정렬. 재고는 재고 탭 3개 블록(알루미늄·유리섬유·필름)을 읽어 표시하고, 음수 재고는 빨간색 경고로 표시합니다 (현재 음수 7건).
- 갤럭시탭 Chrome 기준: 버튼·입력란 최소 높이 44px, 파란색(`#1971c2`) 포인트 컬러.
- 로그인: Google OAuth. 회사 메일 도메인(`ALLOWED_EMAIL_DOMAIN`, 기본 `sjthn.com`) 계정만 허용하고, Gmail 개인 계정(`@gmail.com`)은 거부합니다.

## 구조

```
erp-external/
  server.js            Express 서버 + Google OAuth + Sheets API (저장·로그인 실제 처리)
  api/index.js         Vercel Serverless 진입점 (server.js 재사용)
  public/index.html    프론트엔드 진입점
  public/app.js        화면 전체 (현황판/호기/작업데이터/입출고/재고/기준정보/월별)
  public/styles.css    파란색 포인트, 44px 터치 영역
  data/seed.json       입력목록 내장 목록 (시트 입력목록을 읽지 못할 때만 폴백으로 사용)
  vercel.json          Vercel rewrites (/api, /auth -> api/index.js)
  netlify.toml / netlify/functions/api.js   Netlify용 (아래 Netlify 절 참조)
  .env.example         환경변수 견본
  package.json         express, googleapis, dotenv
```

## 1. Google OAuth 설정 (먼저 해야 합니다)

1. https://console.cloud.google.com/ 에 회사 구글 계정으로 로그인합니다.
2. 프로젝트를 하나 만듭니다 (없으면).
3. **API 및 서비스 > 라이브러리**에서 **Google Sheets API**를 사용 설정합니다.
4. **API 및 서비스 > 사용자 인증 정보 > 사용자 인증 정보 만들기 > OAuth 클라이언트 ID**를 만듭니다.
   - 애플리케이션 유형: **웹 애플리케이션**
   - 이름: `SJ테크 ERP` 등
   - **승인된 리디렉션 URI**에 아래를 정확히 추가합니다. 배포 주소가 정해진 뒤에 해야 합니다.
     - `https://erp.sjthn.com/auth/google/callback`
     - (로컬 테스트용으로 필요하면 `http://localhost:3000/auth/google/callback`도 추가)
   - 만든 뒤 **클라이언트 ID**와 **클라이언트 보안 비밀**을 복사해 둡니다.
5. **OAuth 동의 화면**에서 앱 이름·지원 이메일을 채우고, 테스트 단계에서는 직원 회사 메일 계정을 테스트 사용자로 추가해야 할 수 있습니다. 정식 배포 시에는 게시(publish)까지 하는 것이 좋습니다.
6. 회사 메일 도메인이 Google Workspace 도메인인지 확인하세요. 회사 메일이 Hiworks 등 Google이 아닌 메일이면, 그 메일 계정으로는 Google OAuth 로그인이 되지 않습니다. 이 경우 Google Workspace 계정을 따로 만들거나, 로그인 방식을 바꿔야 합니다. (2026-12-11 Wix DNS 확인 기준, sjthn.com 메일은 Hiworks MX를 쓰고 있습니다.)

## 2. 환경변수

`.env.example`을 복사해 `.env`로 만듭니다. `.env`는 절대 깃에 올리지 마세요.

| 변수 | 값 |
|---|---|
| `GOOGLE_CLIENT_ID` | 위 1번에서 만든 OAuth 클라이언트 ID |
| `GOOGLE_CLIENT_SECRET` | 위 1번에서 만든 클라이언트 보안 비밀 |
| `BASE_URL` | 배포 주소. 예: `https://erp.sjthn.com` (로컬은 비워두면 `http://localhost:3000`) |
| `ALLOWED_EMAIL_DOMAIN` | 회사 메일 도메인. 기본 `sjthn.com` |
| `SHEET_ID` | `1gK7jhNtdEf-o-uX4rYlfSEMD5cBu9zd3K37hQMrIM-o` (작업일보). 원본 ID는 절대 입력 금지 |
| `SESSION_SECRET` | 임의의 긴 문자열. `openssl rand -hex 32`로 만드세요 |
| `PORT` | 로컬 실행 포트. 기본 `3000` |

## 3. 로컬 실행

```bash
cd erp-external
npm install
cp .env.example .env   # 값을 채우세요
npm start              # http://localhost:3000
```

## 4. 배포 — Vercel (권장, 주 방법)

1. 이 폴더를 GitHub(또는 GitLab/Bitbucket) 저장소에 올립니다. `.env`는 올리지 마세요.
2. https://vercel.com/ 에서 **Add New > Project**로 그 저장소를 가져옵니다.
3. Framework Preset은 **Other**로 둡니다. (Next.js가 아닙니다.)
4. **Environment Variables**에 위 2번 표의 변수들을 모두 넣습니다. `BASE_URL`은 Vercel이 주는 주소가 아니라 최종 주소(`https://erp.sjthn.com`)로 넣으세요. 처음에는 Vercel 임시 주소(`https://xxx.vercel.app`)로 배포한 뒤, 그 주소로 OAuth 리디렉션 URI를 추가해 테스트하고, 나중에 `BASE_URL`을 `https://erp.sjthn.com`으로 바꿔 재배포하는 것이 안전합니다.
5. **Deploy**를 누릅니다.
6. 배포된 주소에서 `/api/health`를 열어 `configured: true`인지 확인합니다. `false`이면 환경변수가 빠진 것입니다.
7. 회사 메일로 로그인해 보고, 2호기 입력 1건을 테스트한 뒤 시트 맨 위에 행이 들어갔는지 확인합니다. 테스트 행은 확인 후 지우세요.

## 5. 배포 — Netlify (주의: 추가 작업 필요)

이 패키지의 Netlify 설정은 완성된 배포가 아닙니다.
- `netlify/functions/api.js`는 현재 501을 반환하는 자리 표시자입니다. Netlify에서 Express를 쓰려면 `npm i serverless-http`를 설치하고, 해당 파일의 주석을 해제해 `serverless(app)` 핸들러로 바꿔야 합니다.
- Netlify는 세션을 메모리에 두는 이 서버와 잘 맞지 않습니다 (함수가 상태가 없습니다). 실사용하려면 세션을 외부 저장소(Redis 등)로 옮겨야 합니다.
- **가능하면 Vercel을 쓰세요.** Netlify를 꼭 써야 한다면 위 두 가지를 먼저 해결해야 합니다.

## 6. Wix DNS에서 erp.sjthn.com 연결

가비아에서는 손댈 것이 없습니다. sjthn.com 네임서버는 `ns8.wixdns.net` / `ns9.wixdns.net`으로, DNS는 Wix가 관리합니다 (2026-12-11 확인).

1. Wix 대시보드 > **Domains** 페이지(https://manage.wix.com/account/domains)에 들어갑니다.
2. sjthn.com 옆 **Domain Actions > Manage DNS Records**를 엽니다.
3. 호스팅 방식에 따라 아래 중 하나를 추가합니다.
   - **Vercel을 쓰는 경우:** Vercel 프로젝트 > **Settings > Domains**에 `erp.sjthn.com`을 추가하면, Vercel이 알려주는 DNS 값을 Wix에 입력합니다. 보통 `CNAME`으로 `cname.vercel-dns.com.`을 가리키게 합니다. (Vercel 화면에 나온 값을 그대로 쓰세요. 이 README에 고정된 값은 없습니다.)
   - **고정 IP 호스팅을 쓰는 경우:** `A` 레코드, Host `erp`, Value에 호스팅 IP를 입력합니다.
4. **Save / Save Changes**를 누릅니다.
5. 전파에는 최대 48시간이 걸릴 수 있습니다 (보통 수십 분).
6. `https://erp.sjthn.com/api/health`가 열리고 `configured: true`이면 연결된 것입니다. 그 뒤 Google OAuth 리디렉션 URI에 `https://erp.sjthn.com/auth/google/callback`이 등록돼 있는지 다시 확인하세요.

## 7. 시트 구조 (서버가 읽고 쓰는 위치)

| 화면 | 시트 탭 | 첫 데이터 행 | 비고 |
|---|---|---|---|
| 2호기 작업일보 | 2호기 | 5행 | 생산량 K열 |
| 5호기 작업일보 | 5호기 | 4행 | 생산량 K열, 생산 Lot L열 |
| 3호기 작업일보 | 3호기 | 4행 | 생산량 O열 |
| 2호기 작업데이터 | 2호기 데이터 | 3행 | |
| 5호기 작업데이터 | 5호기데이터 | 3행 | |
| 3호기 작업데이터 | 3호기데이터 | 3행 | |
| 입고 | 입고 | 3행(삽입) | |
| 출고 | 출고 | 3행(삽입) | |
| 재고 | 재고 | 읽기만 | 알루미늄·유리섬유·필름 3블록 |
| 입력목록 | 입력목록 | 읽기만 | 거래처·품목·규격 목록 |

## 아직 안 되는 부분 / 제한 (정확히 적습니다)

- **실제 Google 로그인·시트 저장은 이 환경에서 종단 검증하지 않았습니다.** OAuth 클라이언트 ID/SECRET이 없어서, 이 VM에서는 `/api/health`는 `configured:false`, `/api/me`는 미로그인, `/api/production`은 401, `/auth/google`은 503을 반환하는 것까지만 확인했습니다. Google OAuth 설정(1번)과 환경변수(2번)를 채운 뒤 Vercel에 배포해야 실제 로그인·저장이 동작합니다.
- **세션이 메모리 저장소입니다.** 서버를 재시작하면 로그인이 풀리고, Vercel 등 서버리스·다중 인스턴스 환경에서는 인스턴스마다 세션이 달라질 수 있습니다. 실사용 전에는 Redis 등 외부 세션 저장소로 교체하는 것을 권장합니다. 액세스 토큰도 세션 메모리에만 있습니다.
- **Netlify 배포는 미완성입니다** (5번 절 참조). Vercel을 쓰세요.
- **회사 메일이 Google Workspace가 아닐 경우 로그인이 되지 않습니다.** sjthn.com 메일은 Hiworks MX를 쓰고 있어, 그 메일 계정으로 Google OAuth를 할 수 없을 수 있습니다. 이 경우 Google Workspace 계정을 만들거나 로그인 방식을 바꿔야 합니다.
- **동시 편집 충돌 방지, 권한(읽기 전용 직원 등), 감사 로그가 없습니다.** 로그인한 회사 메일 계정은 모두 입력·수정이 가능합니다.
- **월별 통계는 생산량 합계·건수만 집계합니다.** 재고·BOM 자동 차감은 없습니다 (내부용과 동일하게 범위 밖입니다).

## 테스트 결과 (이 VM, 2026-12-11)

- `node --check server.js / api/index.js / public/app.js` 통과.
- `npm install` 성공 (Node v24.22.1).
- 로컬 실행(PORT 3101): `/api/health` → `configured:false`, `/api/me` → 미로그인, `/` → 200, `/api/production?machine=2` → 401 (로그인 필요), `/auth/google` → 503 (OAuth 미설정). 모두 의도한 동작입니다.
- 시트 읽기: 입력목록 11개 목록(거래처 21, 품목 15, 제품규격 22, 알루미늄규격 26, 유리섬유규격 12, 필름규격 30 등)을 `data/seed.json`에 내장했습니다. 작업일보 건수는 2호기 877, 5호기 921, 3호기 123행(최신순)입니다.
