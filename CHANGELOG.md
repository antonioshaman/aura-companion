# Changelog

## [2.16.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.15.0...aura-companion-v2.16.0) (2026-12-26)


### Features

* **workspace:** add local Ollama sessions, Council reviews, IDE and project explorer ([#499](https://github.com/antonioshaman/aura-companion/issues/499)) ([2be294c](https://github.com/antonioshaman/aura-companion/commit/2be294c00151cf621d2972a5dd15dadb08c3142c))


### Bug Fixes

* **chat:** recover stale event cursors and protect mobile and IME input ([#497](https://github.com/antonioshaman/aura-companion/issues/497)) ([00e7e87](https://github.com/antonioshaman/aura-companion/commit/00e7e870e5a05f38040f9289b81bf13d08213931))

## [2.15.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.14.0...aura-companion-v2.15.0) (2026-12-17)


### Features

* **chat:** show session activity and improve mobile chat and session recovery ([#495](https://github.com/antonioshaman/aura-companion/issues/495)) ([cd86608](https://github.com/antonioshaman/aura-companion/commit/cd866085c086403dd1e51ae887bb29512c896ad8))

## [2.14.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.13.2...aura-companion-v2.14.0) (2026-12-05)


### Features

* **radar:** prioritize verified updates and record release checks ([#493](https://github.com/antonioshaman/aura-companion/issues/493)) ([63bc68d](https://github.com/antonioshaman/aura-companion/commit/63bc68d328b38b8e5a78d5ccc04bc2a0a4f894dd))

## [2.13.2](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.13.1...aura-companion-v2.13.2) (2026-11-29)


### Bug Fixes

* **codex:** reconnect once after a WebSocket failure ([92bf8e1](https://github.com/antonioshaman/aura-companion/commit/92bf8e189093fefde784edc0e59a993d60c67a4f))
* **council:** invoke shipped skills explicitly in Codex ([5dd6feb](https://github.com/antonioshaman/aura-companion/commit/5dd6feb306d151a92f7b6e226fd827decc5d9776))

## [2.13.1](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.13.0...aura-companion-v2.13.1) (2026-11-27)


### Bug Fixes

* **models:** refresh account catalogs through Codex CLI ([9421b53](https://github.com/antonioshaman/aura-companion/commit/9421b53c31e345cf6502aa9c15d5890fbcacab43))

## [2.13.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.12.0...aura-companion-v2.13.0) (2026-11-26)


### Features

* **radar:** add improvement discovery and model freshness ([96c6bd9](https://github.com/antonioshaman/aura-companion/commit/96c6bd9ee9572cdd2fed0f8eea3acc3eb77335e2))

## [2.12.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.11.0...aura-companion-v2.12.0) (2026-11-17)


### Features

* **cli:** aura-companion token prints the token + sign-in links; name the exact COMPANION_ALLOWED_ORIGIN line ([#473](https://github.com/antonioshaman/aura-companion/issues/473)) ([3dd1a38](https://github.com/antonioshaman/aura-companion/commit/3dd1a3885ac33e3afa4681f6355683f86c3dc3ea))


### Bug Fixes

* **a11y,llm-auth:** copy results spoken, new-tab link said, keyboard token toggle, Escape described; typed mid-turn phases (review P3) ([#485](https://github.com/antonioshaman/aura-companion/issues/485)) ([2aaf74a](https://github.com/antonioshaman/aura-companion/commit/2aaf74a94b225c66cd40b92293a820ed8bbcd7ad))
* first-run review P2 batch 2 — sign-in/renewal correctness and screen-reader announcements ([#471](https://github.com/antonioshaman/aura-companion/issues/471)) ([4f4e7af](https://github.com/antonioshaman/aura-companion/commit/4f4e7afeab815c68aeb83b358040c0e7b6a45cd0))
* **install:** `--port`/`--host` really work, readable install without systemd, honest VPS guide, leaner image build (review) ([#483](https://github.com/antonioshaman/aura-companion/issues/483)) ([69534e3](https://github.com/antonioshaman/aura-companion/commit/69534e32deb8365b38f46dfa5db490e1774aa296))
* **llm-auth:** honest root refusal and a way out of "sessions use X instead of the sign-in" ([#475](https://github.com/antonioshaman/aura-companion/issues/475)) ([e33902f](https://github.com/antonioshaman/aura-companion/commit/e33902f834a6788fa119bc23fdc61fe8ad8005bc))
* **llm-auth:** work on current CLI versions — tolerant sign-in transcript, provider check without a proven CLI, honest failure cards ([#480](https://github.com/antonioshaman/aura-companion/issues/480)) ([0888c9a](https://github.com/antonioshaman/aura-companion/commit/0888c9a1fe6e19a2c1e1a67033a1e982610823bf))
* **protocol:** bounded NDJSON lines, guarded recheck routes, bounded sign-in start, one card per repeated failure ([#481](https://github.com/antonioshaman/aura-companion/issues/481)) ([c3818e6](https://github.com/antonioshaman/aura-companion/commit/c3818e6d3ee1e32ad2d606a54bd27307c6add9b8))
* **security:** guard + audit the settings fields that swap session credentials; caller identity in sign-in logs ([#476](https://github.com/antonioshaman/aura-companion/issues/476)) ([46fc793](https://github.com/antonioshaman/aura-companion/commit/46fc7933fe9c03f92c2452c4e880fdd47e60c1cb))
* **service:** durable service files, atomic auth relink, bounded epoch map, readable `logs` failure (review P3) ([#479](https://github.com/antonioshaman/aura-companion/issues/479)) ([e3f8f99](https://github.com/antonioshaman/aura-companion/commit/e3f8f99d2b61e3c866c99964833f24643246c472))
* **ui:** copy works (or says so) on a plain-HTTP server, no stale fallback flag, failure cards off the token path (review P3) ([#482](https://github.com/antonioshaman/aura-companion/issues/482)) ([4078893](https://github.com/antonioshaman/aura-companion/commit/4078893a3e56a53c97b2ae3aa4cab751691c2556))
* **ui:** first-run visual review — raised floating surfaces, calmer warnings, one button system, grouped provider column ([#477](https://github.com/antonioshaman/aura-companion/issues/477)) ([670a4b3](https://github.com/antonioshaman/aura-companion/commit/670a4b354ba488333f85acc63c0ca529e6f4abd9))
* **ui:** sign-in window and failure-card polish (review P3 S-8..S-15) ([#484](https://github.com/antonioshaman/aura-companion/issues/484)) ([09f9c3d](https://github.com/antonioshaman/aura-companion/commit/09f9c3dd6a8859f7e9ababf3f4f170d8b7a8b94d))

## [2.11.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.10.0...aura-companion-v2.11.0) (2026-11-16)


### Features

* **auth:** add the LLM auth status foundation (phase 1a) ([#455](https://github.com/antonioshaman/aura-companion/issues/455)) ([394d91e](https://github.com/antonioshaman/aura-companion/commit/394d91e976b9206817a18085512b33cfc20541ec))
* **auth:** classify turn failures and clear stale limit banners (phase 1c, tasks 10-13) ([#457](https://github.com/antonioshaman/aura-companion/issues/457)) ([7109319](https://github.com/antonioshaman/aura-companion/commit/7109319dbb12422c2d16370b214c5abd3009f1ec))
* **auth:** live sessions and council pairs move to a new sign-in without being recreated (phase 2d) ([#463](https://github.com/antonioshaman/aura-companion/issues/463)) ([d71bc77](https://github.com/antonioshaman/aura-companion/commit/d71bc77470e5e92aeea05cd1b79b5b1dff74ee38))
* **auth:** LLM auth doctor, status/doctor REST and CLI (phase 1b) ([#456](https://github.com/antonioshaman/aura-companion/issues/456)) ([3e74559](https://github.com/antonioshaman/aura-companion/commit/3e74559a8c8565a9d0eefd9e42d5baddff3103b8))
* **auth:** show turn failures, limit reasons and provider status in the UI (phase 1d, tasks 14-15) ([#458](https://github.com/antonioshaman/aura-companion/issues/458)) ([6a06da0](https://github.com/antonioshaman/aura-companion/commit/6a06da0bcef55ec3265d5d880ac39b4bbf935d19))
* **auth:** sign-in core — staging, attempts and credential promotion (phase 2a) ([#460](https://github.com/antonioshaman/aura-companion/issues/460)) ([3071550](https://github.com/antonioshaman/aura-companion/commit/307155073383621dea97bfec4b960a08ccb11f60))
* **auth:** sign-in REST, auth login CLI, plan check and leak canary (phase 2b) ([#461](https://github.com/antonioshaman/aura-companion/issues/461)) ([d895ff1](https://github.com/antonioshaman/aura-companion/commit/d895ff10ea2fd170dd8b117797a7ad93e4176e7c))
* **auth:** sign-in window, entry points, plan check and "sign-in restored" cards (phase 2c) ([#462](https://github.com/antonioshaman/aura-companion/issues/462)) ([f84f4c6](https://github.com/antonioshaman/aura-companion/commit/f84f4c6a47b74dfc153fcd83cb7daaad9d64b01a))


### Bug Fixes

* **auth:** create the CLI config dir before a sign-in — Codex refused a missing CODEX_HOME ([#465](https://github.com/antonioshaman/aura-companion/issues/465)) ([2c22373](https://github.com/antonioshaman/aura-companion/commit/2c223730942e1923945aea464d9446867c5a3c72))
* **auth:** keep turn-failure cards after reload and align the Codex auth badge (phase 1 follow-ups) ([#459](https://github.com/antonioshaman/aura-companion/issues/459)) ([61c75b3](https://github.com/antonioshaman/aura-companion/commit/61c75b3f2a9b0049bab66df178602c7a51ffa4a8))
* first-run review P2 batch — sign-in contrast, missing-CLI hint, safer service unit, renewal edge cases ([#469](https://github.com/antonioshaman/aura-companion/issues/469)) ([48e04b5](https://github.com/antonioshaman/aura-companion/commit/48e04b5a725c31b03cea9ab98b1afce74a2f0982))
* **install:** one install path for Ubuntu, macOS and Windows (WSL2) ([#468](https://github.com/antonioshaman/aura-companion/issues/468)) ([0224aab](https://github.com/antonioshaman/aura-companion/commit/0224aabb6a487717345c0d6b23b537dbb94baa3c))
* **onboarding:** build the first-run wizard on the in-browser sign-in ([#467](https://github.com/antonioshaman/aura-companion/issues/467)) ([e987c8a](https://github.com/antonioshaman/aura-companion/commit/e987c8a308e452326493ec95dc239f31cc8feb34))
* **security:** allow the server's own loopback origin and block DNS-rebinding and cross-site requests on the localhost bypass ([#466](https://github.com/antonioshaman/aura-companion/issues/466)) ([accff45](https://github.com/antonioshaman/aura-companion/commit/accff4522af4da06e5a6bb8f10c2408f097addcd))
* **sessions:** pin session cwd so an agent `cd` cannot split a council pair ([#452](https://github.com/antonioshaman/aura-companion/issues/452)) ([a06354a](https://github.com/antonioshaman/aura-companion/commit/a06354a07c2fd61d140f28a1121d4c475f2bedfe))

## [2.10.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.9.1...aura-companion-v2.10.0) (2026-11-03)


### Features

* **history:** add portable project archives and provider handoff ([#451](https://github.com/antonioshaman/aura-companion/issues/451)) ([96f9a00](https://github.com/antonioshaman/aura-companion/commit/96f9a009789c4c1c28afd57033f4c0b27ff194e5))


### Bug Fixes

* **landing:** keep collapsed FAQ answers out of keyboard navigation ([#447](https://github.com/antonioshaman/aura-companion/issues/447)) ([f92bbb4](https://github.com/antonioshaman/aura-companion/commit/f92bbb400f819c9cd0d9666c3dc116e50d5d661b))
* **mobile:** preserve new-session intent and unsaved editor state ([#449](https://github.com/antonioshaman/aura-companion/issues/449)) ([c330b12](https://github.com/antonioshaman/aura-companion/commit/c330b1248327896683c4d739f952c3c89bc140e6))
* **uiux:** preserve drafts and stabilize mobile session workflows ([#450](https://github.com/antonioshaman/aura-companion/issues/450)) ([584a60c](https://github.com/antonioshaman/aura-companion/commit/584a60c35c2e8c3ec8bcb6ea8ff156b232cd1db6))

## [2.9.1](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.9.0...aura-companion-v2.9.1) (2026-10-30)


### Bug Fixes

* **a11y:** complete chat keyboard and announcement flows ([#445](https://github.com/antonioshaman/aura-companion/issues/445)) ([7be358d](https://github.com/antonioshaman/aura-companion/commit/7be358dd31475277b5bb0484a5bf2c3aa7b89ddc))

## [2.9.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.8.0...aura-companion-v2.9.0) (2026-10-30)


### Features

* **checks:** UI/UX aura-check rules with a strict baseline and a rendered axe scan in council reviews (phase D) ([#437](https://github.com/antonioshaman/aura-companion/issues/437)) ([a6fc32c](https://github.com/antonioshaman/aura-companion/commit/a6fc32c86e0f7346b8492025b195e48f7276eb5f))


### Bug Fixes

* **a11y:** close the true findings of the uiux baseline and the rendered scan ([#440](https://github.com/antonioshaman/aura-companion/issues/440)) ([42bed03](https://github.com/antonioshaman/aura-companion/commit/42bed03ce595899243c5b0cdedcbdbcb1973ff53))
* **a11y:** keyboard-scrollable regions, no alerts in the Playground, and the rendered scan in CI ([#443](https://github.com/antonioshaman/aura-companion/issues/443)) ([fdf78bd](https://github.com/antonioshaman/aura-companion/commit/fdf78bde3a1d1f1db01e300f5ed660785a5e579c))
* **ci:** smoke boots stop registering as installs on the stats Worker ([#438](https://github.com/antonioshaman/aura-companion/issues/438)) ([484c2d5](https://github.com/antonioshaman/aura-companion/commit/484c2d5353085506f989aadb19dcac3b1187d2de))
* **uiux:** close release review findings and verify rendered routes ([#444](https://github.com/antonioshaman/aura-companion/issues/444)) ([f148fe4](https://github.com/antonioshaman/aura-companion/commit/f148fe4ba168d70c9c365f7381adae56e4901467))

## [2.8.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.7.2...aura-companion-v2.8.0) (2026-10-28)


### Features

* **council:** per-pair token budget guard that pauses automatic activity ([#427](https://github.com/antonioshaman/aura-companion/issues/427)) ([3b14416](https://github.com/antonioshaman/aura-companion/commit/3b144166330997a55510e369370f6f2c136f7cb4))
* **guards:** surface guard denials in Aura with a one-shot "Allow once" ([#428](https://github.com/antonioshaman/aura-companion/issues/428)) ([4818153](https://github.com/antonioshaman/aura-companion/commit/481815345d1cbabe0bfa090333a87df590c2e2d0))
* **landing:** show npm downloads for the last 30 days in the footer ([#419](https://github.com/antonioshaman/aura-companion/issues/419)) ([414b548](https://github.com/antonioshaman/aura-companion/commit/414b548c81d33bf480756d3892f3c38f6bebf5e4))
* **sessions:** create a missing project folder and clone its repo on session start ([#420](https://github.com/antonioshaman/aura-companion/issues/420)) ([a45e11b](https://github.com/antonioshaman/aura-companion/commit/a45e11bcd5714fd3d5f5f2177e5bd178f7c454e5))
* **skills:** apply the owner's B5 decisions — ui-ux-pro-max ships, container exposure, GHCR image, impeccable skills (phase B5) ([#435](https://github.com/antonioshaman/aura-companion/issues/435)) ([741c2b7](https://github.com/antonioshaman/aura-companion/commit/741c2b75210e4e5c0158eb9319464c03222ba3f5))
* **skills:** expose the shipped UI/UX toolkit to Claude and Codex sessions at spawn (phase B3) ([#433](https://github.com/antonioshaman/aura-companion/issues/433)) ([a8189e5](https://github.com/antonioshaman/aura-companion/commit/a8189e5cb8d66f553cd3ded6ebea58944d9707e7))
* **skills:** platform rules for Mini Apps, iOS and Android, an audit method and token ladder, with enrichment verifiers and a controlled eval (phase C) ([#436](https://github.com/antonioshaman/aura-companion/issues/436)) ([8dd579c](https://github.com/antonioshaman/aura-companion/commit/8dd579c28d1067ebe425d2087fc2d9e82bf0b3f3))
* **skills:** ship the UI/UX skill pack in the npm tarball and a new server image, with fail-closed package gates (phase B4) ([#434](https://github.com/antonioshaman/aura-companion/issues/434)) ([250ac91](https://github.com/antonioshaman/aura-companion/commit/250ac91169e15b32158a4961cb846f2a0e7325e0))
* **skills:** shipped skills manifest with a fail-closed ship gate and an ownership marker (phase B1) ([#431](https://github.com/antonioshaman/aura-companion/issues/431)) ([dfaa82a](https://github.com/antonioshaman/aura-companion/commit/dfaa82aee1c06057241a2a35024835f61daf6540))
* **skills:** skill-pack module with a read-only versioned tree and marker-guarded copies (phase B2) ([#432](https://github.com/antonioshaman/aura-companion/issues/432)) ([7b1a547](https://github.com/antonioshaman/aura-companion/commit/7b1a547fdf2fbf3cc1e826a6dad7df5e8d5920a4))
* **skills:** UI/UX source catalog, pinned vendoring and the council catalog in the repo (phase A + task 4) ([#429](https://github.com/antonioshaman/aura-companion/issues/429)) ([ab95b21](https://github.com/antonioshaman/aura-companion/commit/ab95b21a513526d0738884aa46066617bffaa8e4))


### Bug Fixes

* **app:** keep the new-session form open when "+" is tapped before the session list loads ([#422](https://github.com/antonioshaman/aura-companion/issues/422)) ([d570554](https://github.com/antonioshaman/aura-companion/commit/d570554e7aeb217c6fcb6431ae64bfdbfcabe9ee))
* **app:** stop yanking the phone into an old session while the new-session form is in use ([#424](https://github.com/antonioshaman/aura-companion/issues/424)) ([14fc9d2](https://github.com/antonioshaman/aura-companion/commit/14fc9d28950d522e72bbbfc32dca6a92c2a4dadf))
* **landing:** stop scroll flicker in Chrome on macOS by dropping the header backdrop blur and the ambient glow blur ([#417](https://github.com/antonioshaman/aura-companion/issues/417)) ([2be44d5](https://github.com/antonioshaman/aura-companion/commit/2be44d5194a9011698dd3d9b2301da487e25a509))
* **landing:** stop the grey full-page flash near the screenshot carousel in Chrome on macOS ([#418](https://github.com/antonioshaman/aura-companion/issues/418)) ([5836252](https://github.com/antonioshaman/aura-companion/commit/583625297b9fd4e36aaee6e7829b0dff1ad0d2a3))
* **platform:** stop orphaning Hetzner servers and leaking secrets via user_data ([#426](https://github.com/antonioshaman/aura-companion/issues/426)) ([76dbcf2](https://github.com/antonioshaman/aura-companion/commit/76dbcf29b225db8a4e2315acdda87f467a56d4d8))
* **server:** recover from package-update restart storms and keep agent browsers per session until archive ([#423](https://github.com/antonioshaman/aura-companion/issues/423)) ([8c9917a](https://github.com/antonioshaman/aura-companion/commit/8c9917aa9e4738b9ea8bc7f07d2ddfb9783c99d8))
* **server:** skip stale sessions and cap concurrent relaunches on boot resume ([#425](https://github.com/antonioshaman/aura-companion/issues/425)) ([751e52d](https://github.com/antonioshaman/aura-companion/commit/751e52d87490fee00a96cdf3d984edc0c232ee7a))
* **sessions:** remove a sudo-created project folder when its clone fails ([#421](https://github.com/antonioshaman/aura-companion/issues/421)) ([2175a6d](https://github.com/antonioshaman/aura-companion/commit/2175a6d4938860e194c52e57aa3bb902e7dab37e))
* **sidebar:** show "Continue in new session" in the row menu of active sessions ([#414](https://github.com/antonioshaman/aura-companion/issues/414)) ([e91b5df](https://github.com/antonioshaman/aura-companion/commit/e91b5df25e90fe1b6b7c4253532495c779fa077e))

## [2.7.2](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.7.1...aura-companion-v2.7.2) (2026-10-19)


### Bug Fixes

* **sessions:** hold the continue-in-new draft on the server so a reload can't lose it ([#412](https://github.com/antonioshaman/aura-companion/issues/412)) ([eb2afa0](https://github.com/antonioshaman/aura-companion/commit/eb2afa0a9049645c580c3788c643fd8969ab4f87))

## [2.7.1](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.7.0...aura-companion-v2.7.1) (2026-10-19)


### Bug Fixes

* **server:** fail a relaunch whose CLI binary is missing instead of reporting success ([#410](https://github.com/antonioshaman/aura-companion/issues/410)) ([d2ddb6f](https://github.com/antonioshaman/aura-companion/commit/d2ddb6facf02db0c80544c118439d7331bc20995))
* **server:** require ownership proof before reaping codex app-server orphans; surface id-less codex errors ([#408](https://github.com/antonioshaman/aura-companion/issues/408)) ([328c13a](https://github.com/antonioshaman/aura-companion/commit/328c13a1b36f75666ddf44ff0174cb40eb5bcb15))
* **server:** route every auto-relaunch exit through one abortRelaunch tail ([#409](https://github.com/antonioshaman/aura-companion/issues/409)) ([c398c98](https://github.com/antonioshaman/aura-companion/commit/c398c98d7c4e23c6ee7cef73c85afd28124c9870))
* **sessions:** close the deferred handoff review items ([#407](https://github.com/antonioshaman/aura-companion/issues/407)) ([50c2bf9](https://github.com/antonioshaman/aura-companion/commit/50c2bf96091275d47fd7ed71ff8116924ef408a4))

## [2.7.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.6.0...aura-companion-v2.7.0) (2026-10-19)


### Features

* **sidebar:** show a muted "Usage unavailable" link instead of hiding the usage badge on failure ([#400](https://github.com/antonioshaman/aura-companion/issues/400)) ([73fc803](https://github.com/antonioshaman/aura-companion/commit/73fc803e37d0656a197bd8040120edbae2ed6823))


### Bug Fixes

* **council:** land the PR [#188](https://github.com/antonioshaman/aura-companion/issues/188) UI review fixes on current main ([#404](https://github.com/antonioshaman/aura-companion/issues/404)) ([1581228](https://github.com/antonioshaman/aura-companion/commit/1581228fe95d3c7a081933d77ae6f75e8287f973))
* **images:** sniff real media type from magic bytes on upload ([#140](https://github.com/antonioshaman/aura-companion/issues/140)) ([6d3acd4](https://github.com/antonioshaman/aura-companion/commit/6d3acd4b6771785971da9820fb1ce35f34dbaded))
* **server:** compute context_used_percent with the same formula as the browser meter ([#405](https://github.com/antonioshaman/aura-companion/issues/405)) ([1907124](https://github.com/antonioshaman/aura-companion/commit/1907124f9d6e23b534eaa24e5da4ab78e0ade452))
* **server:** only reap provably server-spawned CLIs and re-verify before SIGKILL ([#403](https://github.com/antonioshaman/aura-companion/issues/403)) ([f2b2976](https://github.com/antonioshaman/aura-companion/commit/f2b2976772776fcca1979d1e08c717d1553d5ed4))
* **sessions:** continue a Council pair as a pair, and keep the backend on solo handoff ([#401](https://github.com/antonioshaman/aura-companion/issues/401)) ([369c06e](https://github.com/antonioshaman/aura-companion/commit/369c06e204d1ce6ebb35ee5d8c79aca7204eb11f))

## [2.6.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.5.0...aura-companion-v2.6.0) (2026-10-19)


### Features

* **council:** complexity triage gate — solo / economy / full before any roster ([#389](https://github.com/antonioshaman/aura-companion/issues/389)) ([fe85084](https://github.com/antonioshaman/aura-companion/commit/fe850840ac3c246ff33ee0d293276d430f3c962e))
* **council:** OBSERVER-SOUL.md — observer identity split out of the system prompt ([#391](https://github.com/antonioshaman/aura-companion/issues/391)) ([96f9ab4](https://github.com/antonioshaman/aura-companion/commit/96f9ab45748c96d98f2c62dbc1d5676dde659c3d))
* **diagnostics:** Diagnostics page and background KB / memory analyzer ([#396](https://github.com/antonioshaman/aura-companion/issues/396)) ([81db267](https://github.com/antonioshaman/aura-companion/commit/81db26760eab465d25cc78ff691257dce12348e8))
* **landing:** answer "why not just Claude Code/Codex" and add English page ([#376](https://github.com/antonioshaman/aura-companion/issues/376)) ([ea515df](https://github.com/antonioshaman/aura-companion/commit/ea515dfe9fb75d47c14a8f599cf298b74de61b64))
* **sessions:** offer one-click handoff to a new session when context overflows ([#381](https://github.com/antonioshaman/aura-companion/issues/381)) ([4c72e0a](https://github.com/antonioshaman/aura-companion/commit/4c72e0a5493c19386c45376294d006ed477d764f))


### Bug Fixes

* **council:** reject checkpoints with missing artifacts; show when checks and reviews happened ([#397](https://github.com/antonioshaman/aura-companion/issues/397)) ([34ff012](https://github.com/antonioshaman/aura-companion/commit/34ff0128ca38f7b7c7fa7fffd1db6a06062c727e))
* **home:** cap the new-session model list so Opus 5.5 isn't pushed off-screen ([#386](https://github.com/antonioshaman/aura-companion/issues/386)) ([605f49d](https://github.com/antonioshaman/aura-companion/commit/605f49d493127e124f659e5ef6fd5d9bbd5ac37a))
* **home:** size the new-session model list to the room above the trigger ([#387](https://github.com/antonioshaman/aura-companion/issues/387)) ([4a23591](https://github.com/antonioshaman/aura-companion/commit/4a23591718ce3aa32ae911a019e9170cbc8e3c11))
* **landing:** stop scroll flicker by dropping the blend mode on the fixed scanline overlay ([#399](https://github.com/antonioshaman/aura-companion/issues/399)) ([e809c86](https://github.com/antonioshaman/aura-companion/commit/e809c86fde521a8c1d4396716e2544c3c646c5c6))
* **models:** stop labelling verified models "Untested" ([#379](https://github.com/antonioshaman/aura-companion/issues/379)) ([9730490](https://github.com/antonioshaman/aura-companion/commit/9730490cf19277b030fe69eb9c98c75b3ba9a79f))
* **server:** defer the drift kill until every parallel tool call is answered ([#392](https://github.com/antonioshaman/aura-companion/issues/392)) ([8344fe4](https://github.com/antonioshaman/aura-companion/commit/8344fe4c07dd22dd878e29d34a8d5d9ab0e6fc92))
* **server:** key checkpoint-watcher debounce by (file, mtimeNs) so a superseded checkpoint is never silently lost ([#382](https://github.com/antonioshaman/aura-companion/issues/382)) ([6a0ed1b](https://github.com/antonioshaman/aura-companion/commit/6a0ed1b77a318b77120b184ae488c0f9a0205d59))
* **server:** let the drift kill wait for the main thread's running tool call ([#388](https://github.com/antonioshaman/aura-companion/issues/388)) ([78ec29b](https://github.com/antonioshaman/aura-companion/commit/78ec29b707ce88a75563a52c1e7e4628df27bc57))
* **sessions:** offer the context-overflow handoff to Codex sessions and to sessions whose CLI is dead ([#384](https://github.com/antonioshaman/aura-companion/issues/384)) ([9a58919](https://github.com/antonioshaman/aura-companion/commit/9a58919addb7bfcf653dc1d9fcaa17f190e7f751))
* **sessions:** prune stale handoff briefs after a successful continue-in-new, never the operator's notes ([#383](https://github.com/antonioshaman/aura-companion/issues/383)) ([19b70c8](https://github.com/antonioshaman/aura-companion/commit/19b70c8b2504f7aefe9ea139364346ad74ae18db))
* **stats:** fit the companion-stats Worker in the KV free-tier budget ([#393](https://github.com/antonioshaman/aura-companion/issues/393)) ([52a9f7e](https://github.com/antonioshaman/aura-companion/commit/52a9f7e9ece68eadd2b14b0fbb6ecdaa6228d551))

## [2.5.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.4.0...aura-companion-v2.5.0) (2026-10-16)


### Features

* **council:** built-in second-opinion review on another model ([#372](https://github.com/antonioshaman/aura-companion/issues/372)) ([3474220](https://github.com/antonioshaman/aura-companion/commit/347422088409396136eade6a634bef4f7e3c9c9e))
* **council:** observer rigor — RU claims, no re-review of answered checkpoints, unverified rubber stamps, probe isolation, unreviewed checkpoints ([#368](https://github.com/antonioshaman/aura-companion/issues/368)) ([8a56a8d](https://github.com/antonioshaman/aura-companion/commit/8a56a8d36a88e28e30730f04d89157228e029d28))
* **session:** auto-resume sessions after a usage limit resets ([#369](https://github.com/antonioshaman/aura-companion/issues/369)) ([8de9cf5](https://github.com/antonioshaman/aura-companion/commit/8de9cf587e993ad45ba99129938fd32253f17a55))
* **telemetry:** real Codex turn usage, enriched cache telemetry, cache-rewrite hints ([#365](https://github.com/antonioshaman/aura-companion/issues/365)) ([cf703dc](https://github.com/antonioshaman/aura-companion/commit/cf703dcc4b62447bd78a5f67828ea2dd93336300))


### Bug Fixes

* **chat:** collapse repeated restart/drift-recovery markers in the feed ([#370](https://github.com/antonioshaman/aura-companion/issues/370)) ([7ceb6e3](https://github.com/antonioshaman/aura-companion/commit/7ceb6e372f079bfaa81dda71dcc8a2a4da86afc2))
* **council:** drift-liveness kill guards, silent-stdio discriminator, archived-restore bounce (prod sync) ([#354](https://github.com/antonioshaman/aura-companion/issues/354)) ([fefa8c0](https://github.com/antonioshaman/aura-companion/commit/fefa8c0f6f56da7ba37cc15eea9deecf8858c491))
* **council:** enforce read-only sandbox for codex observer; tolerate codex 'warning' notification ([#355](https://github.com/antonioshaman/aura-companion/issues/355)) ([46fae23](https://github.com/antonioshaman/aura-companion/commit/46fae234679b009fbc7c8d503791110f356afb24))
* **council:** host-built observer reviews carry the wake echo so STOP/WARN are not blanket-downgraded to NOTE ([#361](https://github.com/antonioshaman/aura-companion/issues/361)) ([2b4f586](https://github.com/antonioshaman/aura-companion/commit/2b4f586a69e7bb107be3ba6b8f085a92e0f1cacc))
* **council:** observer findings render as cards after a liveness probe ([#374](https://github.com/antonioshaman/aura-companion/issues/374)) ([1ef1848](https://github.com/antonioshaman/aura-companion/commit/1ef18489b82b255fe8d2e8b388f1e0118f4b56c4))
* **council:** recover a codex observer whose wake goes silent ([#371](https://github.com/antonioshaman/aura-companion/issues/371)) ([4adb655](https://github.com/antonioshaman/aura-companion/commit/4adb655ed94f914cc32076e2e1461c3639364f8a))
* **council:** stale review never answers a fresh wake; render observer findings as cards; codex web_search flag ([#358](https://github.com/antonioshaman/aura-companion/issues/358)) ([c933db9](https://github.com/antonioshaman/aura-companion/commit/c933db91c7639e6f1677a6ff3156dbda8fa5b0c1))
* **council:** start a fresh codex thread on observer prompt drift; tooling failure is not a finding ([#357](https://github.com/antonioshaman/aura-companion/issues/357)) ([790e90f](https://github.com/antonioshaman/aura-companion/commit/790e90f6fe0a467cc33ca0e6e748082efcb7d4c0))
* **drift:** an open subagent tool call keeps a quiet tree alive (15 min ceiling) ([#356](https://github.com/antonioshaman/aura-companion/issues/356)) ([2d5110a](https://github.com/antonioshaman/aura-companion/commit/2d5110a77a51b65bb8c0184705ad796eba89ddf5))
* macOS CI, orphan reaper SIGKILL escalation, council log noise, interrupted-turn label, repo hygiene ([#363](https://github.com/antonioshaman/aura-companion/issues/363)) ([fe937ff](https://github.com/antonioshaman/aura-companion/commit/fe937ff48bbee4c0f6bd9c68cdbf86aca2f6e9de))
* **models:** honest model dropdown and persistent fallback notice ([#367](https://github.com/antonioshaman/aura-companion/issues/367)) ([f080dc8](https://github.com/antonioshaman/aura-companion/commit/f080dc871011da4074d0ba4b14dc7091a816b76b))
* **models:** show fresh Claude models when the model list fails to load ([#375](https://github.com/antonioshaman/aura-companion/issues/375)) ([9fa0971](https://github.com/antonioshaman/aura-companion/commit/9fa0971a1d846f083ae6e2c06070035bfbf1c8bc))
* **session:** a model switch actually persists across relaunch ([#360](https://github.com/antonioshaman/aura-companion/issues/360)) ([a9c8972](https://github.com/antonioshaman/aura-companion/commit/a9c897263c8e8f1eb4bb33e8b4459dcc358d41ee))
* **session:** drift recovery delivers the stalled reply; init probe never interrupts real work ([#366](https://github.com/antonioshaman/aura-companion/issues/366)) ([78d7c22](https://github.com/antonioshaman/aura-companion/commit/78d7c2228d4e7c2e7aad1f35f37650aa18547e62))
* **session:** resume sessions that were alive before a server restart without waiting for a browser ([#362](https://github.com/antonioshaman/aura-companion/issues/362)) ([78e5f80](https://github.com/antonioshaman/aura-companion/commit/78e5f80f14770b38439271bbaa846669626044e9))
* **ui:** render aborted_tools resume bookkeeping as the restart marker, not a red error ([#359](https://github.com/antonioshaman/aura-companion/issues/359)) ([abdcdee](https://github.com/antonioshaman/aura-companion/commit/abdcdee8b9e89647bb5d0167b0a3391574cfc19f))
* **ws:** auto-restore the dialog after a server restart via a heartbeat watchdog ([#352](https://github.com/antonioshaman/aura-companion/issues/352)) ([f18fe31](https://github.com/antonioshaman/aura-companion/commit/f18fe31b39afe99ff1810db34e894878e8051d85))


### Performance Improvements

* **server:** gate secret-redaction rules so session saves stop blocking the event loop ([#364](https://github.com/antonioshaman/aura-companion/issues/364)) ([30ea99f](https://github.com/antonioshaman/aura-companion/commit/30ea99fb204b83c630d9a284f408a3b40e8f418a))

## [2.4.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.3.0...aura-companion-v2.4.0) (2026-10-14)


### Features

* **home:** show coding-CLI sign-in status in the New Session screen ([#350](https://github.com/antonioshaman/aura-companion/issues/350)) ([f219ce6](https://github.com/antonioshaman/aura-companion/commit/f219ce68dbd4bdff2e86ff6ccc5055d03becb9fe))


### Bug Fixes

* **landing:** actualize auraco.space — council chronology, 22 named experts, voice/avatar removal ([#343](https://github.com/antonioshaman/aura-companion/issues/343)) ([a9d72e1](https://github.com/antonioshaman/aura-companion/commit/a9d72e12ce4625f32efc47a97bcfd043e460c9bd))
* **landing:** self-updating release version + card/SBP donations via CloudTips ([#345](https://github.com/antonioshaman/aura-companion/issues/345)) ([cb2e939](https://github.com/antonioshaman/aura-companion/commit/cb2e939e4129724f7825fd8b34dc487e668f8a6d))
* **server:** keep active model across relaunch + drop false-positive systemd worktree banner ([#349](https://github.com/antonioshaman/aura-companion/issues/349)) ([e2020d0](https://github.com/antonioshaman/aura-companion/commit/e2020d0b6d1485b0eec77ab36973ae0bda45d8e5))
* **telemetry:** WS-3 prompt-cache audit — mid-session inject guard, per-turn cache log, interrupted-frame meter fix ([#346](https://github.com/antonioshaman/aura-companion/issues/346)) ([b4d28ab](https://github.com/antonioshaman/aura-companion/commit/b4d28ab482f00adc1d4a5fe6dd4d8a866b3ded85))
* **ws-bridge:** session model reflects the model actually used, not the spawn --model ([#348](https://github.com/antonioshaman/aura-companion/issues/348)) ([71eaf70](https://github.com/antonioshaman/aura-companion/commit/71eaf708c6b3547435b63a4a7385502379da3edc))
* **ws-bridge:** WS-3 inject guard actually fires; tolerate codex skills/changed ([#347](https://github.com/antonioshaman/aura-companion/issues/347)) ([abf8310](https://github.com/antonioshaman/aura-companion/commit/abf8310abaf7c1989c6f72cb4f3ef2daa74249a5))

## [2.3.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.2.0...aura-companion-v2.3.0) (2026-10-12)


### Features

* **guards:** Claude Code hook pack that gates the costliest agent actions ([#336](https://github.com/antonioshaman/aura-companion/issues/336)) ([698c769](https://github.com/antonioshaman/aura-companion/commit/698c7696c0ee2ef322e88577c227d78b143b962e))
* **metrics:** measure reply delivery and regression-test the init-probe reconnect path ([#340](https://github.com/antonioshaman/aura-companion/issues/340)) ([3efe901](https://github.com/antonioshaman/aura-companion/commit/3efe9018b258e37f119838fe3ef4a7e5eaa68827))
* **packs:** aura-check — lessons from 19 projects as executable checks ([#341](https://github.com/antonioshaman/aura-companion/issues/341)) ([783820a](https://github.com/antonioshaman/aura-companion/commit/783820a2a4f4d627ad1093599ae8703c6106f1c1))
* **sessions:** isolate parallel sessions in dedicated git worktrees by default ([#342](https://github.com/antonioshaman/aura-companion/issues/342)) ([23408af](https://github.com/antonioshaman/aura-companion/commit/23408afbe88e481b79bf0ae341279057d2e2a120))
* **sessions:** solo sessions and on-demand knowledge base by default ([#337](https://github.com/antonioshaman/aura-companion/issues/337)) ([7458cb6](https://github.com/antonioshaman/aura-companion/commit/7458cb6349dc542c8dcdc1db9f4ea202e5250f30))


### Bug Fixes

* **recorder:** redact npm/Gonka/Telegram/KEY=value secrets in recordings, sessions, logs and handoffs ([#338](https://github.com/antonioshaman/aura-companion/issues/338)) ([daff24a](https://github.com/antonioshaman/aura-companion/commit/daff24aa8a54d91f8a7255a5d001b655b5fdabf5))

## [2.2.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.1.0...aura-companion-v2.2.0) (2026-10-12)


### Features

* aura meta-diet, part 2 — observer reliability, orchestrator split, AuraBench results ([#334](https://github.com/antonioshaman/aura-companion/issues/334)) ([bce5926](https://github.com/antonioshaman/aura-companion/commit/bce5926d486c0ea59b6ec4965deff38d954573a9))


### Bug Fixes

* **council:** host adopts group-less observer review files and stamps the model ([#331](https://github.com/antonioshaman/aura-companion/issues/331)) ([0a30349](https://github.com/antonioshaman/aura-companion/commit/0a30349c990107343b0d127c1374172ce95e166d))
* **session:** stalled answers caught in seconds; reconnect no longer swallows the next message ([#335](https://github.com/antonioshaman/aura-companion/issues/335)) ([d60c663](https://github.com/antonioshaman/aura-companion/commit/d60c6634e474dec3edb7415f41460f5bd59879a6))

## [2.1.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.0.1...aura-companion-v2.1.0) (2026-10-07)


### Features

* **diagnostics:** event-loop lag detector and CLI wait channels for stdout stalls ([#322](https://github.com/antonioshaman/aura-companion/issues/322)) ([7cd16c8](https://github.com/antonioshaman/aura-companion/commit/7cd16c8a07cfc1459a71c4b936264d1d9c3a715b))


### Bug Fixes

* drain pendingMessages on turn_completed; override drift suppression when user messages pending ([#327](https://github.com/antonioshaman/aura-companion/issues/327)) ([97f6a32](https://github.com/antonioshaman/aura-companion/commit/97f6a323b361e9576929b4516915bee884277a7d))

## [2.0.1](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v2.0.0...aura-companion-v2.0.1) (2026-10-02)


### Bug Fixes

* **session:** drift detector kills only on undelivered model output (P7/FIX-DRIFT-FALSE-KILLS) ([#317](https://github.com/antonioshaman/aura-companion/issues/317)) ([cf2ce66](https://github.com/antonioshaman/aura-companion/commit/cf2ce66f95d13e448434b51ffeb059e84d9aae2a))

## [2.0.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.17.0...aura-companion-v2.0.0) (2026-10-02)


### Features

* aura meta-diet — one learning system, lean context, observer reliability, AuraBench harness ([#278](https://github.com/antonioshaman/aura-companion/issues/278)) ([0869448](https://github.com/antonioshaman/aura-companion/commit/0869448c3fb2619362a03199530597e8037e6014))
* **council:** data-derived tier policy + review-depth thresholds (PRO economy Story 3) ([#208](https://github.com/antonioshaman/aura-companion/issues/208)) ([118a847](https://github.com/antonioshaman/aura-companion/commit/118a847150183fcbf80eb7aa5f40a9bea1d8aa3b))
* **council:** fail-closed per-seat model tier decision (PRO economy Story 2) ([#207](https://github.com/antonioshaman/aura-companion/issues/207)) ([b36f1f7](https://github.com/antonioshaman/aura-companion/commit/b36f1f732ee31b18c43861366037835d9299dd82))
* **council:** persistent run-stats store + complexity signal (PRO economy Story 1) ([#206](https://github.com/antonioshaman/aura-companion/issues/206)) ([f34865e](https://github.com/antonioshaman/aura-companion/commit/f34865e587838e89a8ba0b018d03ae9c23d92304))
* **council:** persistent skip-if-unchanged result cache (PRO economy spec Story 2) ([#210](https://github.com/antonioshaman/aura-companion/issues/210)) ([422b0ce](https://github.com/antonioshaman/aura-companion/commit/422b0ce94a913c5d71750d58ab68fc837137953c))
* **council:** quality-floor guardrail + CI fixture gate (PRO economy Story 4) ([#209](https://github.com/antonioshaman/aura-companion/issues/209)) ([4df1e6c](https://github.com/antonioshaman/aura-companion/commit/4df1e6c8cf78a9e9946f829ee06c29834d1e806c))
* **council:** universal adaptive advisor selection, retire 2-stack router (RC-2) ([#202](https://github.com/antonioshaman/aura-companion/issues/202)) ([77657b4](https://github.com/antonioshaman/aura-companion/commit/77657b4f7410309c9b0266303176d8e15cc78982))
* **council:** workspace-agnostic HTTP routes for run-stats + result-cache ([#211](https://github.com/antonioshaman/aura-companion/issues/211)) ([74a539d](https://github.com/antonioshaman/aura-companion/commit/74a539d5626281a2ce19f1685f1ecd4235495998))
* **landing:** add search and social preview meta tags (P7/LANDING-META) ([#311](https://github.com/antonioshaman/aura-companion/issues/311)) ([2f2c6a3](https://github.com/antonioshaman/aura-companion/commit/2f2c6a36c589c02dca38a530d7e13485f7930d17))


### Bug Fixes

* **aurabench:** extract the diet overlay with portable tar flags (P6/FIX-MAC-TAR) ([#280](https://github.com/antonioshaman/aura-companion/issues/280)) ([#308](https://github.com/antonioshaman/aura-companion/issues/308)) ([ff54fe3](https://github.com/antonioshaman/aura-companion/commit/ff54fe3a751229c8893fa39d878c9287009aa042))
* **council:** gate emit-closure/back-compat in CI + re-hydrate ObserverPanel on focus (observer follow-ups) ([#203](https://github.com/antonioshaman/aura-companion/issues/203)) ([8e3c206](https://github.com/antonioshaman/aura-companion/commit/8e3c2068d685a0391ac2c558b51f1414499360ae))
* **security:** cap request bodies at 64 MiB, chunked included (P7/SEC-S9) ([#294](https://github.com/antonioshaman/aura-companion/issues/294)) ([8ee66b3](https://github.com/antonioshaman/aura-companion/commit/8ee66b3bc5979c076eae83ee38212751a3332ed1))
* **security:** cron jobs default to the safe permission mode (P7/SEC-S5-CRON-DEFAULT) ([#307](https://github.com/antonioshaman/aura-companion/issues/307)) ([955e958](https://github.com/antonioshaman/aura-companion/commit/955e9584ec103b1a016b4a6ab87bc8abe39c40a1))
* **security:** gate /ws/cli upgrade to direct loopback on the ws transport (P7/SEC-S3) ([#290](https://github.com/antonioshaman/aura-companion/issues/290)) ([1240f24](https://github.com/antonioshaman/aura-companion/commit/1240f24db7e1032c6c31c73593d5b8a34e250a14))
* **security:** keep sha256 diagnostics in logs, IP for chunked bodies, 0o600 on existing secret files (P7/FIX-P7-REVIEW) ([#305](https://github.com/antonioshaman/aura-companion/issues/305)) ([293ef29](https://github.com/antonioshaman/aura-companion/commit/293ef2907689af240d397584dba71389eb6c5b05))
* **security:** localhost bypass ignores reverse-proxied requests (P7/SEC-S1) ([#286](https://github.com/antonioshaman/aura-companion/issues/286)) ([22723b2](https://github.com/antonioshaman/aura-companion/commit/22723b2fd3bbc5025a62fe3960cceae51aa54123))
* **security:** mask secrets in server log lines (P7/LOG-MASK) ([#298](https://github.com/antonioshaman/aura-companion/issues/298)) ([8672620](https://github.com/antonioshaman/aura-companion/commit/8672620e9162f4a70837faef0c42fa501f17fedb))
* **security:** restrict /api CORS to COMPANION_ALLOWED_ORIGIN (P7/SEC-S2) ([#288](https://github.com/antonioshaman/aura-companion/issues/288)) ([e1bb242](https://github.com/antonioshaman/aura-companion/commit/e1bb242fdaf36ef82e3041a6bf729a798cc1c296))
* **security:** stop printing the auth token in the startup log (P7/SEC-S6) ([#292](https://github.com/antonioshaman/aura-companion/issues/292)) ([b9d73c6](https://github.com/antonioshaman/aura-companion/commit/b9d73c69ac96d5237f52934035b6d03b1d58731e))
* **security:** write secret stores with mode 0o600 (P7/SEC-S7) ([#296](https://github.com/antonioshaman/aura-companion/issues/296)) ([05e67ad](https://github.com/antonioshaman/aura-companion/commit/05e67ad7bf92b3323ae49c4671151166485c5c06))
* **server:** drift detector uses adapter's last-frame-received ts, not transcript mtime ([#201](https://github.com/antonioshaman/aura-companion/issues/201)) ([4f47e7a](https://github.com/antonioshaman/aura-companion/commit/4f47e7aa738e35d500ed38e159b4307d09e951e0))
* **server:** give --resume spawns a longer init-frame canary deadline ([#197](https://github.com/antonioshaman/aura-companion/issues/197)) ([c572e28](https://github.com/antonioshaman/aura-companion/commit/c572e28f34c44be9dcb7a5e064bc599a66ce2eb0))
* **server:** kickoff via user-frame + interrupt to force CLI system.init emit ([#200](https://github.com/antonioshaman/aura-companion/issues/200)) ([7b7192a](https://github.com/antonioshaman/aura-companion/commit/7b7192a090080462bc9d634e0cafefb449fa2f3f))
* **server:** resolveJsonlPath must mirror CLI's `_`→`-` slug conversion, not only `/`→`-` ([#204](https://github.com/antonioshaman/aura-companion/issues/204)) ([902965c](https://github.com/antonioshaman/aura-companion/commit/902965c37510deb2d0d2033c2b6d983a3b777929))
* **ui:** derive Claude context meter from per-turn occupancy so it drops after /compact ([#196](https://github.com/antonioshaman/aura-companion/issues/196)) ([cbd9b60](https://github.com/antonioshaman/aura-companion/commit/cbd9b60d9aae42cedbe47d28eccdb58151085437))


### Miscellaneous Chores

* release 2.0.0 ([#313](https://github.com/antonioshaman/aura-companion/issues/313)) ([a83ebd3](https://github.com/antonioshaman/aura-companion/commit/a83ebd3ace651757921dae6869a866d7afed6ec9))

## [1.17.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.16.0...aura-companion-v1.17.0) (2026-09-12)


### Features

* **server:** compaction-advisory banner on session-jsonl milestones ([#190](https://github.com/antonioshaman/aura-companion/issues/190)) ([218a7ab](https://github.com/antonioshaman/aura-companion/commit/218a7ab9467fed6234b5fa10801145796b9579f6))
* **server:** orphan-reaper recognises stdio-transport Claude subprocesses ([#187](https://github.com/antonioshaman/aura-companion/issues/187)) ([9af8794](https://github.com/antonioshaman/aura-companion/commit/9af8794f7a83ae1ba9edc98aa146dbb0400ee8f0))
* **server:** recurring-silence model rotation (model-agnostic durable fix) ([#182](https://github.com/antonioshaman/aura-companion/issues/182)) ([4908b01](https://github.com/antonioshaman/aura-companion/commit/4908b01ea7ae27b1b73cd673ada0f32fd8babea3))
* **server:** silent-stdio drift detector — periodic transcript vs jsonl freshness check ([#189](https://github.com/antonioshaman/aura-companion/issues/189)) ([6467311](https://github.com/antonioshaman/aura-companion/commit/646731165b5d916ba8787804d50fe1ab25ee175c))
* **sweep:** manual "Sweep orphans" cleanup affordance ([#186](https://github.com/antonioshaman/aura-companion/issues/186)) ([eea5a0c](https://github.com/antonioshaman/aura-companion/commit/eea5a0c91f13f561079c5172f566ce3e121efce5))
* **ui:** show context-usage meter for Claude sessions (parity with Codex) ([#193](https://github.com/antonioshaman/aura-companion/issues/193)) ([33ac3f2](https://github.com/antonioshaman/aura-companion/commit/33ac3f22f3eae3a22c4dd30b2b673c9391b00480))


### Bug Fixes

* **deploy:** resolve bun by absolute path in aura-restart.sh ([#192](https://github.com/antonioshaman/aura-companion/issues/192)) ([ba99a12](https://github.com/antonioshaman/aura-companion/commit/ba99a12cdef393ced782bf08b601dbffed24788d))
* **server:** relaunch surviving-but-deaf sessions (live PID, dead adapter) after Bun restart ([#184](https://github.com/antonioshaman/aura-companion/issues/184)) ([856dbbb](https://github.com/antonioshaman/aura-companion/commit/856dbbbb9ed9a5ddb559ffc204accd4465814682))
* **server:** report live backend as connected instead of stale starting ([#185](https://github.com/antonioshaman/aura-companion/issues/185)) ([fb00f7d](https://github.com/antonioshaman/aura-companion/commit/fb00f7d4d9282e5a9bf395bb841219a32a52c424))
* **server:** validate resume target before discarding cliSessionId (P2-1) ([#194](https://github.com/antonioshaman/aura-companion/issues/194)) ([99152b9](https://github.com/antonioshaman/aura-companion/commit/99152b9ff29af7e14b081d27f23e5a0c46dd46e9))
* **stability:** merge stability-audit-followups (9 commits from Codex council session) ([#191](https://github.com/antonioshaman/aura-companion/issues/191)) ([0aca94e](https://github.com/antonioshaman/aura-companion/commit/0aca94e012e307706a23b57be28dcd9765893aea))

## [1.16.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.15.0...aura-companion-v1.16.0) (2026-09-10)


### Features

* **council:** convergence badge on active sessions + got-045 dedup fix ([#167](https://github.com/antonioshaman/aura-companion/issues/167)) ([26d406e](https://github.com/antonioshaman/aura-companion/commit/26d406e0417dbc0ed691e08927c33014c413afb4))
* **server:** drive Claude CLI over stdio stream-json instead of --sdk-url ([#169](https://github.com/antonioshaman/aura-companion/issues/169)) ([c675c7f](https://github.com/antonioshaman/aura-companion/commit/c675c7f0e47f867ad842965288e6b34e23f3d663))
* **server:** force-init-probe on --resume respawn to unstick post-grace recovery ([#181](https://github.com/antonioshaman/aura-companion/issues/181)) ([1883464](https://github.com/antonioshaman/aura-companion/commit/18834645c41c80305c5bbf490be76dc36c858287))
* **server:** init-frame health canary — surface CLI regressions on first spawn ([#179](https://github.com/antonioshaman/aura-companion/issues/179)) ([6771472](https://github.com/antonioshaman/aura-companion/commit/677147218c54aec15f12c65bb3293222b19f7f92))
* **server:** pre-spawn substitution for known-broken Claude models ([#176](https://github.com/antonioshaman/aura-companion/issues/176)) ([d5c4905](https://github.com/antonioshaman/aura-companion/commit/d5c4905ef52b46dd6cd295b46e9e1d6872d0753d))
* **server:** replay last unanswered user_message on adapter respawn ([#177](https://github.com/antonioshaman/aura-companion/issues/177)) ([05b1976](https://github.com/antonioshaman/aura-companion/commit/05b19762a6b98b6267a1349c94e2a7339216f921))
* **server:** silent-stdio watchdog + Claude model fallback chain ([#175](https://github.com/antonioshaman/aura-companion/issues/175)) ([c55cdc5](https://github.com/antonioshaman/aura-companion/commit/c55cdc518f7780cddf0ee254693c6881f030f1e5))
* **server:** tune silent-stdio watchdog default 60s→300s + AURA_SILENT_STDIO_TIMEOUT_MS env override ([#180](https://github.com/antonioshaman/aura-companion/issues/180)) ([99249a1](https://github.com/antonioshaman/aura-companion/commit/99249a17c2b3a9b9387135d40aaac1cdb9943644))


### Bug Fixes

* **codex:** make onInitError additive so the launcher's recovery survives bridge attach ([#173](https://github.com/antonioshaman/aura-companion/issues/173)) ([5208108](https://github.com/antonioshaman/aura-companion/commit/52081082fd747cc2ecdf9257fbdcb6b659cd0193))
* **codex:** prefer model tier over version when falling back ([#166](https://github.com/antonioshaman/aura-companion/issues/166)) ([c2210d8](https://github.com/antonioshaman/aura-companion/commit/c2210d8ab0151b78d3a0b4e668ec45a51d21a420))
* **codex:** retry init thread/start on "Not initialized" race + re-arm spawn checkpoint after observer relaunch ([#172](https://github.com/antonioshaman/aura-companion/issues/172)) ([ae5a288](https://github.com/antonioshaman/aura-companion/commit/ae5a2884bd45027a60c6e8f3e8f6ebd73b7d05bb))
* **council:** close 16 review findings on the codex-init + review-ownership fixes ([#174](https://github.com/antonioshaman/aura-companion/issues/174)) ([1a68032](https://github.com/antonioshaman/aura-companion/commit/1a68032869a79539c18ea3ae3eecb17cc6a7a454))
* **council:** normalize observer finding shape and gate the skill drift canary ([#163](https://github.com/antonioshaman/aura-companion/issues/163)) ([01c72df](https://github.com/antonioshaman/aura-companion/commit/01c72df3769427e28a572afa991c632e1826b6a6))
* **council:** rescan reviews dir before degrading on wake timeout ([#165](https://github.com/antonioshaman/aura-companion/issues/165)) ([26f3b4a](https://github.com/antonioshaman/aura-companion/commit/26f3b4a2853cce868040d1a430c8d585004f1789))
* **pwa:** auto-apply waiting service worker so stale browsers refresh ([#170](https://github.com/antonioshaman/aura-companion/issues/170)) ([d6f31c5](https://github.com/antonioshaman/aura-companion/commit/d6f31c5f7f3a3a261e4774b46ac71aa3221935b5))
* **server:** capture real shell PATH — brace-delimit ${PATH} + user-local-first fallback ([#168](https://github.com/antonioshaman/aura-companion/issues/168)) ([b0dc858](https://github.com/antonioshaman/aura-companion/commit/b0dc85895eab3eb03a7c96716060fa345baa27f0))
* **server:** require two consecutive fast resume-deaths before discarding cliSessionId ([#171](https://github.com/antonioshaman/aura-companion/issues/171)) ([46455ec](https://github.com/antonioshaman/aura-companion/commit/46455ec3c95bb19023bef8b1dd57a93d6b43bd28))

## [1.15.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.14.0...aura-companion-v1.15.0) (2026-08-31)


### Features

* **codex:** absorb newer app-server notifications without protocol drift ([#151](https://github.com/antonioshaman/aura-companion/issues/151)) ([3c72c99](https://github.com/antonioshaman/aura-companion/commit/3c72c99255a2b97f00a861e541071558ca8e8c51))
* **settings:** add model-list refresh + cache/config diagnostics ([#149](https://github.com/antonioshaman/aura-companion/issues/149)) ([aff7fcf](https://github.com/antonioshaman/aura-companion/commit/aff7fcfccb8bea6c030b7647c228c626c809b9ee))
* **task-panel:** flag 'agent active but not reporting' when task list is stale ([#158](https://github.com/antonioshaman/aura-companion/issues/158)) ([f20db3a](https://github.com/antonioshaman/aura-companion/commit/f20db3acebab181fcb0cc9dac486aadbb5053d65))
* **telemetry:** count distinct humans online, not installs ([#159](https://github.com/antonioshaman/aura-companion/issues/159)) ([fd2f61d](https://github.com/antonioshaman/aura-companion/commit/fd2f61d389d40077e9d7d558d69e127527a6813d))


### Bug Fixes

* **app:** PWA update prompt + council review & codex/auth/sidebar fixes ([#162](https://github.com/antonioshaman/aura-companion/issues/162)) ([6cacd74](https://github.com/antonioshaman/aura-companion/commit/6cacd74b9bc900f361a8688a7bfc67dbe6501f43))
* **council:** re-arm dead fs.watch watchers + implement EC-13 failsafe tick ([#157](https://github.com/antonioshaman/aura-companion/issues/157)) ([f0c4fd7](https://github.com/antonioshaman/aura-companion/commit/f0c4fd7868bf1f4610800b3b680e9f3d439da433))
* **server:** guard `new URL(req.url)` against malformed request-lines ([#161](https://github.com/antonioshaman/aura-companion/issues/161)) ([adab701](https://github.com/antonioshaman/aura-companion/commit/adab701aa5a4b9b3593be42f6d32b8a50f94ab60))
* **telemetry:** count online people not agent sockets; label install units in badge ([#160](https://github.com/antonioshaman/aura-companion/issues/160)) ([c8e7c8d](https://github.com/antonioshaman/aura-companion/commit/c8e7c8d8a5e154a24c55b1802f20bed645c79516))

## [1.14.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.13.0...aura-companion-v1.14.0) (2026-07-01)


### Features

* **telemetry:** add footer nudge to opt into the global usage counter ([#147](https://github.com/antonioshaman/aura-companion/issues/147)) ([77879e5](https://github.com/antonioshaman/aura-companion/commit/77879e5d29246037de7ccc0a7e33b536e8db025b))

## [1.13.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.12.0...aura-companion-v1.13.0) (2026-07-01)


### Features

* **cleanup:** reclaim leaked CLI processes from archived sessions ([#145](https://github.com/antonioshaman/aura-companion/issues/145)) ([292fc89](https://github.com/antonioshaman/aura-companion/commit/292fc896b3b525d90182efee5eca45cefd34fcfb))
* **settings:** apply provider credentials to running sessions + render auth errors ([#142](https://github.com/antonioshaman/aura-companion/issues/142)) ([b63698c](https://github.com/antonioshaman/aura-companion/commit/b63698cbfa8887581e048d0e87eff5ed0ddf3f76))
* **telemetry:** add live "online now" presence counter ([#141](https://github.com/antonioshaman/aura-companion/issues/141)) ([386007d](https://github.com/antonioshaman/aura-companion/commit/386007d6f37da85ec65c9fc732139512c393d338))
* **telemetry:** default the anonymous usage counter on with an in-app opt-out ([#146](https://github.com/antonioshaman/aura-companion/issues/146)) ([634b198](https://github.com/antonioshaman/aura-companion/commit/634b198fb5fa06a75d2f6dc1cb4f10f1926c3008))

## [1.12.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.11.0...aura-companion-v1.12.0) (2026-06-16)


### Features

* **evals:** add A/B skill delta report ([#137](https://github.com/antonioshaman/aura-companion/issues/137)) ([c1cf28b](https://github.com/antonioshaman/aura-companion/commit/c1cf28ba5a60bb3691e1b812f709ce10ecc7cfdc))
* **evals:** add eval:compare cross-variant delta report ([#134](https://github.com/antonioshaman/aura-companion/issues/134)) ([c18b5ca](https://github.com/antonioshaman/aura-companion/commit/c18b5ca8e68cf1f07249ea5e3482d7348151258f))
* **evals:** add eval:redteam probe registry + deterministic matcher ([#136](https://github.com/antonioshaman/aura-companion/issues/136)) ([f65d301](https://github.com/antonioshaman/aura-companion/commit/f65d301ef392b7021ce9a9bd1e40baad972c1253))
* **evals:** add LLM-judge seam + deterministic calibration scaffold ([#135](https://github.com/antonioshaman/aura-companion/issues/135)) ([b242b50](https://github.com/antonioshaman/aura-companion/commit/b242b50cf1dfc98f01c60c7d23030145cf9f8c8a))
* **evals:** add observer precision/recall dimension to the CI gate ([#132](https://github.com/antonioshaman/aura-companion/issues/132)) ([7673845](https://github.com/antonioshaman/aura-companion/commit/7673845f3b171378e10fecc7484dbc983225f425))
* **evals:** close the human-label loop with a sheet round-trip (Story 3.2) ([#130](https://github.com/antonioshaman/aura-companion/issues/130)) ([0ae1586](https://github.com/antonioshaman/aura-companion/commit/0ae1586a9d74e0e109e6bdf1aa5f4486a186b72f))
* **evals:** golden-task suite + scorecard renderer (Phase 2) ([#128](https://github.com/antonioshaman/aura-companion/issues/128)) ([84537fb](https://github.com/antonioshaman/aura-companion/commit/84537fb53a68c826e01042fb228d37776da0fc30))
* **evals:** grow golden-task suite to 8 + wire eval-memory regression log ([#131](https://github.com/antonioshaman/aura-companion/issues/131)) ([20a3121](https://github.com/antonioshaman/aura-companion/commit/20a3121967fabe4d5060b3065128d5fce8247ca7))
* **evals:** wire the precision corpus into a renderable scorecard ([#133](https://github.com/antonioshaman/aura-companion/issues/133)) ([8768aa7](https://github.com/antonioshaman/aura-companion/commit/8768aa7036d230bb3bf45a538e5065c3aa9de912))
* **models:** model registry overlay + graceful failover ([#139](https://github.com/antonioshaman/aura-companion/issues/139)) ([f888518](https://github.com/antonioshaman/aura-companion/commit/f888518b99657d558eb3b42cd9f1cb209b667797))


### Bug Fixes

* **council:** render observer findings newest-first ([#138](https://github.com/antonioshaman/aura-companion/issues/138)) ([5ba9227](https://github.com/antonioshaman/aura-companion/commit/5ba9227a91bbc5b03b3e5f8e47a01c8cfcc61386))

## [1.11.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.10.0...aura-companion-v1.11.0) (2026-06-15)


### Features

* **evals:** Council Eval Harness Phase 1 — L1 Evaluator, replay CI gate, eval sidecar ([#126](https://github.com/antonioshaman/aura-companion/issues/126)) ([e703d3f](https://github.com/antonioshaman/aura-companion/commit/e703d3f9fa8e70c7bde00cc2ccc32b2fc852cf7d))


### Bug Fixes

* **cli-launcher:** kill restart-survived CLI process on archive/delete ([#114](https://github.com/antonioshaman/aura-companion/issues/114)) ([60e9125](https://github.com/antonioshaman/aura-companion/commit/60e9125c44ca0506272f92fd81790384f2f2833b))
* **codex:** surface error notifications and re-seed stale auth.json copies ([#112](https://github.com/antonioshaman/aura-companion/issues/112)) ([1bb028f](https://github.com/antonioshaman/aura-companion/commit/1bb028fd9c61b163396333d07f3a57b042bc2741))
* **council:** close line-zero review-drop vector and show real event time ([#123](https://github.com/antonioshaman/aura-companion/issues/123)) ([35eb5b9](https://github.com/antonioshaman/aura-companion/commit/35eb5b94ad671207c6376666cfc5920494dee7e6))
* **council:** complete claude+codex observer parity end-to-end ([#118](https://github.com/antonioshaman/aura-companion/issues/118)) ([3b41085](https://github.com/antonioshaman/aura-companion/commit/3b41085bc0f2e80241e1c7941916c64c64f1b241))
* **council:** don't spawn a pair when council was toggled on the claude tab ([#125](https://github.com/antonioshaman/aura-companion/issues/125)) ([f0d10e8](https://github.com/antonioshaman/aura-companion/commit/f0d10e8d8a7042f4201e3436a5a2da93a5287088))
* **council:** gate observer wakes on send-readiness, not isConnected() ([#121](https://github.com/antonioshaman/aura-companion/issues/121)) ([82d855a](https://github.com/antonioshaman/aura-companion/commit/82d855a051dbae7395a98d30c681d1597242e6ac))
* **council:** normalize codex finding shape so non-empty reviews parse ([#122](https://github.com/antonioshaman/aura-companion/issues/122)) ([9b98563](https://github.com/antonioshaman/aura-companion/commit/9b98563ea566ba122820c3678ff2813393e6ae15))
* **council:** normalize codex observer reviews server-side so they parse ([#120](https://github.com/antonioshaman/aura-companion/issues/120)) ([49643d6](https://github.com/antonioshaman/aura-companion/commit/49643d60a8e3d23eae5b582dd924c5992dc6da59))
* **council:** require observer adapter isConnected() before restart-catchup wake ([#119](https://github.com/antonioshaman/aura-companion/issues/119)) ([21eb3b7](https://github.com/antonioshaman/aura-companion/commit/21eb3b771857ff53a9cf20c51f251e08afe52b17))
* **council:** stamp live observer findings with real event time ([#124](https://github.com/antonioshaman/aura-companion/issues/124)) ([3db1ff8](https://github.com/antonioshaman/aura-companion/commit/3db1ff86ef2f4150eb2f5e27081a57bf557c43a8))
* **model-switch:** auto-revert Claude model when CLI 404s on next turn ([#116](https://github.com/antonioshaman/aura-companion/issues/116)) ([455bb17](https://github.com/antonioshaman/aura-companion/commit/455bb17b01372e2bca3707fcc59d4e4289a00634))
* **model-switcher:** reflect Claude model selection in the trigger immediately ([#115](https://github.com/antonioshaman/aura-companion/issues/115)) ([01f144b](https://github.com/antonioshaman/aura-companion/commit/01f144b93b79c61efcbb51aff731c578163ee49c))
* **model:** anchor new-session Claude default to a known-good model and surface launch 404s ([#117](https://github.com/antonioshaman/aura-companion/issues/117)) ([3faf120](https://github.com/antonioshaman/aura-companion/commit/3faf1204781470b6a7320c3b4c84498a7b61939c))

## [1.10.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.9.0...aura-companion-v1.10.0) (2026-06-12)


### Features

* **codex:** switch model in-session via relaunch with launchable-model validation ([#109](https://github.com/antonioshaman/aura-companion/issues/109)) ([9bc62a6](https://github.com/antonioshaman/aura-companion/commit/9bc62a6c6575903bee976ebc7c7ae1d4507d82ca))

## [1.9.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.8.0...aura-companion-v1.9.0) (2026-06-11)


### Features

* **cleanup:** reap orphaned PTY terminals across restarts ([#106](https://github.com/antonioshaman/aura-companion/issues/106)) ([136bb55](https://github.com/antonioshaman/aura-companion/commit/136bb5593dba5750bd71c5f86e9aa900d5e2cfe2))
* **landing:** restore lost auraco.space landing + add usage counter ([#104](https://github.com/antonioshaman/aura-companion/issues/104)) ([e0ac404](https://github.com/antonioshaman/aura-companion/commit/e0ac404e5c22d48ecdb3480ea49dd4f13d0512a9))
* **telemetry:** add opt-in global usage counter ([#102](https://github.com/antonioshaman/aura-companion/issues/102)) ([76418a2](https://github.com/antonioshaman/aura-companion/commit/76418a29b2c95efafd29d7400fb0c10ec452b30d))


### Bug Fixes

* **council:** suppress ghost-group replay on archived-half browser reconnect ([#107](https://github.com/antonioshaman/aura-companion/issues/107)) ([7ef5c78](https://github.com/antonioshaman/aura-companion/commit/7ef5c78d46e3c0158cfe47a0137b96a8fc855943))
* **session-store:** skip *.runtime.json sister files + defensive guard ([#98](https://github.com/antonioshaman/aura-companion/issues/98)) ([ac3fac4](https://github.com/antonioshaman/aura-companion/commit/ac3fac458ca38477002011e0c71239cf33eade9b))

## [1.8.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.7.0...aura-companion-v1.8.0) (2026-06-10)


### Features

* **tasks:** surface snapshot-freshness hint on TASKS panel ([#99](https://github.com/antonioshaman/aura-companion/issues/99)) ([a5be218](https://github.com/antonioshaman/aura-companion/commit/a5be218ed237ff58ebccbccce25515f0d76679fb))

## [1.7.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.6.0...aura-companion-v1.7.0) (2026-06-05)


### Features

* **cleanup:** session-map eviction, boot hygiene + 15 council fixes ([#94](https://github.com/antonioshaman/aura-companion/issues/94)) ([1f12430](https://github.com/antonioshaman/aura-companion/commit/1f12430c765985fb9a13a9121fb1671028104213))
* **models:** dynamic Claude model list via Anthropic /v1/models ([#91](https://github.com/antonioshaman/aura-companion/issues/91)) ([8314318](https://github.com/antonioshaman/aura-companion/commit/831431885be87ff1da60b2d53082cef60ddf4d7b))


### Bug Fixes

* **council-router:** close all 15 findings from PR [#91](https://github.com/antonioshaman/aura-companion/issues/91) 2nd review ([#92](https://github.com/antonioshaman/aura-companion/issues/92)) ([a96a38a](https://github.com/antonioshaman/aura-companion/commit/a96a38a015b97c59cc52d358ab878963be1e4c52))
* **session:** evict in-memory state of archived sessions ([#89](https://github.com/antonioshaman/aura-companion/issues/89)) ([55de874](https://github.com/antonioshaman/aura-companion/commit/55de874f306743d21f3e66159d872ca965b3026f))

## [1.6.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.5.0...aura-companion-v1.6.0) (2026-06-01)


### Features

* **chat:** Continue in new session — text-only handoff from a wedged conversation ([#84](https://github.com/antonioshaman/aura-companion/issues/84)) ([3412955](https://github.com/antonioshaman/aura-companion/commit/34129558f50549cfde4491a1f5cd42ecb293212e))
* **council:** auto-emit spawn-ack checkpoint at pair creation ([#85](https://github.com/antonioshaman/aura-companion/issues/85)) ([221d30b](https://github.com/antonioshaman/aura-companion/commit/221d30b805c88dbd9b6e2608f31d1c30720ec53e))
* **council:** auto-proceed Task 11.1+11.2 — outbound FIFO queue + asymmetric overflow ([#52](https://github.com/antonioshaman/aura-companion/issues/52)) ([de2ac98](https://github.com/antonioshaman/aura-companion/commit/de2ac985b2bf366b3294e2f7730b0bf73a9ba1c8))


### Bug Fixes

* **chat:** auto-downscale images &gt;1900px before upload (Anthropic 2000px limit) ([#83](https://github.com/antonioshaman/aura-companion/issues/83)) ([1cfa5a9](https://github.com/antonioshaman/aura-companion/commit/1cfa5a9aed8f71d749da02cf3fddc6e26fdb21d6))
* **chat:** scope MessageFeed scrollIntoView to nearest scrollable ([#81](https://github.com/antonioshaman/aura-companion/issues/81)) ([29fdee8](https://github.com/antonioshaman/aura-companion/commit/29fdee8cd4253f43bf5d77a267262c4a30a08ce4))
* **council-router:** detect-stack.ts P2/P3 council-review follow-ups (Phase A+B+C) ([#87](https://github.com/antonioshaman/aura-companion/issues/87)) ([926df1a](https://github.com/antonioshaman/aura-companion/commit/926df1a2b51f192d7f801c7e25b0af3009f07c95))
* **onboarding:** correct tip wording + auto-dismiss after 3 sessions ([#78](https://github.com/antonioshaman/aura-companion/issues/78)) ([bd7a6cf](https://github.com/antonioshaman/aura-companion/commit/bd7a6cfebec849a82659d9f0a27811b5378ccca1))
* **ui:** gate iOS standalone PWA html height workaround + de-flake HomePage backend toggle test ([#76](https://github.com/antonioshaman/aura-companion/issues/76)) ([fac1d63](https://github.com/antonioshaman/aura-companion/commit/fac1d6340eab63b11eaeb9ca59f85b98ac958dc0))


### Code Refactoring

* **chat:** extract ResumeIndicator — resume-history banner with CTA + progress variants ([#80](https://github.com/antonioshaman/aura-companion/issues/80)) ([f62f062](https://github.com/antonioshaman/aura-companion/commit/f62f062ab56584cc8d350a1b874793db4e4d9649))
* **chat:** extract shared AssistantAvatar — dedupe MessageFeed + MessageBubble ([#79](https://github.com/antonioshaman/aura-companion/issues/79)) ([b9c3a83](https://github.com/antonioshaman/aura-companion/commit/b9c3a83ac98d2fd332206dcf0f3d5c3d5870b573))

## [1.5.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.4.0...aura-companion-v1.5.0) (2026-05-19)


### Features

* **council:** Phase 3α + 3α' — v2 catalog enrichment + 4-spec A/B acceptance test ([#65](https://github.com/antonioshaman/aura-companion/issues/65)) ([d2324e9](https://github.com/antonioshaman/aura-companion/commit/d2324e9bb4cbfbb502733c2440cf502d38b42078))
* **council:** REST bootstrap for Sidebar glyph after browser reload (PR [#68](https://github.com/antonioshaman/aura-companion/issues/68)) ([#68](https://github.com/antonioshaman/aura-companion/issues/68)) ([20291d7](https://github.com/antonioshaman/aura-companion/commit/20291d75d003b5889ee8489eb76ba43c0fde7ec5))

## [1.4.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.3.2...aura-companion-v1.4.0) (2026-05-15)


### Features

* **auth:** Claude MAX 20x tier verification probe + cache + UI ([#41](https://github.com/antonioshaman/aura-companion/issues/41)) ([edd3dc1](https://github.com/antonioshaman/aura-companion/commit/edd3dc182c679668cd6e20d849067a13dbdffc3f))
* **council:** auto-proceed boundary validator + observer-poll failsafe (Task 10) ([#49](https://github.com/antonioshaman/aura-companion/issues/49)) ([bd092f0](https://github.com/antonioshaman/aura-companion/commit/bd092f0913e8b95356188a21b539ed2a5c52c785))
* **council:** auto-proceed foundation (envelope contract + ClockSource DI + orchestrator turn-state) ([#45](https://github.com/antonioshaman/aura-companion/issues/45)) ([d913166](https://github.com/antonioshaman/aura-companion/commit/d9131667749be80b285ed92cfe4a0d89ddf5ae9d))
* **council:** auto-proceed persistence helpers (state path wrapper + trace JSON + AFK summary) ([#46](https://github.com/antonioshaman/aura-companion/issues/46)) ([6f0a124](https://github.com/antonioshaman/aura-companion/commit/6f0a12451049b65c4336fea4493c8d78437d2dc2))
* **council:** auto-proceed state-machine integration + boot reconcile (Tasks 8+9) ([#48](https://github.com/antonioshaman/aura-companion/issues/48)) ([172619c](https://github.com/antonioshaman/aura-companion/commit/172619c389f9a4c65ecae7751406a37ae4ac13ed))
* **council:** auto-proceed Task 11 foundation — recorder origin, sticky token, denylist module ([#51](https://github.com/antonioshaman/aura-companion/issues/51)) ([904affd](https://github.com/antonioshaman/aura-companion/commit/904affdc4c2d45398e299fd602eb6d2976d2e08e))
* **council:** auto-proceed Task 11 wire-up — 11.6 + 11.7 + 11.8 integration ([#54](https://github.com/antonioshaman/aura-companion/issues/54)) ([3dee080](https://github.com/antonioshaman/aura-companion/commit/3dee0807e01f509b87dc70db7fe8a7d0036966c6))
* **council:** Codex observer auto-wake via turn/start ([#33](https://github.com/antonioshaman/aura-companion/issues/33)) ([9ff5393](https://github.com/antonioshaman/aura-companion/commit/9ff53935798063ed17254e3f0bac29c6008925c5))
* **council:** idle-timer-manager DI module — auto-proceed Task 7 ([#47](https://github.com/antonioshaman/aura-companion/issues/47)) ([1fb19d1](https://github.com/antonioshaman/aura-companion/commit/1fb19d1eb06c1007305ed20c27f7c17b8af3ded7))
* **council:** observer-review fixture corpus + protocol.frame_dropped telemetry ([#29](https://github.com/antonioshaman/aura-companion/issues/29)) ([5d93ed7](https://github.com/antonioshaman/aura-companion/commit/5d93ed79eaa00e31ece496a36d2e935437e6ea40))
* **persistence:** explicit schemaVersion + load-side migration for sessions ([#40](https://github.com/antonioshaman/aura-companion/issues/40)) ([a1a1db8](https://github.com/antonioshaman/aura-companion/commit/a1a1db879a5aff78dbf59c90bf574096a77ce34c))
* **persistence:** flush in-flight streams as interrupted on SIGTERM/SIGINT ([#38](https://github.com/antonioshaman/aura-companion/issues/38)) ([9a7fd27](https://github.com/antonioshaman/aura-companion/commit/9a7fd272107cf855201f2712b4ae515fa10b1da7))
* **persistence:** migrate session storage from $TMPDIR to ~/.companion/sessions ([#37](https://github.com/antonioshaman/aura-companion/issues/37)) ([984aed2](https://github.com/antonioshaman/aura-companion/commit/984aed2d6d24f0d057f92f652b339542a77e39bd))
* **persistence:** streamStatus field + interrupted bubble flush on CLI disconnect ([#35](https://github.com/antonioshaman/aura-companion/issues/35)) ([005c648](https://github.com/antonioshaman/aura-companion/commit/005c648d359e8f9ba8e394f865932ed2d7f4d82b))
* **recorder:** redact secrets at write, 0600 file mode, record:false opt-out ([#28](https://github.com/antonioshaman/aura-companion/issues/28)) ([7cc31c7](https://github.com/antonioshaman/aura-companion/commit/7cc31c7aae13fe1529b64f1f159c1aac85c5fdd0))
* **security:** Origin allowlist on WS upgrade + CSP + respondError helper ([#30](https://github.com/antonioshaman/aura-companion/issues/30)) ([7816f16](https://github.com/antonioshaman/aura-companion/commit/7816f16c06fbf0bd904b09eb1b215973042c0222))
* **settings:** settings-slice for server-authoritative facts ([#32](https://github.com/antonioshaman/aura-companion/issues/32)) ([6d89c02](https://github.com/antonioshaman/aura-companion/commit/6d89c0266544f39fb5012930c201ebb2a247054d))


### Bug Fixes

* **council:** archive pair routes through coordinator.archiveGroup (EC-2) ([#50](https://github.com/antonioshaman/aura-companion/issues/50)) ([df38e7f](https://github.com/antonioshaman/aura-companion/commit/df38e7f3b5cc6d6afa5a473c2dedbfa33b6e24df))
* **council:** coerce observer model when incompatible with backend ([#36](https://github.com/antonioshaman/aura-companion/issues/36)) ([fe8a444](https://github.com/antonioshaman/aura-companion/commit/fe8a444043371ec0f009ce04cd0d334f9ee4a331))
* **council:** defensive hardening from review 2026-05-15-0336 (5 P1 fixes) ([#55](https://github.com/antonioshaman/aura-companion/issues/55)) ([e9e22ca](https://github.com/antonioshaman/aura-companion/commit/e9e22ca0d3c1b69320f973d970eb63a5f4b4c710))
* **council:** emit half_respawned for post-grace pair recovery ([#53](https://github.com/antonioshaman/aura-companion/issues/53)) ([2c9cb93](https://github.com/antonioshaman/aura-companion/commit/2c9cb937f711261f848da75e50c048e74ec186f8))
* **council:** exhaustive BridgeObserverWakeOutcome switch + never tripwire (CR-4, EC-15) ([#57](https://github.com/antonioshaman/aura-companion/issues/57)) ([38dfdb1](https://github.com/antonioshaman/aura-companion/commit/38dfdb1ae6682eb105378f4516752c46ee3d4be6))
* **council:** hide duplicate ProviderBadges in sidebar for homogeneous pairs ([#27](https://github.com/antonioshaman/aura-companion/issues/27)) ([89d0f31](https://github.com/antonioshaman/aura-companion/commit/89d0f318843e6f2c429a5b8b0cc43b4279e43f04))
* **council:** REST bootstrap for ObserverPanel findings on browser reload ([#61](https://github.com/antonioshaman/aura-companion/issues/61)) ([f2d4b7a](https://github.com/antonioshaman/aura-companion/commit/f2d4b7a688532f8c86e7c4d40368effa50a4b03a))
* **council:** suppress pair-chip half that duplicates backend indicator ([#44](https://github.com/antonioshaman/aura-companion/issues/44)) ([d2f59be](https://github.com/antonioshaman/aura-companion/commit/d2f59be6f1e0a19ff2eab961ffc045b1caa7ee0e))
* **council:** unclip pairing dropdown from overflow-hidden animation wrapper ([#25](https://github.com/antonioshaman/aura-companion/issues/25)) ([be86831](https://github.com/antonioshaman/aura-companion/commit/be86831b063da9c0d766aa120e76af92559c41a3))


### Reverts

* Claude MAX 20x tier verification ([#41](https://github.com/antonioshaman/aura-companion/issues/41)) — vendor has no endpoint via CLI OAuth scope ([#42](https://github.com/antonioshaman/aura-companion/issues/42)) ([7766e5e](https://github.com/antonioshaman/aura-companion/commit/7766e5e6121f5a3983dba09d263ed198b39c3337))
* Codex observer auto-wake ([#33](https://github.com/antonioshaman/aura-companion/issues/33)) + model coercion ([#36](https://github.com/antonioshaman/aura-companion/issues/36)) — wake-turn does not survive auto-relaunch race ([#43](https://github.com/antonioshaman/aura-companion/issues/43)) ([9b95542](https://github.com/antonioshaman/aura-companion/commit/9b955420bd8c0485bb6b8f490fae88b2d84db389))

## [1.3.2](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.3.1...aura-companion-v1.3.2) (2026-05-13)


### Bug Fixes

* **settings:** replace masked-value pattern with placeholder hint (Task 5) ([c85c26e](https://github.com/antonioshaman/aura-companion/commit/c85c26ec653b423841d02457ae17c1dfd764c190))

## [1.3.1](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.3.0...aura-companion-v1.3.1) (2026-05-13)


### Bug Fixes

* **council:** bump review-watcher test waits for macOS FSEvents headroom ([315b4df](https://github.com/antonioshaman/aura-companion/commit/315b4df7fa4b8259e5347a3b137a43fc6356a4ca))

## [1.3.0](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.2.1...aura-companion-v1.3.0) (2026-05-13)


### Features

* **council:** land plan Tasks 1-4 + observer-driven follow-ups ([0a14bce](https://github.com/antonioshaman/aura-companion/commit/0a14bce524936dc42a8a82e0d2836fe13332b619))
* **fs-routes:** env-var allowlist + default path with loud misconfig WARN ([fc25af8](https://github.com/antonioshaman/aura-companion/commit/fc25af85b98b1c08a79bda2b43d6d68e017c6862))


### Bug Fixes

* **council:** filter macOS fs.watch parent-dir-name events in review-watcher ([a4bfc80](https://github.com/antonioshaman/aura-companion/commit/a4bfc80b3dbcf4c7f14582b54420bb1873fbc942))

## [1.2.1](https://github.com/antonioshaman/aura-companion/compare/aura-companion-v1.1.0...aura-companion-v1.2.1) (2026-05-13)


### Features

* add Linux systemd support for service install/uninstall ([#169](https://github.com/antonioshaman/aura-companion/issues/169)) ([73fb3f7](https://github.com/antonioshaman/aura-companion/commit/73fb3f721efde79fec50f9c74a4f078f821c35d3))
* add MCP server management support ([#198](https://github.com/antonioshaman/aura-companion/issues/198)) ([018cf1f](https://github.com/antonioshaman/aura-companion/commit/018cf1f65ea5e281c19a39367f8cccf14ac56c1f))
* add release-please for automated npm publishing ([#24](https://github.com/antonioshaman/aura-companion/issues/24)) ([93b24ee](https://github.com/antonioshaman/aura-companion/commit/93b24ee4a12b3f32e81f59a348b25e89aaa86dce))
* **agents:** add conversational chat SDK, cloud relay, and runs view ([#471](https://github.com/antonioshaman/aura-companion/issues/471)) ([e8420c8](https://github.com/antonioshaman/aura-companion/commit/e8420c824cc07b8bb374ec15b6b01653e94daef6))
* **agents:** add Linear Agent Interaction SDK integration ([#486](https://github.com/antonioshaman/aura-companion/issues/486)) ([64b838d](https://github.com/antonioshaman/aura-companion/commit/64b838de84c4c5b21ee4b43d6853f36975a6923b))
* **agents:** add per-agent chat platform credentials ([#477](https://github.com/antonioshaman/aura-companion/issues/477)) ([afb9557](https://github.com/antonioshaman/aura-companion/commit/afb95575615516600a284666f6f55c5c121e9650))
* **agents:** add reusable agent system with triggers, MCP, and scheduling ([#397](https://github.com/antonioshaman/aura-companion/issues/397)) ([1849d5d](https://github.com/antonioshaman/aura-companion/commit/1849d5d7c2a2b3d4036f8b2aebd1adc84f14258e))
* **ai-validator:** add actionable error reasons for AI validation failures ([#457](https://github.com/antonioshaman/aura-companion/issues/457)) ([ab5455e](https://github.com/antonioshaman/aura-companion/commit/ab5455e33d7c148a62e8abb81c31306b4ed3d50f))
* allow dev server access over Tailscale/LAN ([#33](https://github.com/antonioshaman/aura-companion/issues/33)) ([9599d7a](https://github.com/antonioshaman/aura-companion/commit/9599d7ad4e2823d51c8fa262e1dcd96eeb056244))
* **assistant:** add Companion — persistent AI assistant session ([#268](https://github.com/antonioshaman/aura-companion/issues/268)) ([ec0e90b](https://github.com/antonioshaman/aura-companion/commit/ec0e90b8b58f0ec09104590b182941a4d7c9b503))
* **branding:** rebrand UI from The Companion to Aura Companion ([0ca8d05](https://github.com/antonioshaman/aura-companion/commit/0ca8d0509a142b282d0f6554249513b5bf6ee029))
* **browser:** add browser preview for containerized sessions ([#505](https://github.com/antonioshaman/aura-companion/issues/505)) ([2e61e76](https://github.com/antonioshaman/aura-companion/commit/2e61e768ec3a99dea37212fe39bff3681ededdc9))
* **browser:** add browser preview tab with dual-mode support (container VNC + host proxy) ([#508](https://github.com/antonioshaman/aura-companion/issues/508)) ([4a30f96](https://github.com/antonioshaman/aura-companion/commit/4a30f9699d7ccfa749a1c0cf0477dbc2b433b21f))
* claude.md update ([7fa4e7a](https://github.com/antonioshaman/aura-companion/commit/7fa4e7adfdc7c409cfeed4e8a11f237ff0572234))
* **claude:** support channels protocol updates ([#613](https://github.com/antonioshaman/aura-companion/issues/613)) ([1b250b1](https://github.com/antonioshaman/aura-companion/commit/1b250b1b4143812a34d70882d855df129558ad31))
* **cli:** add service install/uninstall and separate dev/prod ports ([#155](https://github.com/antonioshaman/aura-companion/issues/155)) ([a4e5ba6](https://github.com/antonioshaman/aura-companion/commit/a4e5ba6ced2cc8041f61b303b0205f36e50b7594))
* **cli:** add stop and restart service commands ([#185](https://github.com/antonioshaman/aura-companion/issues/185)) ([04da8e5](https://github.com/antonioshaman/aura-companion/commit/04da8e5a3d3f0e363f662cdd6bca6145eaec479f))
* **cli:** start and stop Companion via daemon service ([#201](https://github.com/antonioshaman/aura-companion/issues/201)) ([39e2b79](https://github.com/antonioshaman/aura-companion/commit/39e2b79a6dbb70e7c7dcaf3ccbaf2116ac26b43a))
* **codex:** add offline protocol compatibility guardrails and playground coverage ([#194](https://github.com/antonioshaman/aura-companion/issues/194)) ([bf0a43e](https://github.com/antonioshaman/aura-companion/commit/bf0a43e5fdc791166e76391c0ee1ad3cf18dae10))
* **codex:** add plan mode with runtime Auto↔Plan toggle ([#325](https://github.com/antonioshaman/aura-companion/issues/325)) ([21ef723](https://github.com/antonioshaman/aura-companion/commit/21ef7237b9666ebd4cc5689c5db05a4b26f10bdd))
* **composer:** pre-populate slash commands and skills on session creation ([#500](https://github.com/antonioshaman/aura-companion/issues/500)) ([79b4664](https://github.com/antonioshaman/aura-companion/commit/79b466417631ab9f345e05d6d3d55d1786cdf398))
* **containers:** add Codex CLI support in Docker sessions ([#290](https://github.com/antonioshaman/aura-companion/issues/290)) ([992604b](https://github.com/antonioshaman/aura-companion/commit/992604b229542de87cacd8547c7d74955b05c5d8))
* **containers:** implement workspace isolation and git auth seeding in Docker sessions ([d651cc3](https://github.com/antonioshaman/aura-companion/commit/d651cc3144f65c939bdcb91f7f6900951a161552))
* **containers:** pull Docker images from ghcr.io + session creation progress UI ([#281](https://github.com/antonioshaman/aura-companion/issues/281)) ([e87cfae](https://github.com/antonioshaman/aura-companion/commit/e87cfaed99010c37e12eca5adcaa30e8e5c07cb6))
* **containers:** replace git worktree isolation with Docker container-based sessions ([#277](https://github.com/antonioshaman/aura-companion/issues/277)) ([92a6172](https://github.com/antonioshaman/aura-companion/commit/92a6172db4bfa4bef613f21fa1bc243c848f7b9d))
* **containers:** seed git auth (gitconfig + gh token) in Docker sessions ([198be0e](https://github.com/antonioshaman/aura-companion/commit/198be0ef7465e3d355e34945fa67151e0457f096))
* Corriger menu dossier mobile et décalage clavier ([#151](https://github.com/antonioshaman/aura-companion/issues/151)) ([8068925](https://github.com/antonioshaman/aura-companion/commit/8068925f6a5ec5c6b7a40b36398bd4f9be04708d))
* **council:** add POST /api/sessions/:id/council/checkpoint producer endpoint ([#10](https://github.com/antonioshaman/aura-companion/issues/10)) ([4e381ec](https://github.com/antonioshaman/aura-companion/commit/4e381ec547ad86e07605839f62739c040e1fbbb5))
* **council:** Council Mode — paired orchestrator + observer sessions ([#2](https://github.com/antonioshaman/aura-companion/issues/2)) ([a5e6e10](https://github.com/antonioshaman/aura-companion/commit/a5e6e1089dafb602b661144da64e636f2d5c5b3f))
* **council:** wire observer auto-wake on checkpoint write ([#8](https://github.com/antonioshaman/aura-companion/issues/8)) ([1fa3aa1](https://github.com/antonioshaman/aura-companion/commit/1fa3aa11721a132d6c2343717c7deb437ee598b3))
* **cron:** add scheduled task system for autonomous sessions ([#84](https://github.com/antonioshaman/aura-companion/issues/84)) ([e02c55a](https://github.com/antonioshaman/aura-companion/commit/e02c55a079bb0f81b71bc7a1fd44b23181d97bb1))
* Development environment setup ([#472](https://github.com/antonioshaman/aura-companion/issues/472)) ([99fed7c](https://github.com/antonioshaman/aura-companion/commit/99fed7c1e35315e9bcec79ebd937010019796e20))
* **diff:** add diff base setting (last commit vs default branch) ([#308](https://github.com/antonioshaman/aura-companion/issues/308)) ([2a7f427](https://github.com/antonioshaman/aura-companion/commit/2a7f4271ef021db67c5b57d6509fe54853e930cc))
* **diff:** use git diff as source of truth; show A/M/D status icons and deleted files ([#385](https://github.com/antonioshaman/aura-companion/issues/385)) ([d1e0db5](https://github.com/antonioshaman/aura-companion/commit/d1e0db5f9b94bd5fe055455bf6b4f69714e350f5))
* **docker:** add Cubic CLI to the-companion image ([#499](https://github.com/antonioshaman/aura-companion/issues/499)) ([2b45aaa](https://github.com/antonioshaman/aura-companion/commit/2b45aaa2790e41cff2c940adb26106ddf06729ef))
* **docker:** add Docker-in-Docker and PostgreSQL to default image ([#596](https://github.com/antonioshaman/aura-companion/issues/596)) ([ec11706](https://github.com/antonioshaman/aura-companion/commit/ec11706b6a96701d1d12d566cd64691d8bdd08bd))
* **docker:** background image pulls and streaming creation progress ([#311](https://github.com/antonioshaman/aura-companion/issues/311)) ([f3a7a5e](https://github.com/antonioshaman/aura-companion/commit/f3a7a5e48bbb371b828f8ffe53c8ad3448f1c07b))
* **editor:** move VS Code editor to dedicated tab with host fallback ([#358](https://github.com/antonioshaman/aura-companion/issues/358)) ([c169027](https://github.com/antonioshaman/aura-companion/commit/c169027ae77f28b9d491c4172b1e01e2af95c3a7))
* Fix Diffs panel for worktree/relative paths and untracked files ([#165](https://github.com/antonioshaman/aura-companion/issues/165)) ([6810643](https://github.com/antonioshaman/aura-companion/commit/681064328d2bf3f4fc5c3a1867abc1536d2d54f3))
* **folder-picker:** redesign with accessibility, keyboard nav, breadcrumbs, and search ([#568](https://github.com/antonioshaman/aura-companion/issues/568)) ([2d76819](https://github.com/antonioshaman/aura-companion/commit/2d768195b60fead3853e02dd3c160987975e42dc))
* Hide successful no-output command results ([#139](https://github.com/antonioshaman/aura-companion/issues/139)) ([a66e386](https://github.com/antonioshaman/aura-companion/commit/a66e386491e6887c5684cd70f63cc49cac0a64b7))
* **home:** pro ChatGPT/Cursor-style homepage redesign ([#570](https://github.com/antonioshaman/aura-companion/issues/570)) ([d698ebb](https://github.com/antonioshaman/aura-companion/commit/d698ebb4f80a73f11c2ee947ccb0206f2b9e23b8))
* **home:** redesign HomePage selectors into grouped sections ([#566](https://github.com/antonioshaman/aura-companion/issues/566)) ([6c5d255](https://github.com/antonioshaman/aura-companion/commit/6c5d255cfc860f2cb4c8c66357afec34ea3b2f3d))
* **integrations:** add linear setup, issue search, and startup context ([#326](https://github.com/antonioshaman/aura-companion/issues/326)) ([4612288](https://github.com/antonioshaman/aura-companion/commit/461228845965c45236c0e492f6bef50b71e80a24))
* **integrations:** add Tailscale Funnel integration for one-click HTTPS ([#482](https://github.com/antonioshaman/aura-companion/issues/482)) ([a79f1fd](https://github.com/antonioshaman/aura-companion/commit/a79f1fd4f45dad176a2f718029e4c6625cdd7f02))
* **integrations:** associate Linear ticket with session in TaskPanel ([#333](https://github.com/antonioshaman/aura-companion/issues/333)) ([943bf36](https://github.com/antonioshaman/aura-companion/commit/943bf36cd3f8fbdfc3f73fa48e7d9cd76fd12ea4))
* **integrations:** attach Linear project to git repo and show recent issues on homepage ([#331](https://github.com/antonioshaman/aura-companion/issues/331)) ([54239d7](https://github.com/antonioshaman/aura-companion/commit/54239d76f12cc7fea06f76ecd4957b8c06a50f05))
* **integrations:** auto-transition Linear issue to In Progress on session launch ([#332](https://github.com/antonioshaman/aura-companion/issues/332)) ([1df0c8c](https://github.com/antonioshaman/aura-companion/commit/1df0c8cb1d9c82f2756047af661611640de42836))
* **keepalive:** proactive CLI relaunch when frontend is disconnected ([#634](https://github.com/antonioshaman/aura-companion/issues/634)) ([292e0b3](https://github.com/antonioshaman/aura-companion/commit/292e0b329a60a2aca8d29637c196ff198ff31ee2))
* **knowledge:** adopt full schema, add Karpathy principles + /karpathy skill ([16f47e5](https://github.com/antonioshaman/aura-companion/commit/16f47e5386c3633ba5026247ce2826285d16b591))
* **landing:** add marketing landing page for thecompanion.sh ([#128](https://github.com/antonioshaman/aura-companion/issues/128)) ([170b89c](https://github.com/antonioshaman/aura-companion/commit/170b89c72012dfb0ba68239a7665634d65275aa3))
* launch Aura Companion — self-learning AI companion with 29 skills ([aa175bc](https://github.com/antonioshaman/aura-companion/commit/aa175bcf7e552eb43183589c7c3f937e3a56e404))
* **linear:** add guided Linear Agent setup wizard ([#522](https://github.com/antonioshaman/aura-companion/issues/522)) ([0bf218d](https://github.com/antonioshaman/aura-companion/commit/0bf218de9fd078c5fc190224b0f620392fe71759))
* **linear:** auto-create recommended branch when starting session with Linear issue ([#329](https://github.com/antonioshaman/aura-companion/issues/329)) ([51972b7](https://github.com/antonioshaman/aura-companion/commit/51972b78b32f6a7b2701016b55bf0675a4e13bc3))
* **linear:** inject Linear context into CLI system prompt ([#497](https://github.com/antonioshaman/aura-companion/issues/497)) ([db0ae68](https://github.com/antonioshaman/aura-companion/commit/db0ae6843da948273844acb2f7f9adafa05a42a3))
* **linear:** support multiple Linear connections with API key injection ([#496](https://github.com/antonioshaman/aura-companion/issues/496)) ([3c76a4b](https://github.com/antonioshaman/aura-companion/commit/3c76a4b8331f1519be1abb34476e53186dd57b48))
* Menu esthétique ergonomie ([#474](https://github.com/antonioshaman/aura-companion/issues/474)) ([033a854](https://github.com/antonioshaman/aura-companion/commit/033a8547d18bee4fd12b71fadb9322a1f445ef9c))
* **merge-prep:** branding tooling, drift detector, watchlist, /ready endpoint ([0d6fc00](https://github.com/antonioshaman/aura-companion/commit/0d6fc00dafdb407fa44ad5038b748772f0de58fa))
* **models:** bump Opus to 4.7 ([3e77251](https://github.com/antonioshaman/aura-companion/commit/3e77251b37595dfa6a531bac636e95cf784deec5))
* **multi-agent:** enable codex by default and improve subagent UI ([#444](https://github.com/antonioshaman/aura-companion/issues/444)) ([973ca5f](https://github.com/antonioshaman/aura-companion/commit/973ca5facc9f9c1b36b3b48f0d7183c8fa54da47))
* **onboarding:** add provider setup wizard for Claude Code and Codex ([#615](https://github.com/antonioshaman/aura-companion/issues/615)) ([e5c6126](https://github.com/antonioshaman/aura-companion/commit/e5c61267c8449626b4ff9c0406ea7ca3f73df2c4))
* OpenRouter-based session auto-naming + settings page ([#168](https://github.com/antonioshaman/aura-companion/issues/168)) ([a86b1e7](https://github.com/antonioshaman/aura-companion/commit/a86b1e711ff1c38985bb3d622c6ec372a266637e))
* **platform:** add Companion Cloud managed platform foundation ([#401](https://github.com/antonioshaman/aura-companion/issues/401)) ([cdd6a0c](https://github.com/antonioshaman/aura-companion/commit/cdd6a0c1df616ffd16439339b0be745c812ad16a))
* **platform:** add hetzner provider and instance scaling ([#525](https://github.com/antonioshaman/aura-companion/issues/525)) ([4618efa](https://github.com/antonioshaman/aura-companion/commit/4618efad9fe4cf4dae634773784fe76460aa639a))
* **platform:** non-blocking instance creation with SSE streaming ([#518](https://github.com/antonioshaman/aura-companion/issues/518)) ([5972d60](https://github.com/antonioshaman/aura-companion/commit/5972d60954e1f34b010811e2d47caafa02557d84))
* **platform:** Railway deploy config, Resend emails, postgres.js driver ([#594](https://github.com/antonioshaman/aura-companion/issues/594)) ([51b08c8](https://github.com/antonioshaman/aura-companion/commit/51b08c8a06cc739db8335c5f7b8270aaffe4d350))
* **plugins:** add event-driven plugin runtime with frontend integration ([#251](https://github.com/antonioshaman/aura-companion/issues/251)) ([fdc7418](https://github.com/antonioshaman/aura-companion/commit/fdc7418b7e0a0e17e31e0dbeaf45a7c0fad810cc))
* **prompts:** add global prompt library with @ insertion ([#319](https://github.com/antonioshaman/aura-companion/issues/319)) ([10b97b4](https://github.com/antonioshaman/aura-companion/commit/10b97b450c26e57ee0a2a5c96f42bc2c27cbb0c7))
* protocol conformance fixes and improved E2E tests ([#14](https://github.com/antonioshaman/aura-companion/issues/14)) ([51b13b9](https://github.com/antonioshaman/aura-companion/commit/51b13b9d647de6c92881b1abb61161f39152e0ef))
* **recording-hub:** add hidden recording hub for replay, compat testing, and diagnostics ([#617](https://github.com/antonioshaman/aura-companion/issues/617)) ([194f3db](https://github.com/antonioshaman/aura-companion/commit/194f3dba4b9b62622851882f0c6123878cbc869f))
* **routing:** add session ID to URL hash for deep-linking ([#289](https://github.com/antonioshaman/aura-companion/issues/289)) ([ddd15ac](https://github.com/antonioshaman/aura-companion/commit/ddd15ac194390eb7b7bf4d7ff0850d71b2ff498a))
* **sandbox:** add init script testing and remove Dockerfile support ([#520](https://github.com/antonioshaman/aura-companion/issues/520)) ([39dc238](https://github.com/antonioshaman/aura-companion/commit/39dc238da6a4922e39bce5f1c71064f37c1c5a08))
* **sandbox:** enable sandbox system for Codex backend ([#521](https://github.com/antonioshaman/aura-companion/issues/521)) ([ea856b1](https://github.com/antonioshaman/aura-companion/commit/ea856b1668e4132e2aacbcf30e3ef43b61011f61))
* **sandbox:** separate sandbox from environment management ([#516](https://github.com/antonioshaman/aura-companion/issues/516)) ([d38dcc3](https://github.com/antonioshaman/aura-companion/commit/d38dcc34623048fdf881584691f9dabfad025d0d))
* **server:** add always-on session recorder with line-based rotation ([#262](https://github.com/antonioshaman/aura-companion/issues/262)) ([369df07](https://github.com/antonioshaman/aura-companion/commit/369df07642f74f7abb523ed0323912f4f6b3d989))
* **server:** add log file persistence with automatic rotation ([#554](https://github.com/antonioshaman/aura-companion/issues/554)) ([52d1cc0](https://github.com/antonioshaman/aura-companion/commit/52d1cc036561e6a9b4c9044f6391293c2c43b0c4))
* **server:** add runtime observability and reliability metrics ([#550](https://github.com/antonioshaman/aura-companion/issues/550)) ([4fdadd3](https://github.com/antonioshaman/aura-companion/commit/4fdadd3013503a882482c0c16e7f82008201cf0b))
* **server:** allow configuring session storage directory via COMPANION_SESSION_DIR ([#266](https://github.com/antonioshaman/aura-companion/issues/266)) ([3a63bc9](https://github.com/antonioshaman/aura-companion/commit/3a63bc915a16844aa2fbf33f08b60587efb9ea4a))
* **server:** formalize session state machine and transitions ([#541](https://github.com/antonioshaman/aura-companion/issues/541)) ([0cc85c1](https://github.com/antonioshaman/aura-companion/commit/0cc85c1703220d949ce0ca6f8f56d876ed59387d))
* **server:** implement typed internal event bus ([#536](https://github.com/antonioshaman/aura-companion/issues/536)) ([d8fa90b](https://github.com/antonioshaman/aura-companion/commit/d8fa90b7a38892267f1676187dece78ee272d308))
* **session-ui:** redesign tabs, terminal persistence and composer ([#306](https://github.com/antonioshaman/aura-companion/issues/306)) ([4a7fe9f](https://github.com/antonioshaman/aura-companion/commit/4a7fe9f4bdeef0dd41bb24d16dd530ed8c6e1939))
* **session:** add VS Code editor pane beside shell ([#354](https://github.com/antonioshaman/aura-companion/issues/354)) ([ab10a8d](https://github.com/antonioshaman/aura-companion/commit/ab10a8d09f200ba38a3ee3138505a868b94ace25))
* **settings:** add application update controls to settings ([#234](https://github.com/antonioshaman/aura-companion/issues/234)) ([17760af](https://github.com/antonioshaman/aura-companion/commit/17760afb3cade5e325b7771cabbe0f78034512e5))
* **settings:** add provider token configuration for Claude Code and Codex ([#623](https://github.com/antonioshaman/aura-companion/issues/623)) ([4a57167](https://github.com/antonioshaman/aura-companion/commit/4a5716772c07d2898cc57725250374b41213e737))
* **settings:** add public URL config + guided Linear webhook setup ([#478](https://github.com/antonioshaman/aura-companion/issues/478)) ([18f08d3](https://github.com/antonioshaman/aura-companion/commit/18f08d35ea412c5a81f0918197ea23a90f485a97))
* **sidebar:** add external links to docs, GitHub, and website ([#468](https://github.com/antonioshaman/aura-companion/issues/468)) ([6fe561e](https://github.com/antonioshaman/aura-companion/commit/6fe561e83fbdd90359bee7bf76587256b35d0704))
* **sidebar:** group sound and alerts under notification ([#203](https://github.com/antonioshaman/aura-companion/issues/203)) ([0077e75](https://github.com/antonioshaman/aura-companion/commit/0077e75208e7505a53db8a829a9480a77b8c3916))
* **sidebar:** redesign footer nav from grid to vertical list ([#470](https://github.com/antonioshaman/aura-companion/issues/470)) ([8fdd9f6](https://github.com/antonioshaman/aura-companion/commit/8fdd9f6b1b91e5cb311abfd46ee122358c2cd553))
* **sidebar:** redesign left sidebar navigation and sessions list ([#365](https://github.com/antonioshaman/aura-companion/issues/365)) ([000a748](https://github.com/antonioshaman/aura-companion/commit/000a7483c4fe7ad1df9dc8b1fa98ff0740c1c303))
* **sidebar:** redesign session items with status-first layout ([#368](https://github.com/antonioshaman/aura-companion/issues/368)) ([7287cfc](https://github.com/antonioshaman/aura-companion/commit/7287cfcb54cadbc35f1dff2ea7f0e42042b89124))
* simplified claude() API, unified endpoints, and landing page README ([#12](https://github.com/antonioshaman/aura-companion/issues/12)) ([aa2e535](https://github.com/antonioshaman/aura-companion/commit/aa2e535fe0a83b726ff2a2c08359e55973a9136b))
* **skills:** add new skills for design enhancement and adaptation ([a1643c4](https://github.com/antonioshaman/aura-companion/commit/a1643c4d4713168375c4dc4360be91d3903766ad))
* sync upstream Vibe-Companion v0.90 → v0.95 + Aura tooling ([84176a6](https://github.com/antonioshaman/aura-companion/commit/84176a6f6ddcdbb7f7b1f9dddd6661fc52ba91a8))
* **task-panel:** redesign context panel with collapsible sections, design tokens, and accessibility ([#576](https://github.com/antonioshaman/aura-companion/issues/576)) ([a95145d](https://github.com/antonioshaman/aura-companion/commit/a95145d750fcb4272846373f4b93613cc1a84647))
* **telemetry:** add posthog analytics, opt-out controls, and CI env wiring ([#238](https://github.com/antonioshaman/aura-companion/issues/238)) ([743aeab](https://github.com/antonioshaman/aura-companion/commit/743aeab86aa5b9141c86f605bbd3572694c80113))
* **terminal:** add quick session terminal tabs for host and docker ([#299](https://github.com/antonioshaman/aura-companion/issues/299)) ([e4dfc51](https://github.com/antonioshaman/aura-companion/commit/e4dfc5141c54a898b0a5d4583ef3733b23a7d25d))
* The Vibe Companion complete web UI rewrite + npm package ([#23](https://github.com/antonioshaman/aura-companion/issues/23)) ([0bdc77a](https://github.com/antonioshaman/aura-companion/commit/0bdc77a81b21cd9d08ba29ea48844e73df3a1852))
* trigger release for statusline capture ([#19](https://github.com/antonioshaman/aura-companion/issues/19)) ([cedc9df](https://github.com/antonioshaman/aura-companion/commit/cedc9dfb7445344bdb43a1a756f1d2e538e08c76))
* **ui:** add compacting context indicator in message feed ([#462](https://github.com/antonioshaman/aura-companion/issues/462)) ([9bfab3c](https://github.com/antonioshaman/aura-companion/commit/9bfab3c8786d0273da0bb247c3f6bcd71028608c))
* **ui:** add full-screen session launch overlay ([#287](https://github.com/antonioshaman/aura-companion/issues/287)) ([0f31196](https://github.com/antonioshaman/aura-companion/commit/0f3119629de91271a0f3d92da2124f5028fe543b))
* **ui:** add reconnection indicator for CLI sessions ([#593](https://github.com/antonioshaman/aura-companion/issues/593)) ([629b61c](https://github.com/antonioshaman/aura-companion/commit/629b61c960f393b33ebd6a454a93046e5b98a927))
* **ui:** enhanced tool rendering, tool_progress, and Codex session details ([#264](https://github.com/antonioshaman/aura-companion/issues/264)) ([a12963c](https://github.com/antonioshaman/aura-companion/commit/a12963cd014643fdd6785b03ad9e57016c1f7219))
* **ui:** make right sidebar modular with inline configuration ([#345](https://github.com/antonioshaman/aura-companion/issues/345)) ([a9a7905](https://github.com/antonioshaman/aura-companion/commit/a9a7905374e2dcf0c173b3fa9f04a7f209f75a6f))
* **ui:** show session name in top bar ([#228](https://github.com/antonioshaman/aura-companion/issues/228)) ([a9dc926](https://github.com/antonioshaman/aura-companion/commit/a9dc926d761c2dbbef741a2e7b05ecba29bd29b8))
* **update:** add Docker image update dialog after app update ([#526](https://github.com/antonioshaman/aura-companion/issues/526)) ([7b18479](https://github.com/antonioshaman/aura-companion/commit/7b184796a2b33113fa0fe159e1a96e6de36673f0))
* **web:** adaptive server-side PR polling with WebSocket push ([#178](https://github.com/antonioshaman/aura-companion/issues/178)) ([57939e4](https://github.com/antonioshaman/aura-companion/commit/57939e4030a4b0e5a7dae39d93c34944e3bdff0f))
* **web:** add @ mention prompt support to home page input ([#419](https://github.com/antonioshaman/aura-companion/issues/419)) ([94dbb4e](https://github.com/antonioshaman/aura-companion/commit/94dbb4e4d44317aa823125678b6210f5c6adee96))
* **web:** add auth, PWA, process panel, editor/files, page redesigns, and theme polish ([#396](https://github.com/antonioshaman/aura-companion/issues/396)) ([cb2f101](https://github.com/antonioshaman/aura-companion/commit/cb2f101d7c2764fbaa0d582ed1022763706c9283))
* **web:** add browser web notifications ([#191](https://github.com/antonioshaman/aura-companion/issues/191)) ([092c59a](https://github.com/antonioshaman/aura-companion/commit/092c59aff620aa2b2eac51903c01ad7cb0c4bc8e))
* **web:** add CLAUDE.md editor button in TopBar ([#170](https://github.com/antonioshaman/aura-companion/issues/170)) ([f553b9b](https://github.com/antonioshaman/aura-companion/commit/f553b9b86842f0b47c0bf24b08903e0352b7b078))
* **web:** add Clawd-inspired pixel art logo and favicon ([#70](https://github.com/antonioshaman/aura-companion/issues/70)) ([b3994ef](https://github.com/antonioshaman/aura-companion/commit/b3994eff2eac62c3cf8f40a8c31b720c910a7601))
* **web:** add component playground and ExitPlanMode display ([#36](https://github.com/antonioshaman/aura-companion/issues/36)) ([e958be7](https://github.com/antonioshaman/aura-companion/commit/e958be780f1b6e1a8f65daedbf968cdf6ef47798))
* **web:** add create Linear issue button in context section ([#421](https://github.com/antonioshaman/aura-companion/issues/421)) ([22e658c](https://github.com/antonioshaman/aura-companion/commit/22e658c1c0c533a058887d12ebefbbee68e10d3c))
* **web:** add Docker Builder page and refactor Environment UI ([#454](https://github.com/antonioshaman/aura-companion/issues/454)) ([c97dc9e](https://github.com/antonioshaman/aura-companion/commit/c97dc9e52a49528b5e7a64bbf518c33f630d2853))
* **web:** add embedded code editor with file tree, changed files tracking, and diff view ([#81](https://github.com/antonioshaman/aura-companion/issues/81)) ([3ed0957](https://github.com/antonioshaman/aura-companion/commit/3ed095790c73edeef911ab4c73d74f1998100c5c))
* **web:** add embedded terminal in sidebar ([#175](https://github.com/antonioshaman/aura-companion/issues/175)) ([e711c5d](https://github.com/antonioshaman/aura-companion/commit/e711c5d5ef40edfa9c265642383a4c526b9b3ece))
* **web:** add git worktree support for isolated multi-branch sessions ([#64](https://github.com/antonioshaman/aura-companion/issues/64)) ([fee39d6](https://github.com/antonioshaman/aura-companion/commit/fee39d62986cd99700ba78c84a1f586331955ff8))
* **web:** add GitHub PR status to TaskPanel sidebar ([#166](https://github.com/antonioshaman/aura-companion/issues/166)) ([6ace3b2](https://github.com/antonioshaman/aura-companion/commit/6ace3b2944ec9e9082a11a45fe0798f0f5f41e55))
* **web:** add missing message-flow components to Playground ([#156](https://github.com/antonioshaman/aura-companion/issues/156)) ([ef6c27d](https://github.com/antonioshaman/aura-companion/commit/ef6c27dfa950c11b09394c74c4452c0b02aed8fb))
* **web:** add notification sound on task completion ([#99](https://github.com/antonioshaman/aura-companion/issues/99)) ([337c735](https://github.com/antonioshaman/aura-companion/commit/337c735e8267f076ada4b9ef01632d37376ec2d0))
* **web:** add OpenAI Codex CLI backend integration ([#100](https://github.com/antonioshaman/aura-companion/issues/100)) ([54e3c1a](https://github.com/antonioshaman/aura-companion/commit/54e3c1a2b359719d7983fa9ee857507e1446f505))
* **web:** add per-session usage limits with OAuth refresh and Codex support ([24ebd32](https://github.com/antonioshaman/aura-companion/commit/24ebd32f5ec617290b6b93e8bc76972a3b80d6a9))
* **web:** add permission suggestions and pending permission indicators ([10422c1](https://github.com/antonioshaman/aura-companion/commit/10422c1464b6ad4bc45eb90e6cd9ebbc0ebeac92))
* **web:** add prerelease update channel and preview CI pipeline ([#451](https://github.com/antonioshaman/aura-companion/issues/451)) ([6799c6f](https://github.com/antonioshaman/aura-companion/commit/6799c6f46124ff2da61d7612f344fbd23da9ec69))
* **web:** add PWA support for mobile home screen install ([#116](https://github.com/antonioshaman/aura-companion/issues/116)) ([85e605f](https://github.com/antonioshaman/aura-companion/commit/85e605fd758ee952e0d5b1dbc6f7065b514844a7))
* **web:** add update-available banner with auto-update for service mode ([#158](https://github.com/antonioshaman/aura-companion/issues/158)) ([727bd7f](https://github.com/antonioshaman/aura-companion/commit/727bd7fbd16557fd63ce41632592c1485e69713c))
* **web:** add usage limits display in session panel ([#97](https://github.com/antonioshaman/aura-companion/issues/97)) ([d29f489](https://github.com/antonioshaman/aura-companion/commit/d29f489ed9951d36ff45ec240410ffd8ffdf05eb))
* **web:** archive sessions instead of deleting them ([#56](https://github.com/antonioshaman/aura-companion/issues/56)) ([489d608](https://github.com/antonioshaman/aura-companion/commit/489d6087fc99b9131386547edaf3bd303a114090))
* **web:** enlarge homepage logo as hero element ([#71](https://github.com/antonioshaman/aura-companion/issues/71)) ([18ead74](https://github.com/antonioshaman/aura-companion/commit/18ead7436d3ebbe9d766754ddb17aa504c63703f))
* **web:** git fetch on branch picker open ([#72](https://github.com/antonioshaman/aura-companion/issues/72)) ([f110405](https://github.com/antonioshaman/aura-companion/commit/f110405edbd0f00454edd65ed72197daf0293182))
* **web:** git info display, folder dropdown fix, dev workflow ([#43](https://github.com/antonioshaman/aura-companion/issues/43)) ([1fe2069](https://github.com/antonioshaman/aura-companion/commit/1fe2069a7db17b410e383f883c934ee1662c2171))
* **web:** git worktree support with branch picker and git pull ([#65](https://github.com/antonioshaman/aura-companion/issues/65)) ([4d0c9c8](https://github.com/antonioshaman/aura-companion/commit/4d0c9c83f4fe13be863313d6c945ce0b671a7f8a))
* **web:** group sidebar sessions by project directory ([#117](https://github.com/antonioshaman/aura-companion/issues/117)) ([deceb59](https://github.com/antonioshaman/aura-companion/commit/deceb599975f53141e9c0bd6c7675437f96978b8))
* **web:** implement AI validation mode for permission requests ([#420](https://github.com/antonioshaman/aura-companion/issues/420)) ([3436175](https://github.com/antonioshaman/aura-companion/commit/3436175dfb66810584ef168ad943f0e47086623d))
* **web:** improve streaming reliability and session branching controls ([#381](https://github.com/antonioshaman/aura-companion/issues/381)) ([200ab34](https://github.com/antonioshaman/aura-companion/commit/200ab34f42969e09c1a1e9bbb0ba6df44b791a6e))
* **web:** increase recorder max lines from 100k to 1M ([#426](https://github.com/antonioshaman/aura-companion/issues/426)) ([cf7a70b](https://github.com/antonioshaman/aura-companion/commit/cf7a70bf107722c48c784d8ca829196171ef27e3))
* **web:** make AI validation configurable per session ([#428](https://github.com/antonioshaman/aura-companion/issues/428)) ([bfec31a](https://github.com/antonioshaman/aura-companion/commit/bfec31a29e15441e1e3c251752d4570b6950692f))
* **web:** make saved prompts targetable by project scope or global ([#448](https://github.com/antonioshaman/aura-companion/issues/448)) ([805eb73](https://github.com/antonioshaman/aura-companion/commit/805eb73c7f3138a6feb5ad33a485dc60d9364a0a))
* **web:** move git fetch/checkout/pull inside Docker container ([#422](https://github.com/antonioshaman/aura-companion/issues/422)) ([02b22fa](https://github.com/antonioshaman/aura-companion/commit/02b22fa57dab59d95bf3a812c6800a1cdd121975))
* **web:** move git fetch/checkout/pull inside Docker container ([#424](https://github.com/antonioshaman/aura-companion/issues/424)) ([8559dcf](https://github.com/antonioshaman/aura-companion/commit/8559dcf49a23d1969b17907f33c4ffcf91205f63))
* **web:** named environment profiles (~/.companion/envs/) ([#50](https://github.com/antonioshaman/aura-companion/issues/50)) ([eaa1a49](https://github.com/antonioshaman/aura-companion/commit/eaa1a497f3be61f2f71f9467e93fa2b65be19095))
* **web:** persist sessions to disk for dev mode resilience ([#45](https://github.com/antonioshaman/aura-companion/issues/45)) ([c943d00](https://github.com/antonioshaman/aura-companion/commit/c943d0047b728854f059e26facde950e08cdfe0c))
* **web:** prompt to transition Linear issue status on session archive ([#441](https://github.com/antonioshaman/aura-companion/issues/441)) ([e8ed5bd](https://github.com/antonioshaman/aura-companion/commit/e8ed5bd4a3b30f20dcd7e10d64f834752bed8b37))
* **web:** redesign session list with avatars, auto-reconnect, and git info ([#111](https://github.com/antonioshaman/aura-companion/issues/111)) ([8a7284b](https://github.com/antonioshaman/aura-companion/commit/8a7284b3c08dc301a879924aea133945697b037a))
* **web:** replace CodeMirror editor with unified diff viewer ([#160](https://github.com/antonioshaman/aura-companion/issues/160)) ([f9b6869](https://github.com/antonioshaman/aura-companion/commit/f9b686902011ffd194a118cc1cb022bac71eaa3b))
* **web:** replace folder picker dropdown with fixed-size modal ([#76](https://github.com/antonioshaman/aura-companion/issues/76)) ([979e395](https://github.com/antonioshaman/aura-companion/commit/979e395b530cdb21e6a073ba60e33ea8ac497e2a))
* **web:** replace OpenRouter by Anthropic for AI features ([#439](https://github.com/antonioshaman/aura-companion/issues/439)) ([40d794c](https://github.com/antonioshaman/aura-companion/commit/40d794c24f90cd31628a362c960ad135877326e9))
* **web:** session rename persistence + auto-generated titles ([#79](https://github.com/antonioshaman/aura-companion/issues/79)) ([e1dc58c](https://github.com/antonioshaman/aura-companion/commit/e1dc58ce8ab9a619d36f2261cce89b90cfdb70d6))
* **web:** warn when branch is behind remote before session creation ([#127](https://github.com/antonioshaman/aura-companion/issues/127)) ([ef89d5c](https://github.com/antonioshaman/aura-companion/commit/ef89d5c208ca5da006aaa88b78dbd647186fb0df))


### Bug Fixes

* add Windows compatibility for binary resolution and process spawning ([#510](https://github.com/antonioshaman/aura-companion/issues/510)) ([79573af](https://github.com/antonioshaman/aura-companion/commit/79573af1243a74586f56b1cc5fd4558f76c2c69e))
* **agents:** add resilient webhook copy URL behavior ([#400](https://github.com/antonioshaman/aura-companion/issues/400)) ([07bbf9b](https://github.com/antonioshaman/aura-companion/commit/07bbf9b8e63ec9e20f0bb4ac52fd6d0d18614f71))
* **agents:** make webhook secret field editable for Linear/GitHub ([#485](https://github.com/antonioshaman/aura-companion/issues/485)) ([b3460db](https://github.com/antonioshaman/aura-companion/commit/b3460db75b5bec4ea116f41ea83e710c79566751))
* **agents:** replace emoji icons with SVG icon system ([#406](https://github.com/antonioshaman/aura-companion/issues/406)) ([d2ed31b](https://github.com/antonioshaman/aura-companion/commit/d2ed31b477e07d7f8d17e2a19c01599b45e05f69))
* always update statusLine settings on agent spawn ([#21](https://github.com/antonioshaman/aura-companion/issues/21)) ([71c343c](https://github.com/antonioshaman/aura-companion/commit/71c343cfd29fff3204ad0cc2986ff000d1be5adc))
* auto-accept workspace trust prompt and handle idle in ask() ([#16](https://github.com/antonioshaman/aura-companion/issues/16)) ([ded31b4](https://github.com/antonioshaman/aura-companion/commit/ded31b4cf9900f7ed8c3ff373ef16ae8f1e8a886))
* **branding:** replace remaining "The Companion" references with "Aura Companion" ([c8b215b](https://github.com/antonioshaman/aura-companion/commit/c8b215b709a0b20e64d8424878991f543efc113a))
* checkout selected branch when worktree mode is off ([#68](https://github.com/antonioshaman/aura-companion/issues/68)) ([500f3b1](https://github.com/antonioshaman/aura-companion/commit/500f3b112c5ccc646c7965344b5774efe1338377))
* **ci:** only tag Docker image as :latest on version tags ([63ca679](https://github.com/antonioshaman/aura-companion/commit/63ca67934ab6d4a9024f5aa6031b4e059baeca79))
* **ci:** rewrite coverage gate to enforce 80% on new/changed files ([#399](https://github.com/antonioshaman/aura-companion/issues/399)) ([e257897](https://github.com/antonioshaman/aura-companion/commit/e257897674024a5cad12f3468c73a7e2f9d7c799))
* **ci:** use bun run test instead of bun test in preview workflow ([#452](https://github.com/antonioshaman/aura-companion/issues/452)) ([f2e2f10](https://github.com/antonioshaman/aura-companion/commit/f2e2f10b7f74c9fb3126c9c9d2be1c74b43a3bf9))
* **ci:** use patch-core bump for preview npm versions (THE-216) ([#456](https://github.com/antonioshaman/aura-companion/issues/456)) ([c3c1115](https://github.com/antonioshaman/aura-companion/commit/c3c11156b33e2a5549293365d32107ccf93c8d51))
* **claude-adapter:** drop CLI user echo messages to prevent raw JSON in chat UI ([#592](https://github.com/antonioshaman/aura-companion/issues/592)) ([3445ac4](https://github.com/antonioshaman/aura-companion/commit/3445ac43e9d6eeac392ae7405d71e6736f8b5897))
* **cli-launcher:** bypass shebang to use correct Node for Codex ([#223](https://github.com/antonioshaman/aura-companion/issues/223)) ([9fe1583](https://github.com/antonioshaman/aura-companion/commit/9fe158358880789ec80ea5bd5daf738a261089dc))
* **cli-launcher:** pass enriched PATH to spawned CLI/Codex processes ([#221](https://github.com/antonioshaman/aura-companion/issues/221)) ([661e8b4](https://github.com/antonioshaman/aura-companion/commit/661e8b45d9909b9e59b0ecb396a4fb7a143f2816))
* **cli:** auto-update restarts service reliably via explicit systemctl/launchctl ([#208](https://github.com/antonioshaman/aura-companion/issues/208)) ([33fa67e](https://github.com/antonioshaman/aura-companion/commit/33fa67ebd75609b9a7b8700ce67b1dd949663b06))
* **cli:** expose stop/restart in help and add test ([#188](https://github.com/antonioshaman/aura-companion/issues/188)) ([c307525](https://github.com/antonioshaman/aura-companion/commit/c30752545f2137fd7c03525d5bb7f5f8851271d4))
* **cli:** fix Linux systemd service management (start, auto-restart) ([#213](https://github.com/antonioshaman/aura-companion/issues/213)) ([fc1dd65](https://github.com/antonioshaman/aura-companion/commit/fc1dd65a9fd32958d47499af1b35992a0c10fe8e))
* **cli:** refresh systemd unit file on start/restart to prevent restart loops ([#215](https://github.com/antonioshaman/aura-companion/issues/215)) ([35f80d9](https://github.com/antonioshaman/aura-companion/commit/35f80d963b1f0f0feccf7215a9bd4711b4520a12))
* **cli:** resolve binaries via user shell PATH when running as service ([#216](https://github.com/antonioshaman/aura-companion/issues/216)) ([47e4967](https://github.com/antonioshaman/aura-companion/commit/47e4967215a5bfd84c8afc2a86ce42151c73d187))
* **codex:** auto-relaunch session when transport drops with browsers connected ([#484](https://github.com/antonioshaman/aura-companion/issues/484)) ([c0ec63b](https://github.com/antonioshaman/aura-companion/commit/c0ec63be8e9e1814e33eef2fc9b58da1b09e06b7))
* **codex:** fall back to thread/start when thread/resume fails on session restart ([#524](https://github.com/antonioshaman/aura-companion/issues/524)) ([36e4179](https://github.com/antonioshaman/aura-companion/commit/36e41794e8aef968786021a03e688802710c5e51))
* **codex:** fix 3 critical bugs in Codex backend integration ([#147](https://github.com/antonioshaman/aura-companion/issues/147)) ([0ec92db](https://github.com/antonioshaman/aura-companion/commit/0ec92db909c7be42f94cc21d2890c9c123702dd7))
* **codex:** handle init failure gracefully and isolate per-session CODEX_HOME ([#210](https://github.com/antonioshaman/aura-companion/issues/210)) ([f4efcea](https://github.com/antonioshaman/aura-companion/commit/f4efceace6c260de92df728335678b7bded3e144))
* **codex:** handle WS reconnection and idle kill for Codex sessions ([#530](https://github.com/antonioshaman/aura-companion/issues/530)) ([f26a6b8](https://github.com/antonioshaman/aura-companion/commit/f26a6b809d4671ec1dd2716e312a007ec0da83cd))
* **codex:** harden connection resilience and error recovery ([#569](https://github.com/antonioshaman/aura-companion/issues/569)) ([b71281e](https://github.com/antonioshaman/aura-companion/commit/b71281e4ded9bc62be52c57b4bc8497a92fc10cc))
* **codex:** harden reconnect message delivery and ws port allocation ([#557](https://github.com/antonioshaman/aura-companion/issues/557)) ([de9d3f5](https://github.com/antonioshaman/aura-companion/commit/de9d3f5f4a3a17f02cd8eb3d6969d706de50933c))
* **codex:** improve reconnection reliability and prevent message loss ([#584](https://github.com/antonioshaman/aura-companion/issues/584)) ([87b1e14](https://github.com/antonioshaman/aura-companion/commit/87b1e14171bdea2d4610bcea897ab7b083c93772))
* **codex:** increase WS timeouts and auto-relaunch on RPC timeout ([#514](https://github.com/antonioshaman/aura-companion/issues/514)) ([2fcccf3](https://github.com/antonioshaman/aura-companion/commit/2fcccf39d72a59bc674b41e7d912297c3afce4eb))
* **codex:** normalize rate-limit reset timestamps ([#386](https://github.com/antonioshaman/aura-companion/issues/386)) ([f361696](https://github.com/antonioshaman/aura-companion/commit/f3616960e48dcddccc48c956621c819568157e49))
* **codex:** preserve parent id in task tool-use backfill ([#447](https://github.com/antonioshaman/aura-companion/issues/447)) ([a208ee4](https://github.com/antonioshaman/aura-companion/commit/a208ee42e09209866be39940c6fb2d480d9ecc5a))
* **codex:** prevent double disconnect callback and increase reconnect retries ([#567](https://github.com/antonioshaman/aura-companion/issues/567)) ([1dbc219](https://github.com/antonioshaman/aura-companion/commit/1dbc219a66f9ec85398c9efcaf5bc7b448bc4942))
* **codex:** resolve four stability issues breaking Codex sessions ([#562](https://github.com/antonioshaman/aura-companion/issues/562)) ([a978ab1](https://github.com/antonioshaman/aura-companion/commit/a978ab11269a01ef45d70204729aac526c212c6e))
* **codex:** resolve transport disconnect race causing stuck sessions on page refresh ([#595](https://github.com/antonioshaman/aura-companion/issues/595)) ([972a180](https://github.com/antonioshaman/aura-companion/commit/972a1803222cc222d7f1796589de6f5f90cde9fb))
* **codex:** resolve WebSocket reconnect and message sync issues ([#564](https://github.com/antonioshaman/aura-companion/issues/564)) ([f1e0041](https://github.com/antonioshaman/aura-companion/commit/f1e0041fea0502c8679f320ab0d8adb186c8c35e))
* **codex:** use container cwd for docker runtime context ([#313](https://github.com/antonioshaman/aura-companion/issues/313)) ([ba6347b](https://github.com/antonioshaman/aura-companion/commit/ba6347ba90e93ba3e750b13b8687b7e428484725))
* **containers:** rewrite SSH git remotes to HTTPS inside containers ([6c867e3](https://github.com/antonioshaman/aura-companion/commit/6c867e36cc7b76a94c59e646ba37813b4aea651b))
* **containers:** switch Docker registry from ghcr.io to Docker Hub ([525687e](https://github.com/antonioshaman/aura-companion/commit/525687e3e6d4eae3ab1125599c62881ee0ce80ac))
* **docker:** preserve containers on idle-kill and increase default timeout to 24h ([#602](https://github.com/antonioshaman/aura-companion/issues/602)) ([81704fa](https://github.com/antonioshaman/aura-companion/commit/81704fa62a89ee1d0b4640c8a769d9605ce0c3cb))
* **docker:** propagate host git identity into containers ([#310](https://github.com/antonioshaman/aura-companion/issues/310)) ([81be828](https://github.com/antonioshaman/aura-companion/commit/81be828db84efb74772ef4cb89d4d83fc5b4e9f5))
* **docker:** remove legacy companion-dev image support ([#295](https://github.com/antonioshaman/aura-companion/issues/295)) ([fe8cc2a](https://github.com/antonioshaman/aura-companion/commit/fe8cc2a57390a5ccd5e2d18605995c043cfa26b4))
* **docs:** update mintlify docs.json schema ([265c89e](https://github.com/antonioshaman/aura-companion/commit/265c89eb3480974458dc7e0ad135a1fbb5b306b3))
* **editor:** replace vscode tab with codemirror behind settings ([#372](https://github.com/antonioshaman/aura-companion/issues/372)) ([52bc626](https://github.com/antonioshaman/aura-companion/commit/52bc626fdb1a27a06c2e13a2ef6aa59a4f0da9f9))
* **home:** eliminate layout shifts on homepage input ([#577](https://github.com/antonioshaman/aura-companion/issues/577)) ([0a5832a](https://github.com/antonioshaman/aura-companion/commit/0a5832a591930b4b78f718c501d30c25e8555811))
* **homepage:** restore linear issue branch auto-selection ([#342](https://github.com/antonioshaman/aura-companion/issues/342)) ([01936e4](https://github.com/antonioshaman/aura-companion/commit/01936e4de89bd925c71d13034c91c95560b5e517))
* **integrations:** refine linear settings flow and home card UX ([#328](https://github.com/antonioshaman/aura-companion/issues/328)) ([443b3ec](https://github.com/antonioshaman/aura-companion/commit/443b3ecef48565f13d27c0a913d4504d1d0ef66e))
* **landing:** focus messaging on codex, mcp, terminal and secure remote setup ([#237](https://github.com/antonioshaman/aura-companion/issues/237)) ([80759a7](https://github.com/antonioshaman/aura-companion/commit/80759a7ed3209d8aebf1e108d3e0c68d7bb8824f))
* **linear:** add server-side cache to prevent API rate limiting ([#352](https://github.com/antonioshaman/aura-companion/issues/352)) ([843b585](https://github.com/antonioshaman/aura-companion/commit/843b5857a3aefd5ee304fa05aa60fa09d8add1b9))
* **linear:** log webhook acceptance and rejection ([#612](https://github.com/antonioshaman/aura-companion/issues/612)) ([5438b33](https://github.com/antonioshaman/aura-companion/commit/5438b33e707152576a7acdf0e068ae4634226a5b))
* **linear:** refresh OAuth configured state after saving credentials ([#495](https://github.com/antonioshaman/aura-companion/issues/495)) ([db5998a](https://github.com/antonioshaman/aura-companion/commit/db5998a2752f0188432d4c726dc8d1fbc8768cca))
* **linear:** show only active issues and prioritize backlog ([#346](https://github.com/antonioshaman/aura-companion/issues/346)) ([c2a6e1a](https://github.com/antonioshaman/aura-companion/commit/c2a6e1a0b8d22d032b516a186d5e23db906fdfc2))
* **linear:** thread connectionId through CreateIssueModal for multi-connection support ([#498](https://github.com/antonioshaman/aura-companion/issues/498)) ([ccb8881](https://github.com/antonioshaman/aura-companion/commit/ccb8881066bafe9664f7cf3822f528d840499df1))
* make service stop actually stop on macOS and refresh stale update checks ([#192](https://github.com/antonioshaman/aura-companion/issues/192)) ([f608f64](https://github.com/antonioshaman/aura-companion/commit/f608f64887bf78b2cca909aa20bd87e4a897ce94))
* **messages:** drop CLI user-echo to prevent raw tool_result JSON in chat ([3a55418](https://github.com/antonioshaman/aura-companion/commit/3a554183f52a5adb25998378218af3cb3c549376))
* **messages:** hide empty thinking blocks; bind tests to default model ([fc796f4](https://github.com/antonioshaman/aura-companion/commit/fc796f49ace3700a7a7f6138cb5b16938b0566dc))
* **orchestrator:** prevent PID recycling from blocking Docker session relaunch ([#589](https://github.com/antonioshaman/aura-companion/issues/589)) ([35667bf](https://github.com/antonioshaman/aura-companion/commit/35667bf4d36854446986f331f37d374fca2a0027))
* prevent WebSocket connection cycling and output replay ([#494](https://github.com/antonioshaman/aura-companion/issues/494)) ([91e2a22](https://github.com/antonioshaman/aura-companion/commit/91e2a22c039973e63031ebc8dcbdd92323254d8a))
* **protocol:** surface backend protocol drift early ([#559](https://github.com/antonioshaman/aura-companion/issues/559)) ([dc43fb9](https://github.com/antonioshaman/aura-companion/commit/dc43fb9ad285dba8a1e13f1f56566d32690a5f96))
* remove vibe alias, update repo URLs to companion ([#30](https://github.com/antonioshaman/aura-companion/issues/30)) ([4f7b47c](https://github.com/antonioshaman/aura-companion/commit/4f7b47cba86c278e89fe81292fea9b8b3e75c035))
* **repo:** add tailored greptile code review rules ([#258](https://github.com/antonioshaman/aura-companion/issues/258)) ([2030e55](https://github.com/antonioshaman/aura-companion/commit/2030e553015800b757716393ada8fe2b1527f5bf))
* scope permission requests to their session tab ([#35](https://github.com/antonioshaman/aura-companion/issues/35)) ([ef9f41c](https://github.com/antonioshaman/aura-companion/commit/ef9f41c8589e382de1db719984931bc4e91aeb11))
* **server:** base new branches on origin/{defaultBranch} instead of stale local ref ([#334](https://github.com/antonioshaman/aura-companion/issues/334)) ([0a736f4](https://github.com/antonioshaman/aura-companion/commit/0a736f4f224db0a79aaca329a70f24f7b7e1b5e7))
* **server:** map container repo root to host path ([#348](https://github.com/antonioshaman/aura-companion/issues/348)) ([c29f967](https://github.com/antonioshaman/aura-companion/commit/c29f9671d4dcdda876a999906f0e6fd63da8bd27))
* **server:** prevent settings undefined overwrite crash ([#327](https://github.com/antonioshaman/aura-companion/issues/327)) ([9173ee2](https://github.com/antonioshaman/aura-companion/commit/9173ee2ed959a6333fb180d3e34f4deaa180c0d9))
* **server:** resolve branch from containerized session git state ([#340](https://github.com/antonioshaman/aura-companion/issues/340)) ([304092d](https://github.com/antonioshaman/aura-companion/commit/304092df1c2e3ce8eceaa3c2c39917beb94b2cdb))
* **server:** support usage limits on Linux and Docker ([#540](https://github.com/antonioshaman/aura-companion/issues/540)) ([70e5d4e](https://github.com/antonioshaman/aura-companion/commit/70e5d4e51ad699a45cae89c1288d7f6101889b17))
* **session:** fetch remote refs before worktree branch creation (THE-218) ([#460](https://github.com/antonioshaman/aura-companion/issues/460)) ([0050884](https://github.com/antonioshaman/aura-companion/commit/0050884dc07c3ec04a373be388e85f1ca28c2b97))
* **settings:** correct Anthropic model ID from claude-sonnet-4.6 to claude-sonnet-4-6 ([#503](https://github.com/antonioshaman/aura-companion/issues/503)) ([186aa77](https://github.com/antonioshaman/aura-companion/commit/186aa77c631a5d0c96ce96d41b7342e28b3b7024))
* **settings:** correct auto-renaming helper copy ([#230](https://github.com/antonioshaman/aura-companion/issues/230)) ([5da1586](https://github.com/antonioshaman/aura-companion/commit/5da15865508e6ae5bbcda45e149f64bc966b141c))
* **settings:** disable auto-deny dangerous tools by default ([#513](https://github.com/antonioshaman/aura-companion/issues/513)) ([4c9be30](https://github.com/antonioshaman/aura-companion/commit/4c9be30104dea84462daca03f52d079d697e2859))
* **settings:** open update overlay on update restart ([#356](https://github.com/antonioshaman/aura-companion/issues/356)) ([2c7989e](https://github.com/antonioshaman/aura-companion/commit/2c7989ee8242c95eebced7cc712a0191271f79e9))
* show pasted images in chat history ([#32](https://github.com/antonioshaman/aura-companion/issues/32)) ([46365be](https://github.com/antonioshaman/aura-companion/commit/46365be45ae8b325100ed296617455c105d4d52e))
* **sidebar:** archived and orphaned sessions stuck in active list ([93a205c](https://github.com/antonioshaman/aura-companion/commit/93a205ce71d25abea10f942a6755c742b6777e9a))
* **sidebar:** nest notification toggles behind disclosure ([#207](https://github.com/antonioshaman/aura-companion/issues/207)) ([87e71b8](https://github.com/antonioshaman/aura-companion/commit/87e71b8f5bf3e47c96421bca315ac412934a7dc2))
* **sidebar:** prevent hover overlay and restore archived click ([#370](https://github.com/antonioshaman/aura-companion/issues/370)) ([56abbc1](https://github.com/antonioshaman/aura-companion/commit/56abbc1ca11b5ff34d0a2c1350740d697640b6d9))
* **sidebar:** reconcile client sessions with server on poll ([#621](https://github.com/antonioshaman/aura-companion/issues/621)) ([2c09a81](https://github.com/antonioshaman/aura-companion/commit/2c09a81ecad0982f36ab0f0670344e05dc16932e))
* **sidebar:** separate scheduled runs from regular sessions ([#284](https://github.com/antonioshaman/aura-companion/issues/284)) ([cc0f042](https://github.com/antonioshaman/aura-companion/commit/cc0f042472363e40410728c550a7e6e2275ab80b))
* **tailscale:** add operator mode detection + DNS reachability checks ([#483](https://github.com/antonioshaman/aura-companion/issues/483)) ([d7a1460](https://github.com/antonioshaman/aura-companion/commit/d7a1460ac0864c7970970fcfcc0d8c7e1237eff2))
* **task-panel:** enable scrolling for long MCP sections ([#204](https://github.com/antonioshaman/aura-companion/issues/204)) ([b98abbb](https://github.com/antonioshaman/aura-companion/commit/b98abbbea4355c7e91d4dc322e53e638f4e4c542))
* **tests:** stabilize SessionEditorPane refresh assertion ([#466](https://github.com/antonioshaman/aura-companion/issues/466)) ([c244ed8](https://github.com/antonioshaman/aura-companion/commit/c244ed86b5144a8ab1b3729be208fe5ba6278b9f))
* **test:** stabilize system process expansion assertion ([c73da13](https://github.com/antonioshaman/aura-companion/commit/c73da13c8bbac783d5f5292e9ea31dc838dc63f3))
* **topbar:** hide context button on home page ([#317](https://github.com/antonioshaman/aura-companion/issues/317)) ([e5152e5](https://github.com/antonioshaman/aura-companion/commit/e5152e573ffc43ee5ad9aecc7bd76c937dd03d79))
* **topbar:** improve diff badge contrast in dark mode ([#359](https://github.com/antonioshaman/aura-companion/issues/359)) ([a995aa1](https://github.com/antonioshaman/aura-companion/commit/a995aa1568576905c6b6e9702b5b5f5cc3ca4527))
* **topbar:** prevent Session tab from being clipped on Android ([#581](https://github.com/antonioshaman/aura-companion/issues/581)) ([3a210b9](https://github.com/antonioshaman/aura-companion/commit/3a210b97531cd3541281448d2c8a5a1be085ba7d))
* **topbar:** sample active tab color from underlying surface ([#315](https://github.com/antonioshaman/aura-companion/issues/315)) ([ebce0ec](https://github.com/antonioshaman/aura-companion/commit/ebce0ec12b5280ac46a8b63b4511202801009fcc))
* track all commits in release-please, not just web/ ([#27](https://github.com/antonioshaman/aura-companion/issues/27)) ([d49f649](https://github.com/antonioshaman/aura-companion/commit/d49f64996d02807baf0482ce3c3607ae59f78638))
* **ui:** address review comments - stray 0 render, concurrent progress clearing ([#265](https://github.com/antonioshaman/aura-companion/issues/265)) ([6dfdee0](https://github.com/antonioshaman/aura-companion/commit/6dfdee0dbd25bc896e2c3ef37727021130da1808))
* **ui:** cap textarea height and add overflow scroll for long prompts ([#285](https://github.com/antonioshaman/aura-companion/issues/285)) ([2b26bc7](https://github.com/antonioshaman/aura-companion/commit/2b26bc7b4122d22d29c821d9e1db29cce7dfbc64))
* **ui:** dock session terminal inside workspace and prioritize docker target ([#302](https://github.com/antonioshaman/aura-companion/issues/302)) ([b3f0dd4](https://github.com/antonioshaman/aura-companion/commit/b3f0dd4196af53fd05fd8c432afdc40547a3f2c9))
* **ui:** hide Linear context bar when Linear is not configured ([#339](https://github.com/antonioshaman/aura-companion/issues/339)) ([cd4f55f](https://github.com/antonioshaman/aura-companion/commit/cd4f55f83d9ca166368680c6303c93c3b354f782))
* **ui:** improve thinking, tool results, and question prompts ([#321](https://github.com/antonioshaman/aura-companion/issues/321)) ([5c3dd7c](https://github.com/antonioshaman/aura-companion/commit/5c3dd7c501bc23b52c56fee6d5a3995545f8730b))
* **ui:** keep session action controls visible on mobile ([#247](https://github.com/antonioshaman/aura-companion/issues/247)) ([209ac9a](https://github.com/antonioshaman/aura-companion/commit/209ac9a3f2d5bd99e3e2dbe46dc9eb7b10e40082))
* **ui:** limit auto-approve notifications to one with dismiss button ([#504](https://github.com/antonioshaman/aura-companion/issues/504)) ([6fb15a0](https://github.com/antonioshaman/aura-companion/commit/6fb15a0ebe1790cef1368dc80af0a9eb0da6c7d1))
* **ui:** move terminal, settings, and environments to full pages ([#224](https://github.com/antonioshaman/aura-companion/issues/224)) ([be1de35](https://github.com/antonioshaman/aura-companion/commit/be1de35e816ac782d4ba5c948f0b00abf0641f75))
* **ui:** redesign chat blocks inline and fix streaming message duplication ([#597](https://github.com/antonioshaman/aura-companion/issues/597)) ([3bfe0c8](https://github.com/antonioshaman/aura-companion/commit/3bfe0c84c3760ca76f3e3d9d76013447f8b76c93))
* **update:** add full-screen overlay with auto-refresh after update ([#349](https://github.com/antonioshaman/aura-companion/issues/349)) ([f988b14](https://github.com/antonioshaman/aura-companion/commit/f988b142ea5458cb6654211a24e7cd02d7ee02da))
* use correct secret name NPM_PUBLISH_TOKEN in publish workflow ([e296ab0](https://github.com/antonioshaman/aura-companion/commit/e296ab0fabd6345b1f21c7094ca1f8d6f6af79cb))
* use correct secret name NPM_PUBLISH_TOKEN in publish workflow ([#26](https://github.com/antonioshaman/aura-companion/issues/26)) ([61eed5a](https://github.com/antonioshaman/aura-companion/commit/61eed5addd6e332fac360d9ae8239f1b0f93868e))
* use random suffixes for worktree branch names ([#88](https://github.com/antonioshaman/aura-companion/issues/88)) ([0b79f9a](https://github.com/antonioshaman/aura-companion/commit/0b79f9af172595cb84810b5d4cd65e0ed9c8e23d))
* **web:** add auth header to UpdateOverlay server poll ([#410](https://github.com/antonioshaman/aura-companion/issues/410)) ([86e26cb](https://github.com/antonioshaman/aura-companion/commit/86e26cb0a3983b5c5c39aa3a60276bdedf17629a))
* **web:** always generate unique branch names for worktrees with forceNew ([#131](https://github.com/antonioshaman/aura-companion/issues/131)) ([cd62d4a](https://github.com/antonioshaman/aura-companion/commit/cd62d4ac8fae0b56cdef0ff850eab4a8c707f99b))
* **web:** broadcast session name update on manual rename ([#427](https://github.com/antonioshaman/aura-companion/issues/427)) ([e3479b8](https://github.com/antonioshaman/aura-companion/commit/e3479b8ca0018014f6bd3121246d047ee292125e))
* **web:** chat scroll and composer visibility in plan mode ([#55](https://github.com/antonioshaman/aura-companion/issues/55)) ([4cff10c](https://github.com/antonioshaman/aura-companion/commit/4cff10cde297b7142c088584b6dd83060902c526))
* **web:** compare file diffs against default branch ([#226](https://github.com/antonioshaman/aura-companion/issues/226)) ([b437d2c](https://github.com/antonioshaman/aura-companion/commit/b437d2c5705ee32cb4e7964dd1d33113d3470f9d))
* **web:** decouple Saved Prompts page from session cwd and add grouped view ([#450](https://github.com/antonioshaman/aura-companion/issues/450)) ([c87cd27](https://github.com/antonioshaman/aura-companion/commit/c87cd2799c341ec44e760721df6a2721f0a3c1d0))
* **web:** deduplicate messages on WebSocket reconnection ([#150](https://github.com/antonioshaman/aura-companion/issues/150)) ([a81bb3d](https://github.com/antonioshaman/aura-companion/commit/a81bb3d878957f1f18234a5f9194d1d8064f795c))
* **web:** default folder picker to home directory instead of server cwd ([#122](https://github.com/antonioshaman/aura-companion/issues/122)) ([7b8a4c7](https://github.com/antonioshaman/aura-companion/commit/7b8a4c71f32c68ffcc907269e88b3711c0d5af7a))
* **web:** enable codex web search when internet toggle is on ([#135](https://github.com/antonioshaman/aura-companion/issues/135)) ([8d9f0b0](https://github.com/antonioshaman/aura-companion/commit/8d9f0b002dcafcfc020862cb107777d75fc2580e))
* **web:** fetch and pull selected branch on session create ([#137](https://github.com/antonioshaman/aura-companion/issues/137)) ([9cdbbe1](https://github.com/antonioshaman/aura-companion/commit/9cdbbe1e151f024bd41f60e20c60e2f092ba7014))
* **web:** fix Codex approval policy and Composer mode labels ([#106](https://github.com/antonioshaman/aura-companion/issues/106)) ([fd5c2f1](https://github.com/antonioshaman/aura-companion/commit/fd5c2f15b144eb2ae9ec809fdb6ee19e797dc15a))
* **web:** fix Codex session reconnection Transport closed errors ([#431](https://github.com/antonioshaman/aura-companion/issues/431)) ([c559f79](https://github.com/antonioshaman/aura-companion/commit/c559f7910c4d18b83b343af99ef7c932e66cce66))
* **web:** fix plan display colors broken in light mode ([#417](https://github.com/antonioshaman/aura-companion/issues/417)) ([90f6e81](https://github.com/antonioshaman/aura-companion/commit/90f6e8182af098027610bc89481bb7c87c0038f3))
* **web:** fix session auto-rename and add blur-to-focus animation ([#86](https://github.com/antonioshaman/aura-companion/issues/86)) ([6d3c91f](https://github.com/antonioshaman/aura-companion/commit/6d3c91f73a65054e2c15727e90ca554af70eed28))
* **web:** fix WritableStream locked race condition in Codex adapter ([b43569d](https://github.com/antonioshaman/aura-companion/commit/b43569dbb3d154a303d60ec6bc2007b5a7bcedea))
* **web:** flush pending messages when attaching Codex adapter ([#433](https://github.com/antonioshaman/aura-companion/issues/433)) ([86a25ff](https://github.com/antonioshaman/aura-companion/commit/86a25ffde7ce7c8672367607352508bcc222b08a))
* **web:** handle Codex ExitPlanMode as dedicated permission request ([#430](https://github.com/antonioshaman/aura-companion/issues/430)) ([bde2d11](https://github.com/antonioshaman/aura-companion/commit/bde2d11b5234faa9f6889d78133ef3dc2ae182ad))
* **web:** improve light mode contrast ([#89](https://github.com/antonioshaman/aura-companion/issues/89)) ([7ac7886](https://github.com/antonioshaman/aura-companion/commit/7ac7886fc6305e3ec45698a1c7c91b72a91c7c44))
* **web:** improve responsive design across all components ([#85](https://github.com/antonioshaman/aura-companion/issues/85)) ([0750fbb](https://github.com/antonioshaman/aura-companion/commit/0750fbbbe456d79bc104fdbdaf8f08e8795a3b62))
* **web:** isolate worktree sessions with proper branch-tracking ([#74](https://github.com/antonioshaman/aura-companion/issues/74)) ([764d7a7](https://github.com/antonioshaman/aura-companion/commit/764d7a7f5391a686408a8542421f771da341d5db))
* **web:** polyfill localStorage for Node.js 22+ ([#149](https://github.com/antonioshaman/aura-companion/issues/149)) ([602c684](https://github.com/antonioshaman/aura-companion/commit/602c6841f03677ec3f419860469e39b791968de6))
* **web:** prevent Codex Docker sessions from becoming zombie/unreachable ([#449](https://github.com/antonioshaman/aura-companion/issues/449)) ([db947f5](https://github.com/antonioshaman/aura-companion/commit/db947f57989d676e1b40f44a7c7014cffb5fed19))
* **web:** prevent horizontal scroll on Android Chrome ([#443](https://github.com/antonioshaman/aura-companion/issues/443)) ([cc4743c](https://github.com/antonioshaman/aura-companion/commit/cc4743ce3112f0e523e7dd688a7ec8a008f73e57))
* **web:** prevent iOS auto-zoom on mobile input focus ([#102](https://github.com/antonioshaman/aura-companion/issues/102)) ([18ee23f](https://github.com/antonioshaman/aura-companion/commit/18ee23f6f1674fbcf5e1be25f8c4e23510bc12b5))
* **web:** prevent mobile keyboard layout shift and iOS zoom on branch selector ([#159](https://github.com/antonioshaman/aura-companion/issues/159)) ([4276afd](https://github.com/antonioshaman/aura-companion/commit/4276afd4390808d9d040555652c80bd1461c45b7))
* **web:** refresh git branch tracking after session start ([#195](https://github.com/antonioshaman/aura-companion/issues/195)) ([c3cb47b](https://github.com/antonioshaman/aura-companion/commit/c3cb47b56257b866b76abbb66709694cb26e0925))
* **web:** resolve [object Object] display for Codex file edit results ([#133](https://github.com/antonioshaman/aura-companion/issues/133)) ([9cc21a7](https://github.com/antonioshaman/aura-companion/commit/9cc21a78064cf07bb90174dd87bbfbd367516c90))
* **web:** resolve original repo root for worktree sessions in sidebar grouping ([#120](https://github.com/antonioshaman/aura-companion/issues/120)) ([8925ac9](https://github.com/antonioshaman/aura-companion/commit/8925ac9f540b3cd2520268539d21b0267b2dadb1))
* **web:** send full Linear ticket description in session prompt ([#435](https://github.com/antonioshaman/aura-companion/issues/435)) ([bd9745a](https://github.com/antonioshaman/aura-companion/commit/bd9745a81b43fccb843a32d9a842e6c04e7fb8b5))
* **web:** session reconnection with auto-relaunch and persist ([#49](https://github.com/antonioshaman/aura-companion/issues/49)) ([f58e542](https://github.com/antonioshaman/aura-companion/commit/f58e5428847a342069e6790fa7d70f190bc5f396))
* **web:** stable session ordering — sort by creation date only ([#173](https://github.com/antonioshaman/aura-companion/issues/173)) ([05c3a06](https://github.com/antonioshaman/aura-companion/commit/05c3a0652b823c5ca20b233be164a899f9920caf))
* **web:** unset CLAUDECODE env var to prevent CLI nesting guard rejec… ([#181](https://github.com/antonioshaman/aura-companion/issues/181)) ([75e264a](https://github.com/antonioshaman/aura-companion/commit/75e264a0be975dadbf3d56e64b990e0e07b12777))
* **web:** use --resume on CLI relaunch to restore conversation context ([#46](https://github.com/antonioshaman/aura-companion/issues/46)) ([3e2b5bd](https://github.com/antonioshaman/aura-companion/commit/3e2b5bdd39bd265ca5675784227a9f1b4f2a8aa3))
* **windows:** add platform guards and prefer where over which ([#512](https://github.com/antonioshaman/aura-companion/issues/512)) ([08464f5](https://github.com/antonioshaman/aura-companion/commit/08464f5e2b82153a4218ebbad10f4efdf3f0c81a))
* **workbench:** remove terminal and session extras ([#632](https://github.com/antonioshaman/aura-companion/issues/632)) ([25473b0](https://github.com/antonioshaman/aura-companion/commit/25473b073b94da26f534ed08a12fadd9285259e1))
* **ws-bridge:** prevent CLI session_id from overwriting Companion ID ([#580](https://github.com/antonioshaman/aura-companion/issues/580)) ([5ea415b](https://github.com/antonioshaman/aura-companion/commit/5ea415ba0074589c23ba43872f5c1a8978a3793c))
* **ws-bridge:** repair state machine transitions and prevent memory leaks ([#590](https://github.com/antonioshaman/aura-companion/issues/590)) ([a955cfd](https://github.com/antonioshaman/aura-companion/commit/a955cfd45bfc3ec9970913ba6a2ea69db8da864f))
* **ws:** add durable replay cursors and idempotent message handling ([#232](https://github.com/antonioshaman/aura-companion/issues/232)) ([fba76e7](https://github.com/antonioshaman/aura-companion/commit/fba76e730ea5398a2df9dbda2167c32f49c7668f))
* **ws:** address greptile reconnect race feedback ([#549](https://github.com/antonioshaman/aura-companion/issues/549)) ([ea76aab](https://github.com/antonioshaman/aura-companion/commit/ea76aabb8a848068f6cfba3a5993a12bbf980079))
* **ws:** address greptile reconnect race feedback ([#551](https://github.com/antonioshaman/aura-companion/issues/551)) ([d77d0ff](https://github.com/antonioshaman/aura-companion/commit/d77d0ff18ea955faa7add952a27bd687cea0e0d1))
* **ws:** reconnect current session after visibility restore ([#547](https://github.com/antonioshaman/aura-companion/issues/547)) ([0cc1cc6](https://github.com/antonioshaman/aura-companion/commit/0cc1cc6bf46f5eda5ebd25d4e9511ad255024ede))


### Reverts

* **plugins:** remove event-driven plugin runtime ([#260](https://github.com/antonioshaman/aura-companion/issues/260)) ([ea8011a](https://github.com/antonioshaman/aura-companion/commit/ea8011a714b9bdac096eb7bce8a6eca9b71e0eb1))


### Code Refactoring

* **agents:** remove Vercel Chat SDK entirely, keep webhooks + Linear Agent SDK ([#493](https://github.com/antonioshaman/aura-companion/issues/493)) ([64a39f6](https://github.com/antonioshaman/aura-companion/commit/64a39f6d01746fa3894b062e5a23d154f7e668bb))
* **assistant:** remove Companion assistant feature ([#305](https://github.com/antonioshaman/aura-companion/issues/305)) ([7888288](https://github.com/antonioshaman/aura-companion/commit/7888288fb1515dd97c8db807e4d5e763ab087bd3))
* Code redundancy reduction ([#610](https://github.com/antonioshaman/aura-companion/issues/610)) ([4a1c5dd](https://github.com/antonioshaman/aura-companion/commit/4a1c5dda28dab50c12f090c1be9a632ca2d7e440))
* **frontend:** stabilize frontend with dead code removal, memory leak fixes, and component extraction ([#375](https://github.com/antonioshaman/aura-companion/issues/375)) ([b232a2e](https://github.com/antonioshaman/aura-companion/commit/b232a2e709ae71d0109fdcf8dfe0d7d51c202a83))
* improve type safety by fixing CLIMessage discriminated union ([#83](https://github.com/antonioshaman/aura-companion/issues/83)) ([2f922ef](https://github.com/antonioshaman/aura-companion/commit/2f922efb012b52bf6c7f49c7e6a193b3bc609e0d))
* **linear:** separate OAuth Apps from Tickets integration ([#607](https://github.com/antonioshaman/aura-companion/issues/607)) ([6e7864c](https://github.com/antonioshaman/aura-companion/commit/6e7864cd4a355977d10df19d7fd4a5e50dda7bb2))
* rebrand the-vibe-companion to the-companion ([#162](https://github.com/antonioshaman/aura-companion/issues/162)) ([1bd18f1](https://github.com/antonioshaman/aura-companion/commit/1bd18f155aa3cd3079c0971ba980a1e6f154fb70))
* **server:** decompose ws-bridge into event pipeline ([#535](https://github.com/antonioshaman/aura-companion/issues/535)) ([5059845](https://github.com/antonioshaman/aura-companion/commit/5059845e73f9c2bff63ac9c4c8358fbccc5be06e))
* **server:** extract SessionOrchestrator for unified session lifecycle ([#533](https://github.com/antonioshaman/aura-companion/issues/533)) ([945b596](https://github.com/antonioshaman/aura-companion/commit/945b596423695c13e15d9fd0ff117a25d43a69a1))
* **server:** introduce unified IBackendAdapter for Claude & Codex ([#543](https://github.com/antonioshaman/aura-companion/issues/543)) ([18337b8](https://github.com/antonioshaman/aura-companion/commit/18337b824b8d1465eb7fca67c9002729dee764bb))
* **server:** modularize routes and ws bridge architecture ([#379](https://github.com/antonioshaman/aura-companion/issues/379)) ([3043e1b](https://github.com/antonioshaman/aura-companion/commit/3043e1bbffac5bc02c8a25dbdeba1e4f31177a65))
* **store:** migrate frontend store to domain-based slice architecture ([#534](https://github.com/antonioshaman/aura-companion/issues/534)) ([08739a8](https://github.com/antonioshaman/aura-companion/commit/08739a8df1593c553ae958727d81a7df92acd43e))
* **ui:** redesign sidebar session list for better visual hierarchy ([#539](https://github.com/antonioshaman/aura-companion/issues/539)) ([728702e](https://github.com/antonioshaman/aura-companion/commit/728702ec791aa3ff0d0b14879a3b68c8c952144d))


### Miscellaneous Chores

* **release:** switch release-please to aura-companion + force 1.2.1 ([#12](https://github.com/antonioshaman/aura-companion/issues/12)) ([303bf63](https://github.com/antonioshaman/aura-companion/commit/303bf639cfcd3af212b1dcf42550e67fcdc4bdb2))

## Changelog

> Aura Companion is a fork of [The-Vibe-Company/companion](https://github.com/The-Vibe-Company/companion) (MIT) starting from upstream release `the-companion@0.90.0`. Pre-fork release history is preserved in [CHANGELOG-upstream.md](./CHANGELOG-upstream.md). Entries below cover Aura Companion only.
