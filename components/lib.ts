import { DefaultSession, ISODateString } from 'next-auth';
import pino from 'pino';
import type { Access } from './roles';
import type { AcmeCertStatus } from './acme';
import type { Condition, V04Settings } from './v04';
import type { OverlaySummary } from './overlay';


export const Logger = (level : string, {...propaty}: any) => {
  return pino({
    level: level
  }).child(propaty);
}

export type Protocol = 'tcp' | 'udp';
export type SourceIp = 'proxy' | 'proxy_v1' | 'proxy_v2' | 'transparent';
export const SOURCE_IPS: SourceIp[] = ['proxy', 'proxy_v1', 'proxy_v2', 'transparent'];
// proxy_v1（テキスト）は TCP でのみ使える。proxy_v2 は UDP でも使える（データグラムごとにヘッダが付く）
export const TCP_ONLY_SOURCE_IPS: SourceIp[] = ['proxy_v1'];
// tls.routes[] ごとの source_ip（rproxy-api v0.4.13、#297、features.route_source_ip）。transparent はルールの単位だけ
export type RouteSourceIp = 'proxy' | 'proxy_v1' | 'proxy_v2';
export const ROUTE_SOURCE_IPS: RouteSourceIp[] = ['proxy', 'proxy_v1', 'proxy_v2'];
export const DEFAULT_UDP_IDLE_SECS = 30;
export const DEFAULT_MAX_RANGE_PORTS = 20000;

// TLS / DTLS の設定。rproxy の API と DB の options 列にそのまま渡すので、キーは API の名前（snake_case）にする
export type TlsMode = 'passthrough' | 'sni' | 'terminate';
export const TLS_MODES: TlsMode[] = ['passthrough', 'sni', 'terminate'];
export type StartTls = 'smtp' | 'imap' | 'pop3';
export const STARTTLS_PROTOCOLS: StartTls[] = ['smtp', 'imap', 'pop3'];
export type ClientAuthMode = 'none' | 'optional' | 'required';
export const CLIENT_AUTH_MODES: ClientAuthMode[] = ['none', 'optional', 'required'];
// どの routes にも一致しない名前・SNI なしの接続：default はルールの転送先へ、reject は切断する
export type TlsUnmatched = 'default' | 'reject';

// サーバ名は server_name（1 つ）か server_names（複数）のどちらか一方。`*.example.com` は 1 階層、`**.example.com` は何階層でも一致する。
// passthrough（terminate のルールだけ）は、その名前を終端せずに ClientHello ごと転送先へ流す（証明書は転送先のもの）
export interface TlsRoute {
  server_name?: string;
  server_names?: string[];
  // 転送先。targets（rproxy の Gateway API 向けの #234。features.tls_route_targets）のときは付けない
  remote_addr?: string;
  remote_port?: number;
  // true のときだけ付ける
  passthrough?: boolean;
  // 名前ごとの複数の宛先（remote_addr / remote_port の代わり。ルールの targets と同じ形）
  targets?: Target[];
  // targets の振り分け方（既定の round_robin なら省く）
  balance?: Balance;
  // この名前の転送先への TLS（rproxy-api v0.4.7、features.tls_route_upstream。rproxy-gateway が BackendTLSPolicy から作る）。
  // tcp の terminate の、終端する（passthrough でない）route だけ。あればルールの upstream の代わりに使う（{} や tls: false なら平文）。
  // 省けばルールの upstream。{} と省略は意味が違うので、空でも残す
  upstream?: TlsUpstream;
  // この名前の転送先への送信元 IP の渡し方（rproxy-api v0.4.13、#297）。TLS を終端しない route（terminate の passthrough、sni の route）だけ。
  // 省けばルールの source_ip
  source_ip?: RouteSourceIp;
}

// route ごとの source_ip を書ける route か：TLS を終端せずに L4 でつなぐもの（sni のルールの route と、terminate の passthrough の route）
export function routeRelaysAtL4(mode: TlsMode, route: Pick<TlsRoute, 'passthrough'>): boolean {
  return mode === 'sni' || (mode === 'terminate' && route.passthrough === true);
}

