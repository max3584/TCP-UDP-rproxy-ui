// rproxy-api の HTTP クライアント（契約は ../rproxy-api/docs/API.md）

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, statSync } from 'node:fs';
import { Agent, fetch as undiciFetch } from 'undici';
import type { Balance, CertStatus, HealthCheck, HttpSpec, Protocol, RuleOrigin, RuleStats, SourceIp, StartTls, Target, TlsMode, TlsSpec } from './lib';
import type { InterfacesInfo } from './listen';
import type { BandwidthSpec, Condition, GeoipSpec, L4OutlierSpec, Labels, LimitsSpec, ProxyProtocolSpec, RulePlan } from './v04';
import type { OverlaySpec, OverlaySummary, OverlayView } from './overlay';

export type { HttpSpec, Protocol, RuleStats, SourceIp, StartTls, TlsMode, TlsSpec };

// http のルールは remote_addr / remote_port を書かない（転送先は http.services）。応答では "" / 0 が返る
export interface RproxyRule {
  protocol: Protocol;
  listen_addr: string;
  listen_port: number;
  listen_port_end?: number;
  remote_addr?: string;
  remote_port?: number;
  source_ip?: SourceIp;
  udp_idle_secs?: number;
  tls?: TlsSpec;
  starttls?: StartTls;
  starttls_required?: boolean;
  // 接続を許可する送信元（CIDR か単一の IP。最大 64 件）。省略または空ならすべて許可
  allow_from?: string[];
  // L7 の設定（v0.3）。中身は rproxy が検証する
  http?: HttpSpec;
  // CrowdSec の判定での切断（v0.3.2。rproxy に global.crowdsec が必要）。応答では false のとき省かれる
  crowdsec?: boolean;
  // 宛先を複数にするとき（v0.3.3）。remote_addr / remote_port の代わり
  targets?: Target[];
  balance?: Balance;
  health_check?: HealthCheck;
  // 同じポートで追加で待ち受けるアドレス（v0.3.3）。応答では空のとき省かれる
  extra_listen_addrs?: string[];
  // v0.4（components/v04.ts）。使うときだけ付ける（古い rproxy は知らない項目を断る）
  labels?: Labels;
  limits?: LimitsSpec;
  bandwidth?: BandwidthSpec;
  geoip?: GeoipSpec;
  outlier_detection?: L4OutlierSpec;
  // v0.4.13（#296）。tcp だけ
  proxy_protocol?: ProxyProtocolSpec;
  // v0.4.20（#353、features.tcp_idle_timeout）。L4 の tcp だけ。"0s" は上限なし、省けば 1h・1m。応答では付けたときだけ（3600s のような秒の書き方）
  idle_timeout?: string;
  half_close_timeout?: string;
  // v0.4.3（features.connect_timeout）。L4 の tcp だけ（100ms〜10m）。応答では付けたときだけ（2s・1500ms のような書き方）
  connect_timeout?: string;
}

// 応答では既定値の項目も含めて返る（tls はすべての項目、listen_port_end と starttls は null もある）。
// allow_from は正規化した CIDR（10.0.0.5 → 10.0.0.5/32）。origin は固定ルールなら static（古い rproxy は返さない）
export interface RproxyRuleStatus extends Omit<RproxyRule, 'listen_port_end' | 'starttls'> {
  listen_port_end?: number | null;
  starttls?: StartTls | null;
  state: 'running' | 'failed';
  error: string | null;
  resolved: string[];
  connections: number;
  // 古い rproxy は返さない
  stats?: RuleStats;
  started_at?: number | null;
  // static（設定ファイル）・dynamic・api（rproxy が rproxy_rules に保存した API のルール。v0.4）。知らない値は dynamic と同じに扱う
  origin?: RuleOrigin | string;
  // v0.4：Gateway API の形の状態（features.conditions）
  conditions?: Condition[];
  // v0.4：属するルールの組（features.rulesets）。組のルールの PATCH / DELETE は 409 owned
  ruleset?: string;
  // v0.4（#144）：rproxy_rules に保存したか、作ったトークン、作った時刻（Unix 秒）
  persisted?: boolean;
  created_by?: string;
  created_at?: number;
  // 証明書の期限（rproxy v0.3.5 以降。証明書がないルールでは省かれる）
  cert_status?: CertStatus[];
  // ACME の証明書の状態（rproxy v0.3.21 以降。ACME の証明書がないルールでは省かれる。components/acme.ts）
  acme?: unknown[];
  // 固定ルールに重ねる分の様子（rproxy-api v0.4.23、#397。重ねる分のある固定ルールだけ）
  overlay?: OverlaySummary;
}

