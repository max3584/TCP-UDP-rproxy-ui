# セキュリティの方針 / Security policy

English follows the Japanese text: [English](#english).

## 脆弱性の報告

脆弱性は公開の issue・pull request・discussion ではなく、**非公開で**知らせてください。

GitHub の非公開の脆弱性報告（private vulnerability reporting）を使います。リポジトリの **Security** タブで **Report a vulnerability** を選んでください（<https://github.com/max3584/TCP-UDP-rproxy-ui/security/advisories/new>）。報告はメンテナだけが見られます。

分かる範囲で次を書いてください。

- 影響のある版（リリースのタグ、またはコミット）と、入れ方（.deb・コンテナのイメージ・Helm chart）と主な設定（サインインの方式 `RPROXY_UI_AUTH`、ノードの設定など）
- 攻撃者にできること（例：サインインせずに使う、利用者が管理者だけの操作をする・ほかの人のルールを変える、秘密（トークン・鍵・パスワード）を読む、画面にスクリプトを差し込む）
- 再現の手順や入力（要求の並び、画面の操作など）

## 返事の目安

小さなプロジェクトで、できる範囲で対応します。専任のセキュリティの担当や報奨金（bug bounty）はありません。目安は次のとおりです。

- 7 日以内に受け取ったことを知らせる
- 30 日以内に、問題かどうかと深刻さの最初の見立てを知らせる
- 直したら新しい版を出し、GitHub の security advisory を公開する。報告した人の名前を載せる（名前を出したくなければ載せない）

公開する前に、直すための時間をください。公開の日は相談して決めます。7 日たっても返事がなければ、同じ報告にもう一度書いてください。

## 対象の版

セキュリティの修正は最新のリリースにだけ入れます。前の版は直さないので、最新に上げてください（[docs/RELEASING.md](docs/RELEASING.md)）。

| 版 | 対象 |
|---|---|
| 最新の 0.x のリリース | はい |
| それより前の 0.x のリリース | いいえ |

## 範囲

このリポジトリにあるもの、たとえば次の問題が対象です。

- Web UI（`pages/`・`components/`・`proxy.ts` など）：認証・認可の抜け（Keycloak・トークンのサインイン、管理者と利用者の役割、ルールの持ち主）、XSS・CSRF・オープンリダイレクト、CSV などの出力の注入、SQL の注入、秘密の漏れ（ログ・応答・履歴）、締め出しの抜け
- rproxy の制御 API への要求の組み立て（ほかのノード・ほかの人のルールに届くこと）
- 配る形：.deb（`packaging/`・`scripts/`）、コンテナのイメージ（`Dockerfile`）、Helm chart（`charts/`）、DB の migration（`db/`）の安全でない既定値や権限

ここでは扱わないもの（それぞれの報告先へ）：

- rproxy 本体（制御 API・転送）の脆弱性：[rproxy-api](https://github.com/max3584/rproxy-api/security/advisories/new) に非公開で報告してください
- 依存（Next.js、React、NextAuth、MariaDB のドライバなど）や Keycloak・MariaDB の脆弱性：それぞれの上流へ。この UI の使い方で届くようになっているなら、こちらにも知らせてください
- 試験と開発のためのもの：`tests/`、`scripts/screenshots/`、`keycloak/` の開発用のレルム、CI のワークフロー
- 管理者の権限（UI の管理者、サーバの root、DB の管理者）が要る攻撃

<a id="english"></a>

## English

### Reporting a vulnerability

Please report vulnerabilities **privately**, not in a public issue, pull request or discussion.

Use GitHub's private vulnerability reporting: on the repository's **Security** tab, choose **Report a vulnerability** (<https://github.com/max3584/TCP-UDP-rproxy-ui/security/advisories/new>). Only the maintainers see the report.

Please include what you can of:

- the affected version (release tag or commit), how it is installed (.deb, container image, Helm chart) and the relevant settings (the sign-in method `RPROXY_UI_AUTH`, the node settings and so on);
- what an attacker can do (for example: use the UI without signing in, perform admin-only actions as a user or change other people's rules, read secrets such as tokens, keys or passwords, inject scripts into a page);
- the steps or input that reproduce it, such as a sequence of requests or actions in the UI.

### What to expect

This is a small project maintained on a best-effort basis; there is no paid security team and no bug bounty. The aim is:

- to acknowledge a report within 7 days;
- to confirm or reject it, with a first assessment of its severity, within 30 days;
- to release a fix and publish a GitHub security advisory once a fix is available, crediting the reporter unless they ask not to be named.

Please give us a reasonable time to fix the problem before you disclose it; we will agree on a date with you. If you do not hear back within 7 days, please send a reminder on the same report.

### Supported versions

Only the latest release gets security fixes. Older releases are not patched: upgrade to the latest one ([docs/en/RELEASING.md](docs/en/RELEASING.md)).

| Version | Supported |
|---|---|
| latest 0.x release | yes |
| older 0.x releases | no |

### Scope

In scope: what is in this repository, for example:

- the web UI (`pages/`, `components/`, `proxy.ts` and so on): broken authentication or authorization (Keycloak and token sign-in, the admin and user roles, rule ownership), XSS, CSRF, open redirects, injection into CSV and other exports, SQL injection, leaks of secrets (logs, responses, history), gaps in the lockout;
- how requests to rproxy's control API are built (reaching other nodes or other people's rules);
- what is shipped: the .deb (`packaging/`, `scripts/`), the container image (`Dockerfile`), the Helm chart (`charts/`) and the database migrations (`db/`), for insecure defaults or permissions.

Out of scope here (please report them where they belong):

- vulnerabilities in rproxy itself (the control API, forwarding): report them privately to [rproxy-api](https://github.com/max3584/rproxy-api/security/advisories/new);
- vulnerabilities in dependencies (Next.js, React, NextAuth, the MariaDB driver and others), Keycloak or MariaDB: report them upstream; tell us too if the way this UI uses them makes the issue reachable;
- test and development tooling: `tests/`, `scripts/screenshots/`, the development realm in `keycloak/`, the CI workflows;
- attacks that need administrator rights (UI admin, root on the server, database administrator).