// route ごとの upstream を書ける route か：tcp の terminate で rproxy が終端する（passthrough でない）もの。L7 のルールの route は常に passthrough
export function routeTakesUpstream(protocol: Protocol, mode: TlsMode, route: Pick<TlsRoute, 'passthrough'>, l7 = false): boolean {
  return protocol === 'tcp' && mode === 'terminate' && !l7 && route.passthrough !== true;
}

// route の宛先の一覧（targets か、remote_addr / remote_port の 1 件）
export function routeTargets(route: TlsRoute): Target[] {
  if (route.targets && route.targets.length > 0) return route.targets;
  return [{ addr: route.remote_addr ?? '', port: route.remote_port ?? 0 }];
}

// route のサーバ名の一覧（server_name / server_names のどちらでも）
export function routeNames(route: Pick<TlsRoute, 'server_name' | 'server_names'>): string[] {
  return route.server_names ?? (route.server_name !== undefined ? [route.server_name] : []);
}

// ファイル（cert_file / chain_file / key_file）か ACME（acme / domains。v0.3）か登録済みの証明書の名前（cert）のどれか 1 つ。
// chain_file は中間 CA の証明書（サーバ証明書を発行した CA からルートへ向かう順。ルートは不要）
export interface TlsCertificate {
  // rproxy の証明書の API（PUT /certs/{name}）に登録した証明書の名前（rproxy-api v0.4.2、features.cert_store）。ファイル・ACME の代わり
  cert?: string;
  cert_file?: string;
  chain_file?: string;
  key_file?: string;
  // rproxy の設定ファイルの global.acme.resolvers の名前
  acme?: string;
  // ACME の証明書に含める名前（小文字）
  domains?: string[];
}

// TLS のオプション（v0.3。GET /capabilities の features.tls_options）
export interface TlsOptions {
  min_version?: '1.2' | '1.3';
  cipher_suites?: string[];
}

// ca_file はルート CA（信頼の起点）、chain_file はクライアント証明書の中間 CA（経路を補うだけ）。
// chain_file は mode が optional / required のときだけ使える
export interface TlsClientAuth {
  mode: ClientAuthMode;
  ca_file?: string;
  chain_file?: string;
}

export interface TlsUpstream {
  tls?: boolean;
  server_name?: string;
  ca_file?: string;
  insecure_skip_verify?: boolean;
  cert_file?: string;
  // cert_file の中間 CA（cert_file があるときだけ）
  chain_file?: string;
  key_file?: string;
  // 転送先への DTLS の実装（rproxy-api v0.5.2、features.dtls_upstream_engines）。udp の terminate で tls: true のルールの
  // tls.upstream だけ（tls.routes[].upstream は tcp なので書けない）。省けば rproxy の既定（features.dtls_upstream_engine_default。
  // v0.5.2 は webrtc、v0.5.3 からは dtls13）。webrtc は v0.5.3 から非推奨（読めて dtls13 で動く）。
  // 選んだときだけ付ける（v0.5.1 以前の rproxy は知らない項目として断る）
  dtls_engine?: DtlsEngine;
}

// 既定値の項目は省く（components/tls.ts の normalizeTls がこの形に揃える）
export interface TlsSpec {
  mode: TlsMode;
  routes?: TlsRoute[];
  certificates?: TlsCertificate[];
  client_auth?: TlsClientAuth;
  alpn?: string[];
  upstream?: TlsUpstream;
  // 既定（default）なら省く。tcp の sni / terminate で routes があるときだけ reject にできる
  unmatched?: TlsUnmatched;
  // 空なら省く（terminate でのみ使える）
  options?: TlsOptions;
  // udp の terminate（DTLS の終端）の実装（rproxy-api v0.5.0、features.dtls_engines）。省けば rproxy の既定
  // （features.dtls_engine_default。v0.5.0 からは dtls13）。選んだときだけ付ける（v0.4 の rproxy は知らない項目として断る）。
  // webrtc は v0.5.3 から非推奨（読めて dtls13 で動く）
  dtls_engine?: DtlsEngine;
}