export interface RproxyRuleKey {
  protocol: Protocol;
  listen_addr: string;
  listen_port: number;
}

// tls を付けると TLS の設定（starttls / starttls_required を含む）を丸ごと置き換える。
// source_ip とポート範囲は変えられない（listen_port_end は同じ値なら付けてもよい）
// http を付けると L7 の設定を丸ごと置き換える（そのときは remote_addr / remote_port を付けない）
export interface RproxyRulePatch {
  remote_addr?: string;
  remote_port?: number;
  udp_idle_secs?: number;
  tls?: TlsSpec;
  starttls?: StartTls;
  starttls_required?: boolean;
  // 付けると丸ごと置き換える（[] ですべて許可に戻す）
  allow_from?: string[];
  listen_port_end?: number;
  http?: HttpSpec;
  // 付けると有効・無効を切り替える
  crowdsec?: boolean;
  // 付けると宛先を丸ごと置き換える（そのときは remote_addr / remote_port を付けない）
  targets?: Target[];
  balance?: Balance;
  health_check?: HealthCheck | null;
  // 付けると追加の待ち受けアドレスを丸ごと置き換える（[] ですべて外す。v0.3.3）
  extra_listen_addrs?: string[];
  // v0.4：付けると丸ごと置き換える（{} で外す。省けば今のまま）
  labels?: Labels;
  limits?: LimitsSpec | Record<string, never>;
  bandwidth?: BandwidthSpec | Record<string, never>;
  geoip?: GeoipSpec | Record<string, never>;
  outlier_detection?: L4OutlierSpec | Record<string, never>;
  proxy_protocol?: ProxyProtocolSpec | Record<string, never>;
  // v0.4.20：付けると置き換える（省けば今のまま。外すときは既定の 1h・1m を送る）
  idle_timeout?: string;
  half_close_timeout?: string;
  // v0.4.3：付けると置き換える（省けば今のまま。"0s" で外す）
  connect_timeout?: string;
}

