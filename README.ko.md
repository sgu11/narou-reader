[English](README.md) · [한국어](README.ko.md)

![Narou Reader](docs/images/hero-banner.png)

# 나로우 리더

나로우 리더는 소설가가 되자, 녹턴, 카쿠요무, 알파폴리스, TALES의 일본어 웹소설을
읽고 한국어로 번역하는 자체 호스팅 앱입니다. 가족과 서재를 공유하고 일본어
원문과 한국어 번역을 읽으며, 원하는 판본을 기기에 저장해 오프라인에서도 이어 읽을 수 있습니다.

- **여러 사이트에서 수집** — 다섯 사이트의 랭킹을 둘러보고 작품 정보, 회차 목록, 원문을 가져옵니다. v2 랭킹은 사이트별로 한 번에 30위씩 최대 90위까지 볼 수 있습니다. 작품 소개는 접힌 상태로 제공하며, 표시된 작품의 소개를 백그라운드에서 번역합니다. 저장한 번역은 랭킹과 작품 상세에서 재사용합니다.
- **가족 공용 서재** — 구독과 번역은 가족이 공유하고, 읽기 진행도와 이어 읽기는 프로필별로 저장합니다.
- **구조화된 JA → KO 번역** — 줄거리 요약을 다음 회차로 이어가고, 각 청크의 `<active_reference>`에 확정 표기와 독음, 말투 메모를 넣습니다.
- **줄 단위 품질 검사** — 모델 호출 없이 규칙 기반 검사를 다시 실행하고, 개별 줄을 교정하거나 AI 의미 검수를 요청해 선택한 제안을 반영합니다.
- **Cozy DOM 리더** — JA, KO, JA·KO 대조 보기를 전환합니다. 자체 호스팅한 마루부리 글꼴과 작가의 강조점을 지원합니다.
- **오프라인 우선 PWA** — 선택한 판본을 다운로드합니다. 서비스 워커가 저장한 콘텐츠를 열고 IndexedDB가 기기 내 목록과 동기화 대기 중인 읽기 위치를 보관합니다.

## v2 화면 미리보기

### JA·KO 대조 리더

![일본어와 한국어 문단, ‘계절’ 위의 강조점, 하단 플로팅 도구 모음이 있는 v2 리더](docs/images/showcase-reader-bilingual.png)

_일본어 문단 바로 아래에서 한국어 번역을 읽습니다. ‘계절’ 위의 점은 작가의 강조를 살립니다._

### 가족 공용 서재

![계속 읽기 카드, 독서 진행률, 작품 표지가 있는 v2 공용 서재](docs/images/showcase-library.png)

_가족이 서재를 공유합니다. 이어서 읽기를 누르면 현재 프로필에 저장된 회차와 위치로 돌아갑니다._

### 번역 용어집

![작품 번역 지침, 확정된 인명, 지명 후보가 보이는 v2 용어집](docs/images/showcase-workbench.png)

_작품별 번역 지침을 작성하고, 인명과 지명을 추가하거나 제안된 용어를 검토합니다._

## 시스템 아키텍처

```mermaid
flowchart LR
    sources["소설가가 되자 · 녹턴 · TALES<br/>카쿠요무 · 알파폴리스"] --> app["Next.js App Router<br/>모듈러 모놀리스"]
    app <--> postgres[("PostgreSQL")]
    app <--> redis[("Redis")]
    postgres <--> workers["워커 복제본"]
    redis --> workers
    workers <--> llms["OpenCode Go · DeepSeek<br/>OpenRouter"]
    app --> reader["온라인 Cozy DOM 리더"]
    reader <--> offline["오프라인 · 서비스 워커와 IndexedDB"]
```

PostgreSQL이 판본과 작업 상태를 보관합니다. Redis의 신호를 받은 워커는
리스로 작업을 획득하고 새 판본을 발행합니다. 오프라인 리더는 각 프로필이
직접 내려받은 스냅샷을 엽니다.

## 번역 및 품질 관리 흐름

```mermaid
flowchart TD
    source["원문 HTML<br/>#60;ruby#62; 독음과 강조점"] --> context["줄 번호 #91;1#93;…#91;N#93;<br/>줄거리 요약과 #60;active_reference#62;"]
    context --> model["Worker LLM"]
    model --> decode["디코딩 및 정리<br/>문장부호 · 괄호"]
    decode --> lint["규칙 기반 검사<br/>줄 배치 · 일본어 잔류<br/>문장부호 · 글로서리"]
    lint -->|발행 가능| editions["대표 판본과 이전 판본 보관"]
    lint -->|교정 가능| repair["문제가 있는 줄만 교정"]
    repair -->|다시 검사| lint
    repair -->|필요시| reviewer["Reviewer 추가 검토"]
    reviewer -->|다시 검사| lint
    editions --> audit["리더 · 요청 시 AI 의미 검수"]
    audit --> apply["선택한 줄 교정을 한 번에 반영"]
    apply --> editions
```

