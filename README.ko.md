<p align="center">
  <img src="docs/assets/banner.png" alt="evershield는 API 응답, 렌더링된 페이지, 번들을 검사합니다" width="100%" />
</p>

# evershield

**당신의 유료 기능, 사실은 CSS로만 가려져 있을지 모릅니다.** evershield는
앱을 직접 열어 요금제별로 "받은 것"과 "보이는 것"을 비교하고, 무료 사용자가
Pro 데이터를 들고 있으면 알려 줍니다. 명령 하나면 되고, 함께 설치되는
라이브러리가 없고, 어떤 데이터도 내 컴퓨터 밖으로 나가지 않습니다.

```bash
npx evershield check
```

[![npm](https://img.shields.io/npm/v/evershield)](https://www.npmjs.com/package/evershield)
[![license](https://img.shields.io/github/license/inviy/evershield)](LICENSE)
[![false positives](https://img.shields.io/badge/false%20positives-0%20on%2052%20real%20builds-brightgreen)](docs/corpus.md)

[English](README.md)

## 왜 만들었나

제 사이드 프로젝트에 "Pro 전용" 지표가 있었습니다. 무료 사용자에게는
흐리게(blur) 처리하고 자물쇠 아이콘을 얹었습니다. 잠긴 것처럼 보였습니다.
그런데 개발자 도구를 열어 보니, 진짜 숫자가 모든 무료 사용자의 JSON
응답에도, 블러 아래 DOM에도 그대로 있었습니다.

가지고 있던 도구 어느 것도 이걸 유출로 보지 않았습니다. 비밀값 스캐너는
숫자를 잡지 않고, 린트도 테스트도 통과했고, 화면은 시킨 대로 동작했습니다.
버그는 "서버가 데이터를 보내고, 화면이 안 보여주기로 한 것" 자체였습니다.

## 어떤 문제인가

직접 만들든 AI 코딩 에이전트가 만들든, 유료 플랜은 이렇게 만들어지기
쉽습니다. API는 전체 객체를 내려주고, 화면이 플랜에 없는 부분을 흐리게,
숨기게, 잠기게 처리합니다. 개발자 도구 탭 하나면 보이고, 웹앱을 역공학하는
에이전트 도구는 이제 이걸 자동으로 읽어 갑니다.

| 겉보기 | 무료 사용자가 실제로 가진 것 |
|---|---|
| Pro 숫자는 블러, 카드엔 자물쇠 | DOM 안의 그 숫자 |
| 차트 자리에 "업그레이드하면 보여요" | API 응답 안의 차트 데이터 |
| 깔끔한 프로덕션 빌드 | 번들 안의 결제 키, `.map` 안의 원본 소스 |

## 내 앱에 바로 써 보기

앱을 평소처럼 켜 두고 이렇게 입력합니다.

```bash
npx evershield check
```

준비는 이게 전부입니다. 내 컴퓨터에서 돌고 있는 앱을 찾아, 이미 깔려 있는
크롬이나 엣지로 화면을 열고, 받기만 하고 보여 주지 않는 데이터를 알려
줍니다. 무료 계정과 유료 계정을 비교하려면 열리는 창에서 한 번씩만 로그인해
두면 됩니다.

```bash
npx evershield login free
npx evershield login pro
npx evershield check
```

```
/report
  ✖ free already receives data only pro is shown
      GET /api/report
        burstiness  0.4419  (blurred on the page)
        advice      Cut the second paragraph and lead with numbers.
      Checked by changing these values: pro's page changed, free's did not.
      …
/lessons
  ✖ free receives all 12 items of a list and the page shows 3; pro sees the rest
      …
/account
  ✓ held back from free on the server: invoices[].total

2 leaks on 2 pages. 6 responses read, 13 page loads replayed with changed values.
```

시험해 볼 앱이 없다면 `npx evershield demo`가 유료 화면을 CSS로만 가린 작은
앱을 대신 검사해 보여 줍니다. `demo --fixed`는 같은 앱을 고친 모습입니다.

## 어떻게 확신하나

화면의 글자와 응답의 글자를 맞춰 보는 것만으로는 추측입니다. 응답의 3과
화면의 3은 아무 관계가 없을 수 있고, 값이 글자 없이 막대그래프로만 그려질
수도 있습니다. 그래서 evershield는 읽는 데서 멈추지 않습니다. 화면을 녹화해
두고, 값을 하나씩 바꿔 다시 열어 보고, 누구의 화면이 달라지는지 봅니다.

- Pro 화면은 달라지고 무료 화면은 그대로인데 무료도 그 값을 받았다: **유출**
- 둘 다 달라진다: 함께 쓰는 데이터라 문제없음
- 흐리게 처리된 글자가 달라진다: 블러 뒤에 진짜 값이 있음
- 흐리게 처리된 글자가 그대로다: 자리만 채운 가짜 값. 올바른 방식이라 알리지 않음

다시 열 때 앱의 API 호출에는 녹화해 둔 응답이 대신 답합니다. 그래서 실험이
서버의 API를 다시 부르거나 무언가를 저장하는 일은 없습니다.

[작은 시험용 앱 40개](docs/accuracy.md)로 쟀습니다. 실제 앱에서 흔한 방식으로
새는 앱 20개와 새는 것처럼 보이기만 하는 앱 20개입니다. 새는 앱은 20개 모두
찾았고, 나머지는 하나도 잘못 지목하지 않았습니다. 이전 버전 0.7.1은 4개를
찾고 6개를 잘못 지목했습니다. 직접 만든 시험용 앱이므로 "이 경우들은 확인된다"
정도로 읽어 주세요. 일반적인 적중률이 아닙니다.

## 그 밖에 하는 일

| 보는 곳 | 명령 | 잡는 것 |
|---|---|---|
| **돌고 있는 앱** | `check` | 무료 계정 응답에 든 유료 값, 브라우저에서만 자른 목록, 블러 뒤의 진짜 글자, JSON에 든 비밀번호와 토큰 |
| **빌드 결과물** | `scan` | 번들, 앱 패키지, npm 패키지에 든 키, 내부 주소, 소스맵 |
| **API 약속** | `audit` | 적어 둔 엔드포인트에서, 그 요금제가 받으면 안 된다고 정한 필드 |

`surface`는 `check`의 엔진을 설정 파일에 적은 페이지와 계정으로만 돌립니다.
모든 결과에는 응답 경로, DOM 선택자, 파일 중 하나와 확신도, 고치는 방법이
붙습니다. 찾은 비밀값은 전부 출력하지 않습니다. `--html report.html`을 붙이면
그 사용자가 보는 화면과 블러를 걷어 낸 같은 화면을 나란히 담은 보고서가
나옵니다.

## 누구에게 쓸모 있나

- **쓸모 있는 경우:** 무료와 유료 플랜이 있는 웹앱을 운영하고, 특히 빠르게
  또는 AI 코딩 에이전트로 만들었고, 사용자보다 먼저 알고 싶을 때. `scan`만으로도
  npm 패키지 배포 전 점검에 쓸 수 있습니다
  (`npm pack` 후 `npx evershield scan <패키지>.tgz`).
- **맞지 않는 경우:** 남의 서비스 취약점 찾기(명령줄은 내 컴퓨터의 주소만
  엽니다), 모의해킹 대체, 저장소 기록용 비밀값 스캐너 대체. 공개 주소에서
  노출된 키나 열린 DB 권한, 빠진 보안 헤더를 찾는 도구는 이미 많습니다. 이
  도구는 로그인한 뒤에 벌어지는 일을 봅니다.

## 솔직한 한계

- `check`는 화면이 열릴 때 받은 것만 봅니다. 눌러야 오는 데이터, 웹소켓으로
  오는 데이터, 다른 사이트의 프레임 안은 보지 않습니다.
- 계정이 하나뿐이면 블러 뒤의 값은 찾지만, 화면에 없는 값이 유료 데이터인지는
  알 수 없습니다. 이런 값은 "살펴볼 것"으로만 알리고 실패로 치지 않습니다.
- 문서에 박혀 오는 데이터(`__NEXT_DATA__`, React Server Components)는 실험이
  아니라 읽어서 비교하므로 확신도를 중간으로 표시합니다.
- `scan`은 gitleaks, trufflehog와 겹칩니다. 둘 다 돌리세요.
- 사전 공개 단계이고 관리자는 한 명입니다. 지금 가장 도움이 되는 건 이슈와
  오탐 제보입니다.

## 실제 코드로 잰 오탐

빌드 결과물을 보는 규칙은 따로 잽니다. 규칙이 바뀔 때마다 [오탐 코퍼스](docs/corpus.md)로 검사합니다. 브라우저로
배포되는 npm 패키지 42개(React, Vue, Firebase, Supabase, Auth0, Sentry,
Stripe.js 등)와 Next.js·Vite·SvelteKit·Astro·Expo 기본 앱 10개를 실제
배포 형태로 빌드해서 돌립니다. **기본 게이트 기준 오탐 0건**(파일 8,886개,
175MiB). 막히는 1건은 실제 유출(인라인 소스맵이 든 개발 빌드)입니다.

## PR마다 돌리기

```bash
npx evershield init              # evershield.config.json과 GitHub 워크플로 생성
npm run build
npx evershield scan ./dist       # Next.js는 ./.next, 종료 코드 0이면 막을 것 없음
```

문서는 영어로 되어 있습니다: [튜토리얼](docs/tutorial.md) ·
[API 응답 검사](docs/how-to/audit-api-responses.md) ·
[받기만 하고 안 보여 주는 데이터 찾기](docs/how-to/find-cosmetic-paywalls.md) ·
[CI에서 돌리기](docs/how-to/run-in-ci.md) · [규칙](docs/rules.md) ·
[설정](docs/configuration.md)

## 원칙

- **방어 전용.** 내 컴퓨터의 앱이나, 프로젝트 설정에 적은 앱만 엽니다.
- **로컬 전용.** 어떤 데이터도 밖으로 나가지 않습니다. 원격 수집 없음.
- **증거 우선.** 모든 결과에 위치와 확신도가 있습니다. 소음은 버그입니다.
- **CI 우선.** 안정된 종료 코드, JSON·SARIF 출력.

## 라이선스

[MIT](LICENSE). 기여는 [CONTRIBUTING.md](CONTRIBUTING.md), 보안 제보는
[SECURITY.md](SECURITY.md)를 봐 주세요.