// DTLS の実装（rproxy-api の tls.dtls_engine と tls.upstream.dtls_engine）として rproxy-api が読む値のすべて。
// dtls13 は DTLS 1.3 と 1.2。webrtc は v0.5.0〜v0.5.2 では webrtc-rs の DTLS 1.2 で、v0.5.3 からは非推奨の値
// （features.dtls_engines_deprecated。書いたルールは読めて、既定の dtls13 で動く）。
// 確かめ（normalizeTls・normalizeUpstream）は、今の値と非推奨の値の両方を通す（webrtc と書いた今のルールを読み・保存し続けられるように）。
// 選択肢はここではなく node の features から決める（components/dtlsengine.ts。非推奨の値は新しく選ばせない）
export type DtlsEngine = 'dtls13' | 'webrtc';
// 選べる値（rproxy-api v0.5.3 の features.dtls_engines・dtls_upstream_engines）
export const DTLS_ENGINES_CURRENT: DtlsEngine[] = ['dtls13'];
// 読めるが非推奨の値（rproxy-api v0.5.3 の features.dtls_engines_deprecated。v0.5.2 までは選べる値）
export const DTLS_ENGINES_DEPRECATED: DtlsEngine[] = ['webrtc'];
// 確かめで通す値（今の値と非推奨の値）
export const DTLS_ENGINES: DtlsEngine[] = [...DTLS_ENGINES_CURRENT, ...DTLS_ENGINES_DEPRECATED];

// L7 の設定（ルールの http。v0.3）。UI は中身を解釈せず、保存して rproxy に渡すだけ（検証は rproxy がする）
export type HttpSpec = Record<string, unknown>;

// 宛先を複数にしたときの振り分け方（rproxy の balance。L7 の services.<名前>.balance も同じ）
// round_robin: 重みの比率で順に回す / least_conn: 接続数（UDP はセッション数）÷ 重みが一番小さい宛先 /
// failover: 上から順に、生きている最初の宛先だけを使う
export type Balance = 'round_robin' | 'least_conn' | 'failover';
export const BALANCES: Balance[] = ['round_robin', 'least_conn', 'failover'];
export const DEFAULT_BALANCE: Balance = 'round_robin';

// 宛先の 1 件（rproxy の targets[]）。weight は 1 なら、backup は false なら省く
export interface Target {
  addr: string;
  port: number;
  weight?: number;
  // 通常の宛先がすべて落ちたときだけ使う
  backup?: boolean;
  // この宛先へ同時に張る接続（UDP はセッション）の上限（rproxy v0.4.19、#341。features.target_max_connections）。
  // いっぱいの宛先は落ちた宛先と同じく飛ばし、すべていっぱいなら断る。省略は上限なし
  max_connections?: number;
}

// 宛先の死活確認（TCP の接続で確かめる）。port を省くと各宛先のポート（UDP のルールでは必須）
export interface HealthCheck {
  interval?: string;
  timeout?: string;
  port?: number;
}

// v0.4 の項目（labels・limits・bandwidth・geoip・outlierDetection。components/v04.ts）は、使うときだけ付く
export interface ForwardRule extends V04Settings {
  protocol: Protocol;
  srcAddr: string;
  srcPort: number;
  // ポート範囲の終わり。単一ポートなら null
  srcPortEnd: number | null;
  distAddr: string;
  distPort: number;
  sourceIp: SourceIp;
  udpIdleSecs: number;
  tls: TlsSpec;
  starttls: StartTls | null;
  starttlsRequired: boolean;
  // 接続を許可する送信元（正規化した CIDR。例 10.0.0.5/32）。空ならすべて許可
  allowFrom: string[];
  // L7 の設定。あるルールは remote_addr / remote_port を持たない（distAddr は ''、distPort は 0）。
  // 画面のフォームではまだ作れない・変えられない（UI #34）ので、変更のときは元の値を保つ
  http: HttpSpec | null;
  // CrowdSec の判定に入っている接続元を、受け付けた直後に切る（L4。rproxy v0.3.2 の global.crowdsec が必要）
  crowdsec: boolean;
  // 宛先を複数にしたとき（rproxy の targets）。空なら distAddr / distPort の単一の宛先。
  // 空でないときは distAddr は ''、distPort は 0（rproxy に remote_addr / remote_port を送らない）
  targets: Target[];
  // targets があるときの振り分け方
  balance: Balance;
  // targets があるときの死活確認。null なら接続の失敗だけで判定する
  healthCheck: HealthCheck | null;
  // 同じポート（範囲）で追加で待ち受けるアドレス（IPv4 と IPv6 を同時に、など。rproxy v0.3.3。最大 16 件）。省略は []
  extraListenAddrs?: string[];
  // false なら一時停止中（DB に残したまま rproxy から外している）。省略は true
  enabled?: boolean;
  // ルールを置くノードかグループの名前（#98）。RPROXY_UI_NODES でノードを設定したときだけ付く
  target?: string;
  // グループのルールの、ノードごとの上書き（components/overrides.ts。上書きがあるときだけ）
  overrides?: Record<string, import('./overrides').NodeOverride>;
}