// この版の rproxy で動かせる v0.3 の機能（古い rproxy は features を返さない）
export interface CapabilityFeatures {
  http: boolean;
  http3: boolean;
  acme: boolean;
  tls_options: boolean;
  // 使えるミドルウェアの種類
  middlewares: string[];
  // 使えるサービスの項目（health_check・sticky・balance、v0.4 の outlier_detection）
  services?: string[];
  // Gateway API 向けの L7 の項目（headers_add・redirect_status・route_timeouts・server_middlewares・server_status・retry_status）
  http_options?: string[];
  // tls.routes[] の targets / balance（#234）
  tls_route_targets?: boolean;
  // tls.routes[] ごとの upstream（v0.4.7、BackendTLSPolicy）
  tls_route_upstream?: boolean;
  // v0.4（docs/DESIGN-v0.4.md 13.2）。古い rproxy は返さない
  rulesets?: boolean;
  labels?: boolean;
  conditions?: boolean;
  readyz?: boolean;
  limits?: boolean;
  bandwidth?: boolean;
  geoip?: boolean;
  outlier_detection?: boolean;
  dry_run?: boolean;
  persistence?: boolean;
  client_cert_auth?: boolean;
  token_expiry?: boolean;
  api_lockout?: boolean;
  handoff?: boolean;
  self_update?: boolean;
  // v0.4.13：PROXY protocol の受け取り（ルールの proxy_protocol、#296）と tls.routes[] ごとの source_ip（#297）
  proxy_protocol_in?: boolean;
  route_source_ip?: boolean;
  // v0.4.19：宛先ごとの上限（targets[]・tls.routes[].targets[]・L7 の servers[] の max_connections、#341）
  target_max_connections?: boolean;
  // v0.4.20：L4 の tcp のルールの idle_timeout・half_close_timeout（#353）
  tcp_idle_timeout?: boolean;
  // v0.4.20：global.http.timeouts の write_stall・upgraded_idle・http2_max_streams と mirror の max_in_flight（#356）
  http_stream_limits?: boolean;
  // v0.4.3：L4 の tcp のルールの connect_timeout
  connect_timeout?: boolean;
  // v0.4.21：UI の DB（forward_rules.options）の connect_timeout を戻す（max3584/rproxy-api#379。それより前はその行を戻さない）
  db_connect_timeout?: boolean;
  // 設定ファイルの global.performance で効く項目の名前
  performance?: string[];
  // v0.4.19：global の設定の API（GET / PATCH /config/global、#342）
  global_api?: boolean;
  // v0.4.23：固定ルールに重ねる分（GET / PUT / DELETE /rules/{key}/overlay、#397）
  static_overlay?: boolean;
  // v0.5.0：udp の terminate の tls.dtls_engine で選べる実装（v0.5.0〜v0.5.2 は ["webrtc", "dtls13"]、v0.5.3 から ["dtls13"]）と、
  // 省いたときの実装（"dtls13"）
  dtls_engines?: string[];
  dtls_engine_default?: string;
  // v0.5.2：udp の terminate の tls.upstream.dtls_engine（転送先への DTLS の実装）で選べる実装（v0.5.2 は ["webrtc", "dtls13"]、
  // v0.5.3 から ["dtls13"]）と、省いたときの実装（v0.5.2 は "webrtc"、v0.5.3 から "dtls13"）
  dtls_upstream_engines?: string[];
  dtls_upstream_engine_default?: string;
  // v0.5.3：tls.dtls_engine と tls.upstream.dtls_engine の、読めるが非推奨の値（["webrtc"]。書いたルールは既定の実装で動き、
  // rproxy が rule.deprecated の警告を出す）。選べる値には入らない
  dtls_engines_deprecated?: string[];
}

export interface Capabilities {
  // rproxy-api の版（例 0.3.18。v0.3.18 から。古い rproxy は返さない。components/version.ts）
  version?: string;
  source_ip: SourceIp[];
  transparent?: boolean;
  tls_modes?: TlsMode[];
  dtls?: boolean;
  starttls?: StartTls[];
  max_range_ports?: number;
  transparent_ipv6?: boolean;
  features?: CapabilityFeatures;
  // v0.4（#174）：このバイナリの版とハッシュ
  build?: { version?: string; sha256?: string };
}

export class RproxyError extends Error {
  // status は HTTP ステータス。通信自体に失敗したときは 0。retryAfter は 429 locked_out の Retry-After（秒）
  constructor(message: string, public readonly code: string, public readonly status: number, public readonly retryAfter?: number) {
    super(message);
    this.name = 'RproxyError';
  }
}

const TIMEOUT_MS = 10_000;
// PATCH /config/global の待ち時間：rproxy は crowdsec の新しい LAPI を最大 10 秒待ち、DB に書き（数秒）、
// ほかの global の変更・設定ファイルの読み直しの後に並ぶので、ほかの要求より長く待つ（#173 のレビュー）
export const GLOBAL_PATCH_TIMEOUT_MS = 30_000;

export interface ApiTarget {
  // リクエストの URL の先頭（末尾の / は除く）
  base: string;
  // Unix ソケットで接続するときのソケットのパス
  socketPath?: string;
}

// RPROXY_API_URL を読む。unix:/run/rproxy/api.sock なら Unix ソケット（rproxy の RPROXY_API_SOCKET）に、
// HTTP の Host は localhost で接続する。unix:///run/... の書き方も受け付ける
export function apiTarget(url: string | undefined): ApiTarget {
  const value = (url ?? '').trim() || 'http://127.0.0.1:8080';
  if (value.startsWith('unix:')) {
    const socketPath = value.slice('unix:'.length).replace(/^\/\/(?=\/)/, '');
    return { base: 'http://localhost', socketPath: socketPath };
  }
  return { base: value.replace(/\/+$/, '') };
}