교정 결과를 발행하기 전에 원문과 대상 판본을 재확인합니다. 이전 판본은 보관함에서 계속 읽을 수 있습니다.

## 저장소 구조 및 기술 스택

| 경로                                         | 역할                                         | 기술                                         |
| -------------------------------------------- | -------------------------------------------- | -------------------------------------------- |
| `src/app`, `src/components`                  | 페이지, HTTP 라우트, UI                      | Next.js 16 App Router, React, Tailwind CSS 4 |
| `src/modules/<module>/domain`, `application` | 도메인 규칙, 유스케이스, 작업 흐름           | TypeScript                                   |
| `src/modules/<module>/infra`, `api`          | 원문 어댑터, 저장소, 번역 제공자, API 스키마 | Cheerio, Drizzle ORM, Zod                    |
| `scripts/worker.ts`                          | 백그라운드 작업과 순차 번역 세션             | Node.js, PostgreSQL, Redis                   |
| `tests`                                      | 단위, 데이터베이스, 브라우저 검증            | Vitest, Playwright                           |

## 빠른 시작

### 로컬 개발

Node.js 22와 `package.json`에 지정된 pnpm 버전을 설치합니다.
PostgreSQL과 Redis를 실행하고 환경 설정 예시를 복사합니다.

```bash
cp .env.example .env
pnpm install --frozen-lockfile
```

`.env`에 데이터베이스와 Redis URL, 번역 제공자를 설정합니다.
마이그레이션을 실행한 뒤 앱을 시작합니다.

```bash
pnpm db:migrate
pnpm dev
```

<http://localhost:3000>을 열고 별도 터미널에서 워커를 시작합니다.

```bash
pnpm worker
```

### 지원 LLM 제공자

| 제공자      | `TRANSLATION_PROVIDER` | 필수 설정            |
| ----------- | ---------------------- | -------------------- |
| OpenCode Go | `opencode-go`          | `OPENCODE_API_KEY`   |
| DeepSeek    | `deepseek-native`      | `DEEPSEEK_API_KEY`   |
| OpenRouter  | `openrouter`           | `OPENROUTER_API_KEY` |

앱과 워커에 같은 제공자 설정을 사용합니다. `TRANSLATION_DEFAULT_MODEL`로
제공자의 기본 모델을 바꿀 수 있습니다. 번역 설정에서는 Worker, Reviewer,
System 모델과 인스턴스 공통 지침을 관리합니다.

### Docker Compose 자체 호스팅

Compose로 앱, 워커 복제본, PostgreSQL, Redis를 실행합니다.
`.env.production`을 설정하고 서비스 진입점의 접근을 제어한 뒤,
`/api/ready`를 확인하고 워커를 시작합니다.
배포, 상태 확인, 롤백 절차는 [운영 가이드](docs/runtime-operations.md)를 참고하세요.

## 문서

- [아키텍처](docs/architecture.md) — 모듈 경계, 프로필 상태, 오프라인 저장, 작업 리스
- [리더 렌더링](docs/reader-rendering.md) — Cozy 레이아웃, 글꼴, 강조점 표시
- [번역 계약](docs/translation-prompts.md) — 프롬프트, 번역 문맥, 출력, 검증
- [번역 작업실](docs/translation-workbench.md) — 일괄 작업, 글로서리, 품질 검사, 교정
- [운영 가이드](docs/runtime-operations.md) — 배포, 마이그레이션, 테스트 환경 격리

### 검증

DB 테스트에는 격리된 `TEST_DATABASE_URL`을 사용하고 브라우저 테스트에는
테스트 데이터를 넣은 별도 DB를 사용합니다.
자세한 설정은 [검증 환경 준비](docs/runtime-operations.md#verification-and-isolation)를 참고하세요.

```bash
pnpm check
pnpm test
pnpm test:db
pnpm test:browser
```

## 라이선스 및 이미지

코드는 [MIT 라이선스](LICENSE)를 따릅니다. `public/fonts/`에 포함된
글꼴은 [마루부리 OFL.txt](public/fonts/maruburi/OFL.txt)와
[Pretendard JP LICENSE.txt](public/fonts/pretendard-jp/LICENSE.txt) 등 각각의 라이선스를 따릅니다.

배너의 소설 문장과 모든 화면 예시는 데모를 위해 새로 만든 텍스트만 사용합니다.