export const MAX_EXTRA_LISTEN_ADDRS = 16;

// dynamic: この UI で作ったルール（DB の forward_rules） / static: rproxy の設定ファイルの固定ルール（DB にはない。変更・削除できない） /
// api: rproxy の API を直接呼んで作ったルール（UI の DB にない。rproxy が rproxy_rules に保存したもの（persisted）と、メモリだけのもの、
// ルールの組（ruleset）のもの。rproxy v0.4。#76）。管理者だけに見せ、変えるときは rproxy の API を通す
export type RuleOrigin = 'dynamic' | 'static' | 'api';

// UI のルールと同じキーを、rproxy では API のルール・ルールの組が使っている（UI のルールは動いていない）
export interface ShadowedBy {
  // rproxy の origin（api・dynamic）
  origin: string;
  ruleset?: string;
  createdBy?: string;
}

// missing: DB にはあるが rproxy にない / unknown: rproxy に問い合わせできなかった / paused: UI で一時停止中（DB にだけある）
export type RuleState = 'running' | 'failed' | 'missing' | 'unknown' | 'paused';

// rproxy がルールを開始してからの累計（rproxy の応答の stats をそのまま渡す）
export interface RuleStats {
  total_connections: number;
  rx_bytes: number;
  tx_bytes: number;
  tls_failures: number;
  // allow_from の範囲外、または unmatched: reject で切断した接続の数（古い rproxy は返さない）
  denied?: number;
  // UDP で rproxy が転送できずに捨てたデータグラムの数（rproxy v0.3.9 以降。古い rproxy は返さない）
  dropped?: number;
  // http のルールのリクエストの数（rproxy v0.3.1 以降。ほかのルールと古い rproxy は返さない）
  http?: HttpStats;
  // 宛先ごとの状態（宛先を複数にしたルール。rproxy v0.3.3 以降。古い rproxy は返さない）
  targets?: TargetStats[];
  // サーバ名ごとの転送先（tls.routes[]）の宛先の状態（宛先が 2 つ以上か max_connections のある route だけ。tls.routes の順。rproxy v0.4.19、#341）
  tls_routes?: TlsRouteStats[];
  // L4 の制限（limits）で断った数（rproxy v0.4。#165）
  limited?: number;
  // この数え始めの時刻（Unix 秒。rproxy v0.4。#166）。ルールを作り直すと変わり、引き継ぎ（handoff）では変わらない
  counters_since?: number;
}

// rproxy の証明書の期限（ルールの cert_status の 1 要素。rproxy v0.3.5 以降）
export type CertRole = 'certificate' | 'client_ca' | 'client_chain' | 'upstream_ca' | 'upstream_certificate';
export type CertState = 'ok' | 'expiring' | 'expired';
export interface CertStatus {
  role: CertRole;
  file: string;
  // RFC 3339（UTC）
  not_after: string;
  // 残りの日数。切れたら負
  days_left: number;
  state: CertState;
}

// サーバ名ごとの転送先 1 件の宛先の状態（rproxy の stats.tls_routes[]）
export interface TlsRouteStats {
  server_names: string[];
  targets: TargetStats[];
}