// ソケットのパスごとに接続を使い回す
const socketAgents = new Map<string, Agent>();

function socketAgent(socketPath: string): Agent {
  let agent = socketAgents.get(socketPath);
  if (!agent) {
    agent = new Agent({ connect: { socketPath: socketPath } });
    socketAgents.set(socketPath, agent);
  }
  return agent;
}

// fetch（グローバル）と undici の fetch の応答のうち、ここで使う部分
interface FetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export function rulePath(key: RproxyRuleKey): string {
  return `/rules/${encodeURIComponent(key.protocol)}/${encodeURIComponent(key.listen_addr)}/${key.listen_port}`;
}

// 制御 API のクライアント証明書（rproxy v0.4 の mTLS、#167）。PEM のファイルのパス。ca は rproxy の証明書を確かめる CA
export interface ClientTls {
  cert?: string;
  key?: string;
  ca?: string;
  // 証明書を確かめる名前（SNI）。Pod の IP で接続する Kubernetes の rproxy（証明書は <id>.rproxy-api.rproxy-gateway.internal）
  servername?: string;
}

// 問い合わせ先の rproxy（#98 のノード）。url は RPROXY_API_URL と同じ書き方
export interface RproxyNode {
  name: string;
  url: string;
  token?: string;
  // https:// の制御 API に、クライアント証明書・CA を使うとき（RPROXY_UI_NODES の tls_cert・tls_key・tls_ca）
  tls?: ClientTls;
  // Kubernetes の rproxy（RPROXY_UI_K8S_DISCOVERY。見るだけ）
  readonly?: boolean;
}

// Kubernetes の rproxy で 401 を返したノード。発見の Secret を読み直すまで聞かない（入れ替わりの間の古い Pod は UI のトークンを
// 知らない。rproxy は認証の失敗が続いた送信元を締め出すので、間隔ごとに聞き直さない）
const staleNodes = new Set<string>();

export function clearStaleNodes(): void {
  staleNodes.clear();
}

export function isStaleNode(name: string): boolean {
  return staleNodes.has(name);
}

// withNode の外（RPROXY_API_URL）で使うクライアント証明書（RPROXY_API_TLS_CERT・RPROXY_API_TLS_KEY・RPROXY_API_TLS_CA）
export function envClientTls(): ClientTls | undefined {
  const tls: ClientTls = {};
  const cert = (process.env.RPROXY_API_TLS_CERT ?? '').trim();
  const key = (process.env.RPROXY_API_TLS_KEY ?? '').trim();
  const ca = (process.env.RPROXY_API_TLS_CA ?? '').trim();
  if (cert) tls.cert = cert;
  if (key) tls.key = key;
  if (ca) tls.ca = ca;
  return Object.keys(tls).length > 0 ? tls : undefined;
}

// ファイルの組ごとに接続を使い回し、更新時刻が変われば作り直す（証明書を入れ替えたら、次の問い合わせから新しいファイルで接続する）。
// 作り直したら古い Agent は閉じて捨てる（入れ替えのたびにソケットとメモリが増えないように。セキュリティレビュー L4）
const tlsAgents = new Map<string, { id: string; agent: Agent }>();