// 宛先ごとの状態。rproxy の版によって項目が欠けることがあるので、どれも省略できる
export interface TargetStats {
  addr?: string;
  port?: number;
  // 生きているか（ヘルスチェックと接続の失敗から rproxy が判定）
  up?: boolean;
  // いまの接続数（UDP はセッション数）
  connections?: number;
  total_connections?: number;
  backup?: boolean;
  weight?: number;
  // 受け身のヘルスチェック（outlier_detection）で外している間の終わり（Unix 秒。外していなければ null。rproxy v0.4。#170）
  ejected_until?: number | null;
  // 外した回数（rproxy v0.4）
  ejections?: number;
  // 宛先ごとの上限（rproxy v0.4.19、#341。上限のある宛先だけ）と、いま上限か（connections が上限に達している）
  max_connections?: number;
  full?: boolean;
}

// 状態コードの百の位ごとの区分。0 件の区分は省かれる
export type StatusClass = '1xx' | '2xx' | '3xx' | '4xx' | '5xx';
export type StatusCounts = Partial<Record<StatusClass, number>>;

// ルールごとの L7 のリクエストの数。limited は rate_limit / in_flight、blocked は crowdsec で断った数
// （どちらも by_status の 4xx にも数える。0 件なら省かれる）
export interface HttpStats {
  requests: number;
  by_status: StatusCounts;
  // ルールの名前ごと。どのルートにも一致しなかったリクエストは "(none)"
  routes: Record<string, HttpRouteStats>;
  limited?: number;
  blocked?: number;
  // サービスごとの転送先の状態（health_check か転送先の max_connections のあるサービスだけ）
  services?: Record<string, HttpServerStats[]>;
  // cache のミドルウェアのあるルールだけ（rproxy-api #340、v0.4.19）
  cache?: CacheCounts;
}

// L7 のサービスの転送先 1 件の状態。max_connections・in_flight・full は上限のある転送先だけ（rproxy v0.4.19、#341）
export interface HttpServerStats {
  url?: string;
  up?: boolean;
  ejected?: boolean;
  max_connections?: number;
  in_flight?: number;
  full?: boolean;
}

// cache のミドルウェアを通ったリクエスト：メモリから（hit）、転送先から（miss）、
// 転送先が落ちたので期限切れのものを（stale）、キャッシュの対象でない（bypass）
export interface CacheCounts {
  hit: number;
  miss: number;
  stale: number;
  bypass: number;
}

// limited / blocked / cache はミドルウェアの名前ごと
export interface HttpRouteStats {
  requests: number;
  by_status: StatusCounts;
  limited?: Record<string, number>;
  blocked?: Record<string, number>;
  cache?: Record<string, CacheCounts>;
}

// 稼働情報は rproxy に問い合わせできない（unknown）か rproxy にない（missing）ときは null / 空
// id は DB の id。固定ルール（origin: static）は DB にないので負の数を振る（画面の key にだけ使う）
export interface ForwardRules extends ForwardRule {
  id: number;
  origin: RuleOrigin;
  state: RuleState;
  error: string | null;
  connections: number | null;
  stats: RuleStats | null;
  // 待ち受けを始めた時刻（Unix 秒）
  startedAt: number | null;
  // 最後に名前解決できた転送先（"ip:port"）
  resolved: string[];
  // 作成した利用者（Keycloak の sub）。管理者（rproxy-admin）が見るときだけ付く
  owner?: string;
  // 証明書の期限（rproxy の cert_status）。証明書がないルールと古い rproxy では付かない
  certStatus?: CertStatus[];
  // ACME の証明書の状態（rproxy の acme。v0.3.21）。ACME の証明書がないルールと古い rproxy では付かない
  acmeStatus?: AcmeCertStatus[];
  // ノードごとの稼働情報（RPROXY_UI_NODES でノードを設定したときだけ。グループのルールでは全員分）。
  // 上の state などはその集計（state は悪いほう、接続数と stats は合計）
  nodes?: NodeLiveState[];
  // active_standby のグループのルールの act の判定（判定に使うアドレスがないときは付かない）
  ha?: HaStatus;
  // Gateway API の形の状態（rproxy v0.4 の features.conditions。返さない rproxy では付かない）
  conditions?: Condition[];
  // ルールの組（rproxy v0.4 の rulesets。k8s のコントローラなど）に属するときの組の名前。組のルールは個別に変えられない（409 owned）
  ruleset?: string;
  // 見るだけのノード（Kubernetes の rproxy。RPROXY_UI_K8S_DISCOVERY）のルール。画面からは何も変えられない（409 readonly_node）
  readonlyNode?: boolean;
  // API のルール（origin: api）：rproxy_rules に保存しているか、作ったトークンと時刻（Unix 秒）
  persisted?: boolean;
  createdBy?: string;
  createdAt?: number;
  // UI のルール（dynamic）と同じキーを、rproxy では API のルールが使っている
  shadowedBy?: ShadowedBy;
  // 固定ルールに API で重ねる分の様子（rproxy-api v0.4.23 の overlay。重ねる分のある固定ルールだけ。UI #193）
  overlay?: OverlaySummary;
  // UI の DB（forward_rule_overlays）の重ねる分が rproxy にない・違う（#197。管理者と、その重ねる分を作った人にだけ付く）
  overlayDrift?: OverlayDrift;
}

// UI の DB にだけ残った重ねる分の行（#197。POST overlay-forget で消す）
export interface StaleOverlay {
  node: string;
  protocol: string;
  addr: string;
  port: number;
}

// UI の DB の重ねる分と rproxy の今の重ねる分の違い（#197。components/drift.ts の overlayDrift）
export type OverlayDrift = 'missing' | 'different';

// ルールの 1 ノードでの稼働情報
export interface NodeLiveState {
  node: string;
  state: RuleState;
  error: string | null;
  connections: number | null;
  stats: RuleStats | null;
  startedAt: number | null;
  resolved: string[];
  certStatus?: CertStatus[];
  acmeStatus?: AcmeCertStatus[];
  // UI の定義とこのノードの実際のルール（GET /rules）の違い（項目のコード。components/drift.ts）。空なら同じ。
  // rproxy にない（missing）・問い合わせできない（unknown）ときは付かない
  drift?: DriftField[];
  // active_standby のグループで、VIP を持っているか（GET /interfaces）。判定できなければ付かない
  role?: NodeRole;
  conditions?: Condition[];
  shadowedBy?: ShadowedBy;
}

// UI の定義と rproxy の実際のルールで違う項目（画面で名前に直す）
export type DriftField = 'remote' | 'targets' | 'source_ip' | 'udp_idle_secs' | 'port_range' | 'tls' | 'starttls' | 'allow_from' | 'http' | 'crowdsec' | 'extra_listen_addrs' | 'enabled'
  | 'labels' | 'limits' | 'bandwidth' | 'geoip' | 'outlier_detection' | 'proxy_protocol' | 'idle_timeout' | 'half_close_timeout' | 'connect_timeout' | 'target_max_connections'
  // 固定ルールに重ねる分（#197。ruleDrift は返さない。act / stb の揃い具合の issues で使う）
  | 'overlay';

export type NodeRole = 'active' | 'standby';

// active_standby のグループ（またはそのルール）の act の判定。warning: none は VIP をだれも持っていない、split は複数が持っている
export interface HaStatus {
  // 判定に使ったアドレス
  addrs: string[];
  active: string[];
  warning: 'none' | 'split' | null;
}

// ダッシュボードのノードの一覧の 1 行
export interface NodeSummary {
  name: string;
  // rproxy の GET /rules に答えたか
  reachable: boolean;
  error: string | null;
  // このノードに置くルール（ノードのルールとグループのルール。固定ルールは含めない）の数
  rules: number;
  // そのうち、このノードで failed / missing のもの
  failed: number;
  // そのうち、UI の定義とずれているもの
  drifted: number;
  // このノードに最後に反映した時刻（ISO 8601。このノードを含むノード／グループの履歴の最後。なければ null）
  lastSync?: string | null;
  // Kubernetes の rproxy（見るだけ。RPROXY_UI_K8S_DISCOVERY）
  readonly?: boolean;
}