function mtime(path: string | undefined): number {
  if (!path) return 0;
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

export function tlsAgent(tls: ClientTls): Agent {
  const files = JSON.stringify([tls.cert, tls.key, tls.ca, tls.servername]);
  const id = JSON.stringify([mtime(tls.cert), mtime(tls.key), mtime(tls.ca)]);
  const cur = tlsAgents.get(files);
  if (cur?.id === id) return cur.agent;
  const read = (path: string | undefined) => (path ? readFileSync(path) : undefined);
  const agent = new Agent({ connect: { cert: read(tls.cert), key: read(tls.key), ca: read(tls.ca), ...(tls.servername ? { servername: tls.servername } : {}) } });
  tlsAgents.set(files, { id: id, agent: agent });
  // 古い Agent は使い終わった接続から閉じる（進行中の問い合わせは終わるまで待つ）
  if (cur) void cur.agent.close().catch(() => undefined);
  return agent;
}

// テストのため：今ある mTLS の Agent の数
export function tlsAgentCount(): number {
  return tlsAgents.size;
}

// RPROXY_API_TLS_* を設定したのに RPROXY_API_URL が https:// でない（mTLS のつもりで、トークンが平文で流れる）。問題なければ null
export function envClientTlsProblem(env: Record<string, string | undefined> = process.env): string | null {
  const set = ['RPROXY_API_TLS_CERT', 'RPROXY_API_TLS_KEY', 'RPROXY_API_TLS_CA'].filter((k) => (env[k] ?? '').trim() !== '');
  if (set.length === 0) return null;
  const url = (env.RPROXY_API_URL ?? '').trim();
  if (url.startsWith('https://')) return null;
  return `${set.join('・')} は https:// の RPROXY_API_URL でだけ使えます（今の RPROXY_API_URL: ${url || '(なし)'}）。http:// や unix: ではクライアント証明書を使わずに接続し、トークンが平文で流れます。`;
}

// withNode の外で使うトークン：RPROXY_API_TOKEN、なければ RPROXY_API_TOKEN_FILE の最初のトークン（空行と # の行は飛ばす）。
// ファイルは更新時刻が変わったら読み直す（rproxy のトークンファイル（1 行に 1 トークンの書き方）を、グループ rproxy の読み取りで
// そのまま使える。トークンを入れ替えても UI の設定を書き換えなくてよい）。YAML の書き方（tokens:）はトークンそのものがないので使えない
let tokenFileCache: { path: string; mtime: number; token: string } | null = null;

export function readTokenFile(text: string, path: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#'));
  if (!line) throw new Error(`RPROXY_API_TOKEN_FILE（${path}）にトークンがありません`);
  if (/^tokens\s*:/.test(line)) {
    throw new Error(`RPROXY_API_TOKEN_FILE（${path}）は YAML の書き方（tokens:）で、トークンそのものがありません。UI のトークンを 1 行だけ書いたファイルを指定するか、RPROXY_API_TOKEN に書いてください`);
  }
  return line;
}

export function envApiToken(env: Record<string, string | undefined> = process.env): string | undefined {
  const direct = env.RPROXY_API_TOKEN;
  if (direct) return direct;
  const path = (env.RPROXY_API_TOKEN_FILE ?? '').trim();
  if (path === '') return undefined;
  const at = mtime(path);
  if (tokenFileCache?.path === path && tokenFileCache.mtime === at && at !== 0) return tokenFileCache.token;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`RPROXY_API_TOKEN_FILE（${path}）を読めません: ${err instanceof Error ? err.message : String(err)}`);
  }
  const token = readTokenFile(text, path);
  tokenFileCache = { path: path, mtime: at, token: token };
  return token;
}

// withNode の中（await の先を含む）の問い合わせは、そのノードに送る。外では RPROXY_API_URL / RPROXY_API_TOKEN。
// 関数の引数を変えずに済むので、1 台のときの呼び出しは今までと同じ
const nodeContext = new AsyncLocalStorage<RproxyNode>();

export function withNode<T>(node: RproxyNode, fn: () => Promise<T>): Promise<T> {
  return nodeContext.run(node, fn);
}

// 今の問い合わせ先のノード（withNode の外なら undefined）
export function currentNode(): RproxyNode | undefined {
  return nodeContext.getStore();
}

async function request<T>(method: string, path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
  return (await requestWithHeaders<T>(method, path, body, timeoutMs)).data;
}