// ダッシュボードの active_standby のグループ（vip を設定したものだけ）
export interface GroupHa extends HaStatus {
  name: string;
  nodes: string[];
}

// single: 全員に同じルールを送る / active_standby: 同じルールを送り、どれが動いているかを表示する（表示は後の版）
export type GroupMode = 'single' | 'active_standby';

// GET /api/forward/nodes の応答（URL とトークンは含めない）
export interface NodesInfo {
  // RPROXY_UI_NODES を使っているか
  configured: boolean;
  // readonly：Kubernetes の rproxy（見るだけ。管理者にだけ出る）
  nodes: { name: string; readonly?: boolean }[];
  groups: { name: string; mode: GroupMode; nodes: string[]; vips?: string[]; autoResend?: boolean; readonly?: boolean }[];
  // 追加の画面で最初に選ぶノード／グループ。null なら選んでもらう
  defaultTarget: string | null;
  // 利用者が使えるノード／グループ（RPROXY_UI_USER_NODES で絞ったときだけ。admin には付かない）
  allowedTargets?: string[];
}

// GET /api/forward/dashboard の応答
export interface DashboardData {
  // rproxy の稼働状態を取得できたか
  reachable: boolean;
  // 取得できなかった理由
  rproxyError: string | null;
  // 自分のルール（DB。管理者ならすべての利用者のルール）のあとに、rproxy の固定ルール（origin: static）を続ける
  rules: ForwardRules[];
  // 管理者（rproxy-admin）として見ているか（所有者の列を出す）
  admin?: boolean;
  // UI の DB にだけ残った重ねる分の行（ノードが設定から消えた・固定ルールが設定ファイルから消えた。管理者だけ。#197）
  staleOverlays?: StaleOverlay[];
  // ノードごとの状態（RPROXY_UI_NODES でノードを設定したときだけ）
  nodes?: NodeSummary[];
  // vip を設定した active_standby のグループの act
  groups?: GroupHa[];
  // act/stb の自動の送り直しの状態（#109。active_standby のグループがあるときだけ）
  haSync?: HaSyncStatus;
}

// 自動の送り直しで、続けて失敗しているもの
export interface HaSyncFailure {
  node: string;
  target: string;
  // protocol|addr|port
  key: string;
  count: number;
  error: string;
  since: string;
}

export interface HaSyncStatus {
  // 自動の送り直しの間隔（秒）。0 なら止めている
  intervalSecs: number;
  // このプロセスで最後に調べた時刻（ISO 8601）。まだなら null
  lastRun: string | null;
  // このプロセスで続けて失敗しているもの（count が多い順）
  failures: HaSyncFailure[];
}

// 1 つのノードが昇格してよいか（GET /api/forward/ha/ready と act/stb の画面）
export interface NodeReadiness {
  node: string;
  ready: boolean;
  // 調べたルールの数（そのノードを含む active_standby のグループのルール）
  checked: number;
  // 揃っていないもの（state は missing / drift / unknown（ノードに問い合わせできない））
  // refused は固定ルールに重ねる分を作った人として確かめ直して断ったもの（送り直さない。#197）。重ねる分（fields に overlay）は ready に入れない
  issues: { target: string; key: string; state: 'missing' | 'drift' | 'unknown' | 'shadowed' | 'refused'; fields?: string[]; error?: string }[];
}

export interface PageAuthrized {
  isAuthorized: boolean;
}

export interface sessionUser extends DefaultSession {
  user: {
    name: string;
    email: string;
    image: string;
    id: string;
    role: string;
    // Keycloak のロール（NextAuth の jwt コールバックで保存したもの）。古いセッションにはない
    roles?: string[];
    // admin / user / none（components/roles.ts）
    access?: Access;
    // 利用者（admin でない人）の cache の上限（RPROXY_UI_USER_CACHE_MAX_*。#175）。フォームの新しい cache の欄に入れる案内だけ
    cacheCaps?: { maxMemory: number; maxEntries: number };
  }
  expires: ISODateString;
}