// 応答のヘッダも返す（重ねる分の ETag）。extra は要求に足すヘッダ（If-Match など）
async function requestWithHeaders<T>(method: string, path: string, body?: unknown, timeoutMs = TIMEOUT_MS, extra: Record<string, string> = {}): Promise<{ data: T; etag: string | null }> {
  const node = nodeContext.getStore();
  const clientTls = node ? node.tls : envClientTls();
  const headers: Record<string, string> = { ...extra, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  if (node?.readonly && staleNodes.has(node.name)) {
    throw new RproxyError(`rproxy に接続できません: ノード ${node.name} は UI のトークンを受け付けませんでした（Kubernetes の rproxy の入れ替わりの間。次に発見の Secret が変わるまで聞きません）`, 'unreachable', 0);
  }

  let res: FetchResponse;
  try {
    const token = node ? node.token : envApiToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const target = apiTarget(node ? node.url : process.env.RPROXY_API_URL);
    if (target.socketPath === '') throw new Error('RPROXY_API_URL の unix: のあとにソケットのパスを書いてください');
    // クライアント証明書を設定したのに https でない：トークンを平文で送らずに断る（起動時の確認 checkNodesAtStartup と同じ）
    if (clientTls && target.socketPath === undefined && !target.base.startsWith('https://')) {
      throw new Error(node ? `ノード ${node.name} の tls_cert・tls_key・tls_ca は https:// の url でだけ使えます` : envClientTlsProblem() ?? 'RPROXY_API_TLS_* は https:// の RPROXY_API_URL でだけ使えます');
    }
    const init = {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    };
    // Unix ソケットは undici の fetch に dispatcher を渡す（グローバルの fetch はソケットを指定できない）。
    // クライアント証明書・CA を使う https も undici の Agent に証明書を渡す
    res = target.socketPath !== undefined
      ? await undiciFetch(`${target.base}${path}`, { ...init, dispatcher: socketAgent(target.socketPath) })
      : clientTls && target.base.startsWith('https://')
        ? await undiciFetch(`${target.base}${path}`, { ...init, dispatcher: tlsAgent(clientTls) })
        : await fetch(`${target.base}${path}`, init);
  } catch (err) {
    throw new RproxyError(`rproxy に接続できません: ${err instanceof Error ? err.message : String(err)}`, 'unreachable', 0);
  }

  const text = await res.text();
  if (!res.ok) {
    let message = text || res.statusText;
    let code = 'internal';
    try {
      const data = JSON.parse(text);
      if (typeof data?.error === 'string') message = data.error;
      if (typeof data?.code === 'string') code = data.code;
    } catch {
      // JSON でない応答はそのまま message にする
    }
    if (res.status === 401 && node?.readonly) staleNodes.add(node.name);
    const retry = Number(res.headers?.get('retry-after') ?? '');
    throw new RproxyError(message, code, res.status, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }

  const etag = res.headers?.get('etag') ?? null;
  if (res.status === 204 || text === '') return { data: undefined as T, etag: etag };
  try {
    return { data: JSON.parse(text) as T, etag: etag };
  } catch {
    throw new RproxyError(`rproxy の応答を解釈できません: ${text.slice(0, 200)}`, 'bad_response', res.status);
  }
}

export function getInterfaces(): Promise<InterfacesInfo> {
  return request<InterfacesInfo>('GET', '/interfaces');
}

export function getCapabilities(): Promise<Capabilities> {
  return request<Capabilities>('GET', '/capabilities');
}

// rproxy の設定ファイル（RPROXY_CONFIG）の状態（GET /config。rules:read のスコープ）
export interface RproxyConfigStatus {
  configured: boolean;
  path?: string;
  rules?: number;
  // 最新の版を反映できなかった理由（それまでの版が動いている）
  error?: string | null;
  // 再起動しないと効かない global の変更
  restart_needed?: string[];
}

export function getConfigStatus(): Promise<RproxyConfigStatus> {
  return request<RproxyConfigStatus>('GET', '/config');
}

// global の設定（v0.4.19 の GET / PATCH /config/global、#342。admin のスコープ）。PATCH の本文は設定ファイルの global の形（null で API の値を消す）
export function getGlobalSettings(): Promise<unknown> {
  return request<unknown>('GET', '/config/global');
}

// 時間切れ（RproxyError の status 0）は「rproxy が効かせたか分からない」。呼ぶ側が GET で確かめる（pages/api/forward/global.ts）
export function patchGlobalSettings(body: Record<string, unknown>, dryRun: boolean): Promise<unknown> {
  return request<unknown>('PATCH', `/config/global${dryRun ? '?dry_run=true' : ''}`, body, GLOBAL_PATCH_TIMEOUT_MS);
}

// ACME の状態（GET /acme。rules:read のスコープ）。global.acme がなければ 404。秘密は rproxy も返さない
// rproxy の証明書の API に登録した証明書の一覧（rproxy-api v0.4.2、certs:read。鍵は返さない）
export function listCerts(): Promise<unknown> {
  return request<unknown>('GET', '/certs');
}

export function getAcme(): Promise<unknown> {
  return request<unknown>('GET', '/acme');
}

export function listRules(): Promise<RproxyRuleStatus[]> {
  return request<RproxyRuleStatus[]>('GET', '/rules');
}

export function getRule(key: RproxyRuleKey): Promise<RproxyRuleStatus> {
  return request<RproxyRuleStatus>('GET', rulePath(key));
}

export function addRule(rule: RproxyRule): Promise<RproxyRuleStatus> {
  return request<RproxyRuleStatus>('POST', '/rules', rule);
}

export function modifyRule(key: RproxyRuleKey, patch: RproxyRulePatch): Promise<RproxyRuleStatus> {
  return request<RproxyRuleStatus>('PATCH', rulePath(key), patch);
}

// 変更前の差分（v0.4 の ?dry_run=true、#169）。何も変えずに RulePlan を返す。features.dry_run が false の rproxy は 400 unsupported
export function planAdd(rule: RproxyRule): Promise<RulePlan> {
  return request<RulePlan>('POST', '/rules?dry_run=true', rule);
}

export function planModify(key: RproxyRuleKey, patch: RproxyRulePatch): Promise<RulePlan> {
  return request<RulePlan>('PATCH', `${rulePath(key)}?dry_run=true`, patch);
}

export function planDelete(key: RproxyRuleKey): Promise<RulePlan> {
  return request<RulePlan>('DELETE', `${rulePath(key)}?dry_run=true`);
}

export async function deleteRule(key: RproxyRuleKey, drainSecs?: number): Promise<void> {
  const query = drainSecs !== undefined ? `?drain_secs=${drainSecs}` : '';
  await request<void>('DELETE', `${rulePath(key)}${query}`);
}

// 固定ルールに重ねる分（rproxy-api v0.4.23、#397、features.static_overlay）。GET は重ねる分がなければ 404 not_found
export function overlayPath(key: RproxyRuleKey): string {
  return `${rulePath(key)}/overlay`;
}

export async function getOverlay(key: RproxyRuleKey): Promise<{ view: OverlayView; etag: string | null }> {
  const out = await requestWithHeaders<OverlayView>('GET', overlayPath(key));
  return { view: out.data, etag: out.etag ?? out.data?.etag ?? null };
}

// 丸ごと置き換える。ifMatch は GET の ETag（変わっていれば 412 precondition_failed）。作るときは null で、If-None-Match: * を付ける
// （rproxy-api #399：すでにあれば 412。読んでから作るまでにほかの人が作ったものを上書きしない。両方は付けない（400）。
// 知らない古い rproxy はヘッダを無視するので、付けても今までと同じ）
export async function putOverlay(key: RproxyRuleKey, spec: OverlaySpec, ifMatch: string | null): Promise<{ view: OverlayView; etag: string | null }> {
  const out = await requestWithHeaders<OverlayView>('PUT', overlayPath(key), spec, TIMEOUT_MS, ifMatch !== null ? { 'If-Match': ifMatch } : { 'If-None-Match': '*' });
  return { view: out.data, etag: out.etag ?? out.data?.etag ?? null };
}

export async function deleteOverlay(key: RproxyRuleKey, ifMatch: string | null): Promise<void> {
  await requestWithHeaders<void>('DELETE', overlayPath(key), undefined, TIMEOUT_MS, ifMatch !== null ? { 'If-Match': ifMatch } : {});
}
