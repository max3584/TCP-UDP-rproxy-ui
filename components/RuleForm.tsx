import React, { useState, useEffect, useMemo } from 'react';
import { InterfacesInfo, listenOptions, reservedClash } from './listen';
import {
  Balance,
  CLIENT_AUTH_MODES,
  ClientAuthMode,
  DEFAULT_BALANCE,
  DEFAULT_MAX_RANGE_PORTS,
  DEFAULT_UDP_IDLE_SECS,
  ForwardRule,
  ForwardRules,
  MAX_EXTRA_LISTEN_ADDRS,
  Protocol,
  ROUTE_SOURCE_IPS,
  RouteSourceIp,
  SourceIp,
  StartTls,
  TCP_ONLY_SOURCE_IPS,
  TlsCertificate,
  TlsMode,
  TlsRoute,
  TlsSpec,
  TlsUnmatched,
  routeNames,
  routeRelaysAtL4,
  routeTakesUpstream,
} from './lib';
import UpstreamFields, {
  CHAIN_HELP, EMPTY_UPSTREAM_FORM, HTTP_UPSTREAM_HELP, ROUTE_UPSTREAM_HELP, UpstreamForm, ruleUpstreamSpec, servicesWithOwnTls, toUpstreamForm,
  upstreamFormUsed, upstreamSpec, upstreamSummary,
} from './UpstreamFields';
import { CIPHER_SUITES, TLS12_CIPHER_SUITES, TLS13_CIPHER_SUITES, isTls13Suite } from './tls';
import { checkTls, normalizeExtraListenAddrs, normalizeStartTlsRequired, normalizeTls, portCount, splitServerNames } from './tls';
import { MAX_ALLOW_FROM, checkAllowFrom, splitAllowFromText } from './cidr';
import { PROFILES } from './profiles';
import {
  PROXY_PROTOCOL_IN_HELP, PROXY_PROTOCOL_REQUIRED_HELP, ROUTE_SOURCE_IP_HELP, SOURCE_IP_DOC_URL, proxyProtocolHint, transparentHint,
} from './sourceip';
import { ACME_NOT_CONFIGURED_NOTE, ACME_UNSUPPORTED_NOTE, FILE_OWNER_NOTE, READONLY_NOT_PERMITTED_MESSAGE } from './messages';
import { USER_FILES_NOTE, USER_TARGETS_NOTE } from './userlimits';
import { AcmeInfo, splitAcmeDomains } from './acme';
import AcmeCertificateEditor, { acmeRowProblem } from './AcmeCertificateEditor';
import HttpEditor from './HttpEditor';
import { HttpRules, cleanHttp, emptyHttp, redirectHttp, toHttpRules, validateHttp } from './httpspec';
import TargetsEditor, { RouteTargetsEditor } from './TargetsEditor';
import { EMPTY_ROW, HealthCheckRow, TargetRow, buildBalancing, firstRow, rowToTarget, toHealthCheckRow, toRows } from './targets';
import { Balancing, NO_BALANCING } from './tls';
import { hostPort, http3PortConflicts, multiNode, targetChoices } from './dashboard';
import { useNodes } from './ui';
import { joinList, joinSentences } from '@/i18n/core';
import { compareVersions, parseVersion } from './version';
import LimitsEditor from './LimitsEditor';
import PlanView, { PlanResponse } from './PlanView';
import { CONNECT_TIMEOUT_HELP, RELAY_TIMEOUT_DEFAULTS, RELAY_TIMEOUT_HELP, V04_FEATURE, V04_FIELD, V04_KEYS, connectTimeoutText, relayTimeoutText, v04Of } from './v04';
import type { V04Key } from './v04';
import { buildConnectTimeout, buildProxyProtocol, buildRelayTimeouts, buildV04, toProxyProtocolForm, toRelayTimeoutForm, toV04Form } from './v04form';
import type { ProxyProtocolForm, RelayTimeoutForm } from './v04form';
import {
  dtlsEngineApplies, dtlsEngineCaps, dtlsEngineChoices, dtlsEngineDeprecatedNote, dtlsEngineHelp, dtlsEngineOptionLabel, dtlsEngineValue,
  dtlsUpstreamEngineApplies, dtlsUpstreamEngineCaps, dtlsUpstreamEngineHelp, dtlsUpstreamEngineValue,
} from './dtlsengine';
import type { DtlsEngineCaps } from './dtlsengine';

// ルールの入力フォーム（追加 /rules/new と変更 /rules/.../edit の画面で使う）。
// 送信は親に任せる（onSubmit が失敗したら親がエラーを表示し、フォームの入力はそのまま残る）
export interface RuleFormProps {
  onSubmit: (data: ForwardRule) => void | Promise<void>;
  onCancel: () => void;
  initialData?: ForwardRule | null;
  // 送信中はボタンを押せなくする
  submitting?: boolean;
  // 保存する前に rproxy で何が変わるかを聞く（rproxy v0.4 の ?dry_run=true。features.dry_run のときだけボタンを出す）
  onPlan?: (data: ForwardRule) => Promise<PlanResponse>;
  // 管理者でない人（#155）：ファイルのパスの欄を読み取り専用にし（前からある値はそのまま送る）、転送先の制限を知らせる。
  // 確かめるのは API（画面は案内だけ）
  restricted?: boolean;
  // 利用者の cache の上限（session の cacheCaps。HttpEditor の新しい cache の欄に入れる）
  cacheCaps?: { maxMemory: number; maxEntries: number };
}

// rproxy の証明書の API に登録した証明書（/api/forward/certs。鍵は含まない）
interface StoredCert {
  name: string;
  sans: string[];
  not_after: string | null;
}

// 中間 CA の欄の説明（転送先への TLS の欄と同じもの）
export { CHAIN_HELP };

export const ALLOW_FROM_HELP = '空欄ならすべて許可。範囲外からの接続は TLS より前に切断します';

const UNMATCHED_LABELS: Record<TlsUnmatched, string> = {
  default: '基本の転送先へ送る',
  reject: '切断する',
};

const SOURCE_IP_LABELS: Record<SourceIp, string> = {
  proxy: 'proxy（渡さない。転送先からは rproxy の IP に見える）',
  proxy_v1: 'proxy_v1（PROXY protocol v1 のヘッダで渡す。古い転送先向け）',
  proxy_v2: 'proxy_v2（PROXY protocol v2 のヘッダで渡す。推奨。転送先の対応が必要）',
  transparent: 'transparent（クライアントの IP のまま接続する）',
};

// サーバ名ごとの送信元 IP の渡し方（tls.routes[].source_ip）。空はルールと同じ
export const ROUTE_SOURCE_IP_LABELS: Record<RouteSourceIp, string> = {
  proxy: 'proxy（渡さない）',
  proxy_v1: 'proxy_v1（PROXY protocol v1）',
  proxy_v2: 'proxy_v2（PROXY protocol v2）',
};

const tlsModeLabel = (mode: TlsMode, protocol: Protocol): string => {
  switch (mode) {
    case 'passthrough': return 'passthrough（復号せずにそのまま流す）';
    case 'sni': return 'sni（サーバ名で転送先を選ぶ。復号しない）';
    case 'terminate': return protocol === 'udp' ? '終端 (DTLS)' : '終端（rproxy で TLS を復号する）';
  }
};

const CLIENT_AUTH_LABELS: Record<ClientAuthMode, string> = {
  none: 'none（検証しない）',
  optional: 'optional（送られてきたら検証する）',
  required: 'required（必須。mTLS）',
};

const ipv4Pattern = /^(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
const ipv6Pattern = /^[0-9A-Fa-f:.]+$/;
const domainPattern = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.[A-Za-z0-9-]{1,63})*$/;

const isIPv4 = (address: string) => ipv4Pattern.test(address);
const isIPv6 = (address: string) => address.includes(':') && ipv6Pattern.test(address);

export interface RouteRow {
  // サーバ名（カンマか空白で区切って複数書ける。1 つなら server_name、複数なら server_names で送る）
  names: string;
  remote_addr: string;
  remote_port: number | '';
  passthrough: boolean;
  // 名前ごとの複数の宛先（rproxy の #234）。空なら remote_addr / remote_port の 1 件
  targets: TargetRow[];
  balance: Balance;
  // この名前の転送先への送信元 IP の渡し方（rproxy-api v0.4.13）。'' はルールと同じ。
  // rproxy が features.route_source_ip を返さなくても、読んだ値はそのまま送る（保存で消さない）
  source_ip: RouteSourceIp | '';
  // この名前の転送先への TLS（rproxy-api v0.4.7、tls.routes[].upstream）。null はルールの upstream を使う。
  // tls: false は平文（ルールの upstream を使わない）。rproxy が features.tls_route_upstream を返さなくても、読んだ値はそのまま送る
  upstream: RouteUpstreamRow | null;
}

export type RouteUpstreamRow = UpstreamForm & { tls: boolean };

// route の転送先への TLS の選び方（ルールと同じ / 平文 / TLS で再暗号化）
export type RouteUpstreamChoice = 'inherit' | 'plain' | 'tls';

export function routeUpstreamChoice(u: RouteUpstreamRow | null): RouteUpstreamChoice {
  return u === null ? 'inherit' : u.tls ? 'tls' : 'plain';
}

// 選び方を変えた後の行の値（平文にしても欄の値は残す。ルールと同じにすると外す）
export function withRouteUpstreamChoice(u: RouteUpstreamRow | null, choice: RouteUpstreamChoice): RouteUpstreamRow | null {
  if (choice === 'inherit') return null;
  return { ...(u ?? EMPTY_UPSTREAM_FORM), tls: choice === 'tls' };
}

// 証明書の 1 行。ACME の証明書（acme がある）は名前の欄の文字を domainsText に持つ
type CertRow = TlsCertificate & { domainsText?: string };

function certRow(c: TlsCertificate): CertRow {
  return c.acme !== undefined ? { ...c, domainsText: (c.domains ?? []).join(', ') } : c;
}

export function routeRow(r: TlsRoute): RouteRow {
  return {
    names: routeNames(r).join(', '),
    remote_addr: r.remote_addr ?? '',
    remote_port: r.remote_port ?? '',
    passthrough: r.passthrough === true,
    targets: toRows(r.targets ?? []),
    balance: r.balance ?? DEFAULT_BALANCE,
    source_ip: r.source_ip ?? '',
    upstream: r.upstream === undefined ? null : { ...toUpstreamForm(r.upstream), tls: r.upstream.tls === true },
  };
}

// route を組み立てるときの前提（フォームの今の選択）
export interface RouteContext {
  protocol: Protocol;
  tlsMode: TlsMode;
  l7: boolean;
  // rproxy が features.route_source_ip を返す（route ごとの source_ip を編集できる）
  routeSourceIpEditable: boolean;
  // rproxy が features.tls_route_upstream を返す（route ごとの upstream を編集できる）
  routeUpstreamEditable: boolean;
}

// その route に転送先への TLS を書けるか（tcp の terminate の、rproxy が終端する route）
export function routeRowTakesUpstream(r: Pick<RouteRow, 'passthrough'>, ctx: Pick<RouteContext, 'protocol' | 'tlsMode' | 'l7'>): boolean {
  return routeTakesUpstream(ctx.protocol, ctx.tlsMode, { passthrough: ctx.tlsMode === 'terminate' && r.passthrough }, ctx.l7);
}

// route の upstream として送る値（undefined は送らない）。編集できるときは、書ける route だけ。
// 編集できない（rproxy が features.tls_route_upstream を返さない）ときは、読んだ値を消さずにそのまま送る（rproxy が判断する）
export function routeUpstreamValue(r: RouteRow, ctx: RouteContext): Record<string, unknown> | undefined {
  if (r.upstream === null) return undefined;
  if (ctx.routeUpstreamEditable && !routeRowTakesUpstream(r, ctx)) return undefined;
  const { tls, ...fields } = r.upstream;
  return upstreamSpec(tls, fields);
}

// その route が TLS を終端せずにつなぐか（L7 のルールの route は常に終端しない）
export function routeRowAtL4(r: Pick<RouteRow, 'passthrough'>, ctx: Pick<RouteContext, 'tlsMode' | 'l7'>): boolean {
  return routeRelaysAtL4(ctx.tlsMode, { passthrough: ctx.tlsMode === 'terminate' && (ctx.l7 || r.passthrough) });
}

// route に選べる送信元 IP の渡し方（proxy_v1 は TCP だけ）
export function routeSourceIpChoicesFor(protocol: Protocol): RouteSourceIp[] {
  return ROUTE_SOURCE_IPS.filter((s) => !(protocol === 'udp' && TCP_ONLY_SOURCE_IPS.includes(s)));
}

// route の source_ip として送る値（'' は送らない）。編集できるときは、TLS を終端しない route で選べる値だけ。
// 編集できない（rproxy が features.route_source_ip を返さない）ときは、読んだ値を消さずにそのまま送る（rproxy が判断する）
export function routeSourceIpValue(r: RouteRow, ctx: RouteContext): RouteSourceIp | '' {
  if (r.source_ip === '') return '';
  if (!ctx.routeSourceIpEditable) return r.source_ip;
  return routeRowAtL4(r, ctx) && routeSourceIpChoicesFor(ctx.protocol).includes(r.source_ip) ? r.source_ip : '';
}

// フォームの 1 行から tls.routes[] の 1 件を作る（normalizeTls・checkTls で確かめる前の形）。
// 行に持っている項目はすべてここで書き戻す（以前は source_ip を落としていたので、保存すると消えた）
export function buildRouteSpec(r: RouteRow, ctx: RouteContext): Record<string, unknown> {
  const names = splitServerNames(r.names);
  // L7 のルールでは passthrough の転送先だけ使える
  const passthrough = ctx.tlsMode === 'terminate' && (ctx.l7 || r.passthrough);
  const sourceIp = routeSourceIpValue(r, ctx);
  const upstream = routeUpstreamValue(r, ctx);
  return {
    ...(names.length > 1 ? { server_names: names } : { server_name: names[0] ?? '' }),
    ...(r.targets.length > 0
      ? {
        targets: r.targets.map(rowToTarget),
        ...(r.balance !== DEFAULT_BALANCE ? { balance: r.balance } : {}),
      }
      : { remote_addr: r.remote_addr, remote_port: r.remote_port === '' ? 0 : r.remote_port }),
    ...(passthrough ? { passthrough: true } : {}),
    ...(upstream !== undefined ? { upstream: upstream } : {}),
    ...(sourceIp !== '' ? { source_ip: sourceIp } : {}),
  };
}

interface Caps {
  sourceIps: SourceIp[];
  tlsModes: TlsMode[];
  dtls: boolean;
  starttls: StartTls[];
  maxRangePorts: number;
  // GET /capabilities の transparent / transparent_ipv6（取得できなかったときは null）
  transparent: boolean | null;
  transparentIpv6: boolean | null;
  // GET /capabilities の version（v0.3.18 より前の rproxy は返さないので null）
  version: string | null;
  // GET /capabilities の features（v0.3。古い rproxy は返さないので null）
  features: {
    http: boolean;
    http3: boolean;
    middlewares: string[];
    // tls.options（最小バージョン・暗号スイート）
    tlsOptions: boolean;
    // ACME の証明書（rproxy v0.3.21。使うには rproxy の設定ファイルの global.acme も要る）
    acme: boolean;
    // 実装済みのサービスの項目（health_check / sticky）。返さない rproxy では null
    services: string[] | null;
    // Gateway API 向けの L7 の項目（features.http_options。返さない rproxy では空）
    httpOptions: string[];
    // tls.routes[] の targets / balance（features.tls_route_targets）
    tlsRouteTargets: boolean;
    // tls.routes[] ごとの source_ip（features.route_source_ip、rproxy-api v0.4.13）
    routeSourceIp: boolean;
    // tls.routes[] ごとの upstream（features.tls_route_upstream、rproxy-api v0.4.7）
    routeUpstream: boolean;
    // v0.4 のルールの項目（labels・limits・bandwidth・geoip・outlier_detection・proxy_protocol（features.proxy_protocol_in））。返さない rproxy では false
    v04: Record<V04Key, boolean>;
    // 変更前の差分（?dry_run=true）
    dryRun: boolean;
    // 登録済みの証明書（tls.certificates[].cert。features.cert_store、rproxy-api v0.4.2）
    certStore: boolean;
    // 宛先ごとの上限（targets[]・tls.routes[].targets[]・L7 の servers[] の max_connections。features.target_max_connections、rproxy-api v0.4.19）
    targetMaxConnections: boolean;
    // global.http.timeouts の v0.4.20 の項目と mirror の max_in_flight（features.http_stream_limits、rproxy-api v0.4.20）
    httpStreamLimits: boolean;
    // ルールの connect_timeout（features.connect_timeout、rproxy-api v0.4.3）。UI の DB から戻せるかは v04.connect_timeout（features.db_connect_timeout）
    connectTimeout: boolean;
    // udp の terminate の DTLS の実装（features.dtls_engines・dtls_engine_default、rproxy-api v0.5.0）。返さない rproxy では null
    dtlsEngine: DtlsEngineCaps | null;
    // udp の terminate の転送先への DTLS の実装（features.dtls_upstream_engines・dtls_upstream_engine_default、rproxy-api v0.5.2）。返さない rproxy では null
    dtlsUpstreamEngine: DtlsEngineCaps | null;
    // グループのときの置き場所のすべてのノードの db_connect_timeout（/api/forward/capabilities の placement。1 台なら null）
    placementRestore: { ok: boolean; lacking: string[]; unreachable: string[] } | null;
  } | null;
}

// rproxy の対応機能を取得できなかったときは、既定の動作（proxy / passthrough）だけを選べるようにする
const FALLBACK_CAPS: Caps = {
  sourceIps: ['proxy'],
  tlsModes: ['passthrough'],
  dtls: false,
  starttls: [],
  maxRangePorts: DEFAULT_MAX_RANGE_PORTS,
  transparent: null,
  transparentIpv6: null,
  version: null,
  features: null,
};

type TabId = 'basic' | 'http' | 'tls' | 'mail' | 'limits' | 'advanced';
const TAB_IDS: TabId[] = ['basic', 'http', 'tls', 'mail', 'limits', 'advanced'];

type FieldErrors = {
  node: string;
  srcAddr: string;
  extraListenAddrs: string;
  srcPort: string;
  srcPortEnd: string;
  distAddr: string;
  distPort: string;
  targets: string;
  sourceIp: string;
  udpIdleSecs: string;
  allowFrom: string;
  tls: string;
  http: string;
  v04: string;
  proxyProtocol: string;
  relayTimeouts: string;
  connectTimeout: string;
};

// どのタブにどの入力欄があるか（エラーの印とエラーのあるタブへの移動に使う）
const TAB_FIELDS: Record<TabId, (keyof FieldErrors)[]> = {
  basic: ['node', 'srcAddr', 'extraListenAddrs', 'srcPort', 'srcPortEnd', 'distAddr', 'distPort', 'targets'],
  http: ['http'],
  tls: ['tls'],
  mail: [],
  limits: ['v04'],
  advanced: ['sourceIp', 'udpIdleSecs', 'relayTimeouts', 'connectTimeout', 'allowFrom', 'proxyProtocol'],
};

const EMPTY_ERRORS: FieldErrors = {
  node: '',
  srcAddr: '',
  extraListenAddrs: '',
  srcPort: '',
  srcPortEnd: '',
  distAddr: '',
  distPort: '',
  targets: '',
  sourceIp: '',
  udpIdleSecs: '',
  allowFrom: '',
  tls: '',
  http: '',
  v04: '',
  proxyProtocol: '',
  relayTimeouts: '',
  connectTimeout: '',
};

const errorCount = (errors: FieldErrors, tab: TabId): number => TAB_FIELDS[tab].filter((f) => errors[f] !== '').length;

const inputClass = 'border border-gray-300 rounded-sm px-2 py-1 w-full read-only:bg-gray-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500';
const smallButtonClass = 'bg-gray-200 hover:bg-gray-300 text-gray-800 px-2 py-1 rounded-sm text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 max-lg:min-h-11 max-lg:min-w-11';
const removeButtonClass = 'text-red-700 hover:text-red-900 text-sm px-1 rounded-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 max-lg:min-h-11 max-lg:min-w-11';

// UDP の sni（DTLS・QUIC のサーバ名での振り分け）の注意（rproxy-api の docs/API.md「UDP のサーバ名での振り分け」）
export const UDP_SNI_NOTES = [
  'サーバ名で振り分けられるのは DTLS と QUIC（HTTP/3 など）だけです。IKE（IPsec）・WireGuard・RTP・ゲームなど、パケットにサーバ名が入っていない UDP は名前を読めないので、「一致しないとき」の扱い（基本の転送先へ送る／捨てる）になります。',
  '終端しないので、rproxy に証明書は要りません（証明書は転送先が持ちます）。',
  '同じアドレス・ポートで、HTTP/3（QUIC）を受ける L7 のルール（http3）とは併用できません。',
  'QUIC の接続の移動（クライアントのアドレスやポートが変わる）は追いかけません。ECH を使う接続では本当のサーバ名は読めません（外側の名前で振り分けます）。',
];

// UDP の sni（rproxy v0.3.8 から）を rproxy が受け付けるか。版が分からなければ null
export const UDP_SNI_MIN_VERSION = '0.3.8';
export function udpSniSupport(version: string | null): boolean | null {
  const v = parseVersion(version);
  if (!v) return null;
  return compareVersions(v, parseVersion(UDP_SNI_MIN_VERSION)!) >= 0;
}
export const UDP_SNI_VERSION_NOTE =
  'UDP の sni には rproxy v0.3.8 以降が必要です。この rproxy は版を返さない（v0.3.18 より前）ので確かめられません。v0.3.7 以前の rproxy では保存するときに断られます。';

const NO_V04: Record<V04Key, boolean> = {
  labels: false, limits: false, bandwidth: false, geoip: false, outlier_detection: false, proxy_protocol: false, idle_timeout: false, half_close_timeout: false, connect_timeout: false,
};

const RuleForm: React.FC<RuleFormProps> = ({ onSubmit, onCancel, initialData, submitting = false, onPlan, restricted = false, cacheCaps }) => {
  const tls: TlsSpec = initialData?.tls ?? { mode: 'passthrough' };
  const [profileId, setProfileId] = useState('');
  const [protocol, setProtocol] = useState<Protocol>(initialData?.protocol || 'tcp');
  const [srcAddr, setSrcAddr] = useState(initialData?.srcAddr || '');
  const [extraAddrs, setExtraAddrs] = useState<string[]>(initialData?.extraListenAddrs ?? []);
  const [srcPort, setSrcPort] = useState<number | ''>(initialData?.srcPort || '');
  const [srcPortEnd, setSrcPortEnd] = useState<number | ''>(initialData?.srcPortEnd ?? '');
  // L7（http）のルールは転送先を持たず、L7 タブのルート・サービスで転送先を決める。
  // L4 と L7 の切り替えは作成時だけ（rproxy は PATCH で切り替えられない）
  const [l7, setL7] = useState(initialData?.http !== undefined && initialData?.http !== null);
  const [httpRules, setHttpRules] = useState<HttpRules>(() => (initialData?.http ? toHttpRules(initialData.http) : emptyHttp()));
  const [crowdsec, setCrowdsec] = useState(initialData?.crowdsec ?? false);
  const [distAddr, setDistAddr] = useState(initialData?.distAddr || '');
  const [distPort, setDistPort] = useState<number | ''>(initialData?.distPort || '');
  // 宛先を複数にしたとき（rproxy の targets）。空なら単一の宛先（distAddr / distPort）
  const [targetRows, setTargetRows] = useState<TargetRow[]>(toRows(initialData?.targets ?? []));
  const [balance, setBalance] = useState<Balance>(initialData?.balance ?? DEFAULT_BALANCE);
  const [healthCheck, setHealthCheck] = useState<HealthCheckRow>(toHealthCheckRow(initialData?.healthCheck ?? null));
  const multi = targetRows.length > 0;
  const [sourceIp, setSourceIp] = useState<SourceIp>(initialData?.sourceIp || 'proxy');
  const [udpIdleSecs, setUdpIdleSecs] = useState<number | ''>(initialData?.udpIdleSecs || DEFAULT_UDP_IDLE_SECS);
  const [tlsMode, setTlsMode] = useState<TlsMode>(tls.mode);
  const [routes, setRoutes] = useState<RouteRow[]>((tls.routes ?? []).map(routeRow));
  // ACME の証明書の行は、名前の欄の文字（domainsText）も持つ
  const [certificates, setCertificates] = useState<CertRow[]>((tls.certificates ?? []).map(certRow));
  const [clientAuthMode, setClientAuthMode] = useState<ClientAuthMode>(tls.client_auth?.mode ?? 'none');
  const [clientAuthCa, setClientAuthCa] = useState(tls.client_auth?.ca_file ?? '');
  const [clientAuthChain, setClientAuthChain] = useState(tls.client_auth?.chain_file ?? '');
  const [alpnText, setAlpnText] = useState((tls.alpn ?? []).join(', '));
  const [upstreamTls, setUpstreamTls] = useState(tls.upstream?.tls ?? false);
  const [upstreamForm, setUpstreamForm] = useState<UpstreamForm>(() => toUpstreamForm(tls.upstream));
  const [unmatched, setUnmatched] = useState<TlsUnmatched>(tls.unmatched ?? 'default');
  // TLS のオプション（v0.3。features.tls_options）。rproxy が対応していなければ編集させず、終端のままならそのまま送る
  const tlsOptions = tls.options;
  const [minVersion, setMinVersion] = useState<'' | '1.2' | '1.3'>(tls.options?.min_version ?? '');
  const [cipherSuites, setCipherSuites] = useState<string[]>(tls.options?.cipher_suites ?? []);
  // DTLS の実装（udp の terminate。rproxy-api v0.5.0 の tls.dtls_engine）。'' は既定（書かない）
  const [dtlsEngine, setDtlsEngine] = useState<string>(tls.dtls_engine ?? '');
  // 転送先への DTLS の実装（udp の terminate で再暗号化するとき。rproxy-api v0.5.2 の tls.upstream.dtls_engine）。'' は既定（書かない）
  const [dtlsUpstreamEngine, setDtlsUpstreamEngine] = useState<string>(tls.upstream?.dtls_engine ?? '');
  // 1 行に 1 件
  const [allowFromText, setAllowFromText] = useState((initialData?.allowFrom ?? []).join('\n'));
  const [starttls, setStarttls] = useState<StartTls | ''>(initialData?.starttls ?? '');
  const [starttlsRequired, setStarttlsRequired] = useState(initialData?.starttlsRequired ?? true);
  // v0.4 の項目（「制限・GeoIP」タブ）。編集を始めたときの値は、rproxy が使えない項目をそのまま残すのに使う
  const initialV04 = useMemo(() => v04Of(initialData ?? {}), [initialData]);
  const [v04Form, setV04Form] = useState(() => toV04Form(initialV04));
  // PROXY protocol の受け取り（「詳細」タブ。rproxy-api v0.4.13 の proxy_protocol）
  const [ppForm, setPpForm] = useState<ProxyProtocolForm>(() => toProxyProtocolForm(initialV04.proxyProtocol));
  // tcp の中継の時間切れ（「詳細」タブ。rproxy-api v0.4.20 の idle_timeout・half_close_timeout）
  const [rtForm, setRtForm] = useState<RelayTimeoutForm>(() => toRelayTimeoutForm(initialV04));
  // tcp の宛先への接続の時間（「詳細」タブ。rproxy-api v0.4.3 の connect_timeout。空欄は rproxy の既定）
  const [ctForm, setCtForm] = useState<string>(() => initialV04.connectTimeout ?? '');
  // 変更前の差分（dry_run）の結果
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [planError, setPlanError] = useState('');
  const [planning, setPlanning] = useState(false);
  const [caps, setCaps] = useState<Caps>(FALLBACK_CAPS);
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const editMode = initialData ? true : false;
  // ルールを置くノード／グループ（#98）。ノードが 2 つ以上のときだけ選ぶ（1 つなら今と同じ見た目）
  const nodesInfo = useNodes();
  const manyNodes = multiNode(nodesInfo);
  const [targetChoice, setTargetChoice] = useState(initialData?.target ?? '');
  const chosenTarget = targetChoice || (nodesInfo?.configured ? nodesInfo.defaultTarget ?? '' : '');
  // 対応機能・インターフェースは、選んだノード（グループなら先頭のノード）に聞く
  const probeQuery = nodesInfo?.configured && chosenTarget ? `?target=${encodeURIComponent(chosenTarget)}` : '';
  // 待ち受けアドレス：rproxy のホストのインターフェースから選ぶか、手入力（カスタム）
  const [interfaces, setInterfaces] = useState<InterfacesInfo | null>(null);
  const [interfacesError, setInterfacesError] = useState('');
  const [addrCustom, setAddrCustom] = useState(false);
  const addrOptions = listenOptions(interfaces);

  const [errors, setErrors] = useState<FieldErrors>(EMPTY_ERRORS);
  const [activeTab, setActiveTab] = useState<TabId>('basic');

  // 編集画面でも TLS は変更できるので、対応機能はどちらでも取得する
  useEffect(() => {
    const getCapabilities = async () => {
      try {
        const res = await fetch(`/api/forward/capabilities${probeQuery}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.statusText);
        setCaps({
          sourceIps: Array.isArray(data.source_ip) && data.source_ip.length > 0 ? data.source_ip : ['proxy'],
          tlsModes: Array.isArray(data.tls_modes) && data.tls_modes.length > 0 ? data.tls_modes : ['passthrough'],
          dtls: data.dtls === true,
          starttls: Array.isArray(data.starttls) ? data.starttls : [],
          maxRangePorts: typeof data.max_range_ports === 'number' ? data.max_range_ports : DEFAULT_MAX_RANGE_PORTS,
          transparent: typeof data.transparent === 'boolean' ? data.transparent : null,
          // 古い rproxy は transparent_ipv6 を返さない（IPv4 だけ）
          transparentIpv6: typeof data.transparent_ipv6 === 'boolean' ? data.transparent_ipv6 : false,
          version: typeof data.version === 'string' ? data.version : null,
          features: typeof data.features === 'object' && data.features !== null ? {
            http: data.features.http === true,
            http3: data.features.http3 === true,
            middlewares: Array.isArray(data.features.middlewares) ? data.features.middlewares : [],
            tlsOptions: data.features.tls_options === true,
            acme: data.features.acme === true,
            services: Array.isArray(data.features.services) ? data.features.services : null,
            httpOptions: Array.isArray(data.features.http_options) ? data.features.http_options : [],
            tlsRouteTargets: data.features.tls_route_targets === true,
            routeSourceIp: data.features.route_source_ip === true,
            routeUpstream: data.features.tls_route_upstream === true,
            v04: Object.fromEntries(V04_KEYS.map((k) => [k, data.features[V04_FEATURE[k]] === true])) as Record<V04Key, boolean>,
            dryRun: data.features.dry_run === true,
            certStore: data.features.cert_store === true,
            targetMaxConnections: data.features.target_max_connections === true,
            httpStreamLimits: data.features.http_stream_limits === true,
            connectTimeout: data.features.connect_timeout === true,
            dtlsEngine: dtlsEngineCaps(data.features),
            dtlsUpstreamEngine: dtlsUpstreamEngineCaps(data.features),
            placementRestore: typeof data.placement === 'object' && data.placement !== null ? {
              ok: data.placement.db_connect_timeout === true,
              lacking: Array.isArray(data.placement.lacking) ? data.placement.lacking : [],
              unreachable: Array.isArray(data.placement.unreachable) ? data.placement.unreachable : [],
            } : null,
          } : null,
        });
      } catch (err) {
        setCapabilitiesError(`rproxy の対応機能を取得できませんでした（既定の動作だけを選べます）: ${err instanceof Error ? err.message : err}`);
      }
    };
    getCapabilities();
  }, [probeQuery]);

  // ACME の resolver の一覧（rproxy が features.acme を返すときだけ聞く。名前と許可する名前だけで、秘密は含まない）
  const acmeFeature = caps.features?.acme === true;
  const [acmeInfo, setAcmeInfo] = useState<AcmeInfo | null>(null);
  const [acmeInfoError, setAcmeInfoError] = useState('');
  useEffect(() => {
    if (!acmeFeature) return;
    const getAcme = async () => {
      try {
        const res = await fetch(`/api/forward/acme${probeQuery}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.statusText);
        setAcmeInfo(data as AcmeInfo);
        setAcmeInfoError('');
      } catch (err) {
        setAcmeInfoError(`rproxy の ACME の設定を取得できませんでした（ACME の証明書は rproxy が保存するときに確かめます）: ${err instanceof Error ? err.message : err}`);
      }
    };
    getAcme();
  }, [acmeFeature, probeQuery]);
  // 登録済みの証明書の一覧（rproxy が features.cert_store を返すときだけ聞く。名前・名前の一覧・期限だけ）
  const certStoreFeature = caps.features?.certStore === true;
  const [storedCerts, setStoredCerts] = useState<StoredCert[] | null>(null);
  const [storedCertsError, setStoredCertsError] = useState('');
  useEffect(() => {
    if (!certStoreFeature) return;
    const getCerts = async () => {
      try {
        const res = await fetch(`/api/forward/certs${probeQuery}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.statusText);
        setStoredCerts(Array.isArray(data.certs) ? data.certs : []);
        // 見るだけのノード（#203）では、トークンの scope を変える勧めを出さない
        setStoredCertsError(data.available === false
          ? (data.readonly === true ? READONLY_NOT_PERMITTED_MESSAGE : '登録済みの証明書の一覧を rproxy から読めません（UI のトークンに certs:read がない・古い rproxy）。名前を直接入力してください。')
          : '');
      } catch (err) {
        setStoredCertsError(`登録済みの証明書の一覧を取得できませんでした（名前を直接入力してください）: ${err instanceof Error ? err.message : err}`);
      }
    };
    getCerts();
  }, [certStoreFeature, probeQuery]);

  // ACME の証明書を編集できる：tcp で、rproxy が ACME に対応し、設定ファイルに global.acme がある
  // （一覧を取れなかったときも、rproxy が保存するときに確かめるので編集はさせる）
  const acmeEditable = protocol === 'tcp' && acmeFeature && (acmeInfo?.configured === true || (acmeInfo === null && acmeInfoError !== ''));
  const acmeInfoForCheck: AcmeInfo = acmeInfo ?? { configured: false, resolvers: [], accounts: [], dnsProviders: [], certificates: [], rateLimit: null, helper: false };

  useEffect(() => {
    if (editMode) return;
    const getInterfaces = async () => {
      try {
        const res = await fetch(`/api/forward/interfaces${probeQuery}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.statusText);
        setInterfaces({
          interfaces: Array.isArray(data.interfaces) ? data.interfaces : [],
          reserved: Array.isArray(data.reserved) ? data.reserved : [],
        });
      } catch (err) {
        setInterfacesError(`インターフェースの一覧を取得できませんでした（手入力してください）: ${err instanceof Error ? err.message : err}`);
        setAddrCustom(true);
      }
    };
    getInterfaces();
  }, [editMode, probeQuery]);

  // HTTP/3（http.http3）の L7 のルールと同じアドレス・ポートの UDP は併用できないので、ほかのルールを読んで警告する
  const [otherRules, setOtherRules] = useState<ForwardRules[]>([]);
  useEffect(() => {
    const getRules = async () => {
      try {
        const res = await fetch('/api/forward/dashboard');
        if (!res.ok) return;
        const data = await res.json();
        setOtherRules(Array.isArray(data.rules) ? data.rules : []);
      } catch {
        // 読めなければ警告を出さないだけ
      }
    };
    getRules();
  }, []);
  const http3Conflicts = useMemo(() => {
    if (srcPort === '') return [];
    return http3PortConflicts(otherRules, {
      protocol: protocol,
      srcAddr: srcAddr,
      srcPort: Number(srcPort),
      srcPortEnd: srcPortEnd === '' ? null : Number(srcPortEnd),
      extraListenAddrs: extraAddrs.map((a) => a.trim()).filter((a) => a !== ''),
      http: l7 ? { http3: httpRules.http3 === true } : null,
    }, initialData ? { protocol: initialData.protocol, addr: initialData.srcAddr, port: initialData.srcPort } : null);
  }, [otherRules, protocol, srcAddr, srcPort, srcPortEnd, extraAddrs, l7, httpRules.http3, initialData]);

  // プロファイルなどで一覧にないアドレスが入ったら手入力に切り替える（描画中に直す。エフェクトで直すと 1 回余分に描画される）
  if (!addrCustom && interfaces && srcAddr !== '' && !listenOptions(interfaces).some((o) => o.value === srcAddr)) {
    setAddrCustom(true);
  }

  const sourceIpHint = transparentHint({
    sourceIp, transparentAvailable: caps.transparent, ipv6Available: caps.transparentIpv6, listenIsIPv6: isIPv6(srcAddr),
  }) ?? proxyProtocolHint(sourceIp);

  const clashAt = (addr: string) => reservedClash(interfaces?.reserved ?? [], protocol as 'tcp' | 'udp', addr,
    srcPort === '' ? '' : Number(srcPort), srcPortEnd === '' || srcPortEnd === null ? null : Number(srcPortEnd));
  const clash = clashAt(srcAddr);
  // 追加の待ち受けアドレスで rproxy の予約と重なるもの
  const extraClash = extraAddrs.map((a) => (a.trim() === '' ? null : clashAt(a.trim()))).find((c) => c !== null) ?? null;

  // proxy_v1 は TCP のみ。IPv6 の待ち受けの transparent は rproxy が IPV6_TRANSPARENT を使えるときだけ
  const availableSourceIps = useMemo(() => caps.sourceIps.filter((s) => {
    if (protocol === 'udp' && TCP_ONLY_SOURCE_IPS.includes(s)) return false;
    if (s === 'transparent' && isIPv6(srcAddr) && caps.transparentIpv6 !== true) return false;
    return true;
  }), [caps.sourceIps, caps.transparentIpv6, protocol, srcAddr]);

  // UDP の sni は rproxy v0.3.8 から（それより前は unsupported で断る）。capabilities では見分けられないので、版で判断する。
  // 版を返さない rproxy（v0.3.18 より前）では分からない（null）ので選ばせて、注意を出す
  const udpSni = udpSniSupport(caps.version);
  // UDP の sni は DTLS・QUIC のサーバ名での振り分け（rproxy v0.3.8 から）。UDP の terminate は DTLS（rproxy が対応しているときだけ）。
  // 編集中のルールのモードは常に選べる
  const availableTlsModes = useMemo(() => {
    const modes = caps.tlsModes.filter((m) => {
      if (protocol === 'udp' && m === 'terminate' && !caps.dtls) return false;
      if (protocol === 'udp' && m === 'sni' && udpSni === false) return false;
      return true;
    });
    const current = initialData?.tls.mode;
    if (current && !modes.includes(current)) modes.push(current);
    if (!modes.includes('passthrough')) modes.unshift('passthrough');
    return modes;
  }, [caps.tlsModes, caps.dtls, protocol, initialData, udpSni]);

  const availableStartTls = useMemo(() => {
    const list = [...caps.starttls];
    if (initialData?.starttls && !list.includes(initialData.starttls)) list.push(initialData.starttls);
    return list;
  }, [caps.starttls, initialData]);

  // 選べなくなった値は既定に戻す（プロトコルやアドレスを変えたとき）
  if (!editMode && !availableSourceIps.includes(sourceIp) && sourceIp !== 'proxy') {
    setSourceIp('proxy');
  }
  if (!availableTlsModes.includes(tlsMode) && tlsMode !== 'passthrough') {
    setTlsMode('passthrough');
  }

  // L7 は tcp の terminate か TLS なし（passthrough を平文の HTTP として扱う）で、単一ポートのとき。
  // rproxy が features.http を返すときだけ選べる（編集中の L7 のルールは常に表示する）
  const l7Available = protocol === 'tcp' && (caps.features?.http === true || (editMode && l7));
  if (l7 && !editMode && protocol !== 'tcp') setL7(false);
  const showStartTls = protocol === 'tcp' && tlsMode === 'terminate' && !l7;
  // TLS のオプションは tcp の終端で、rproxy が features.tls_options を返すときだけ編集できる
  const tlsOptionsEditable = protocol === 'tcp' && tlsMode === 'terminate' && caps.features?.tlsOptions === true;
  // DTLS の実装は udp の terminate で、rproxy が features.dtls_engines を返すときだけ選べる（v0.4 の rproxy には書かない。
  // 編集中のルールに値があれば読み取り専用で残して送る）
  const dtlsEngineInfo = caps.features?.dtlsEngine ?? null;
  const dtlsEngineShown = dtlsEngineApplies(protocol, tlsMode);
  // 転送先への DTLS の実装は udp の terminate で再暗号化するとき、rproxy が features.dtls_upstream_engines を返すときだけ選べる
  // （v0.5.1 以前の rproxy には書かない。編集中のルールに値があれば読み取り専用で残して送る）
  const dtlsUpstreamEngineInfo = caps.features?.dtlsUpstreamEngine ?? null;
  const dtlsUpstreamEngineShown = dtlsUpstreamEngineApplies(protocol, tlsMode, upstreamTls);
  // サーバ名ごとの複数の宛先（rproxy の #234）は features.tls_route_targets のときだけ編集できる（使っていれば読み取り専用で残す）
  const routeTargetsEditable = caps.features?.tlsRouteTargets === true;
  // 宛先ごとの上限（rproxy-api #341）は features.target_max_connections のときだけ編集できる（使っていれば読み取り専用で残す）
  const targetCapsEditable = caps.features?.targetMaxConnections === true;
  // サーバ名ごとの送信元 IP の渡し方は features.route_source_ip のときだけ編集できる（使っていれば読み取り専用で残して送る）
  const routeSourceIpEditable = caps.features?.routeSourceIp === true;
  // サーバ名ごとの転送先への TLS は features.tls_route_upstream のときだけ編集できる（使っていれば読み取り専用で残して送る）
  const routeUpstreamEditable = caps.features?.routeUpstream === true;
  const routeCtx: RouteContext = {
    protocol: protocol, tlsMode: tlsMode, l7: l7, routeSourceIpEditable: routeSourceIpEditable, routeUpstreamEditable: routeUpstreamEditable,
  };
  const routeSourceIpChoices = routeSourceIpChoicesFor(protocol);
  // PROXY protocol の受け取りは tcp で、rproxy が features.proxy_protocol_in を返すときだけ編集できる（使っていれば読み取り専用で残して送る）
  const ppEditable = protocol === 'tcp' && caps.features?.v04.proxy_protocol === true;
  // 中継の時間切れは rproxy が features.tcp_idle_timeout を返すときだけ編集できる（L4 の tcp のルールだけに欄を出す。
  // 返さない rproxy では今の値を読み取り専用で残して送る）
  const rtFeature = caps.features?.v04.idle_timeout === true;
  const rtShown = protocol === 'tcp' && !l7;
  // 宛先への接続の時間（connect_timeout）は rproxy が UI の DB から戻せる（features.db_connect_timeout、v0.4.21）ときだけ編集できる。
  // それより前の rproxy は options に知らないキーのある行を丸ごと戻さないので、今の値を読み取り専用で残して送る（欄は L4 の tcp だけ）
  // グループなら置き場所のすべてのノードが返すときだけ（/api/forward/capabilities の placement。1 台でも戻せない・聞けなければ読み取り専用）
  const ctPlacement = caps.features?.placementRestore ?? null;
  const ctNodeOk = caps.features?.v04.connect_timeout === true;
  const ctEditable = ctNodeOk && (ctPlacement === null || ctPlacement.ok);
  // rproxy は connect_timeout を使えるが、UI の DB からは戻せない（v0.4.21 より前、またはグループのほかのノード）
  const ctApiOnly = !ctEditable && caps.features?.connectTimeout === true;
  const ctBlockingNodes = ctNodeOk && ctPlacement ? [...ctPlacement.lacking, ...ctPlacement.unreachable] : [];
  // unmatched は tcp の sni / terminate で、サーバ名ごとの転送先があるときだけ選べる
  // L7 のルールでは使えない（一致しない名前は L7 の「一致しないとき」で扱う）
  const showUnmatched = ((protocol === 'tcp' && (tlsMode === 'sni' || tlsMode === 'terminate')) || (protocol === 'udp' && tlsMode === 'sni'))
    && routes.length > 0 && !l7;
  const profile = PROFILES.find((p) => p.id === profileId);

  const applyProfile = (id: string) => {
    setProfileId(id);
    const p = PROFILES.find((x) => x.id === id);
    if (!p) return;
    setProtocol(p.protocol);
    setSrcPort(p.srcPort);
    setSrcPortEnd(p.srcPortEnd ?? '');
    setDistPort(p.distPort);
    setTargetRows([]);
    setSourceIp(p.sourceIp ?? 'proxy');
    setUdpIdleSecs(p.udpIdleSecs ?? DEFAULT_UDP_IDLE_SECS);
    setTlsMode(p.tlsMode);
    setStarttls(p.starttls ?? '');
    setStarttlsRequired(p.starttlsRequired ?? true);
    setL7(p.l7 !== undefined);
    if (p.l7 === 'proxy') setHttpRules(emptyHttp());
    if (p.l7 === 'redirect') setHttpRules(redirectHttp());
  };

  const validateSrcAddress = (address: string): string => {
    if (isIPv4(address) || isIPv6(address)) {
      return '';
    }
    return 'IP アドレスを指定してください。';
  };

  const validateDistAddress = (address: string): string => {
    if (isIPv4(address) || isIPv6(address) || domainPattern.test(address)) {
      return '';
    }
    return '無効なアドレス形式です。';
  };

  const validatePort = (port: number | ''): string => {
    if (port !== '' && Number.isInteger(port) && port >= 1 && port <= 65535) {
      return '';
    }
    return 'ポート番号は1から65535の範囲で指定してください。';
  };

  const validateUdpIdleSecs = (secs: number | ''): string => {
    if (protocol !== 'udp' || (secs !== '' && Number.isInteger(secs) && secs >= 1 && secs <= 86400)) {
      return '';
    }
    return '1から86400秒の範囲で指定してください。';
  };

  // 範囲の終わりが空なら単一ポート
  const rangeEnd = (): number | null => (srcPortEnd === '' || srcPortEnd === srcPort ? null : Number(srcPortEnd));

  const validateRange = (): string => {
    if (editMode || srcPortEnd === '') return '';
    const portError = validatePort(srcPortEnd);
    if (portError) return portError;
    if (validatePort(srcPort) || validatePort(distPort)) return '';
    try {
      portCount(Number(srcPort), rangeEnd(), Number(distPort), caps.maxRangePorts);
      return '';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };

  // 選んでいるモードで使う項目だけを組み立てる（隠れている欄の値は送らない）
  const buildTls = (): unknown => {
    const spec: Record<string, unknown> = { mode: tlsMode };
    if (tlsMode === 'sni' || tlsMode === 'terminate') {
      spec.routes = routes.map((r) => buildRouteSpec(r, routeCtx));
      if (showUnmatched) spec.unmatched = unmatched;
    }
    if (tlsMode === 'terminate') {
      // ACME の証明書は、編集できないとき（古い rproxy・global.acme がない）はそのまま送る
      spec.certificates = certificates.map((c) => (c.cert !== undefined
        ? { cert: c.cert }
        : c.acme !== undefined
          ? { acme: c.acme, domains: acmeEditable ? splitAcmeDomains(c.domainsText ?? '') : c.domains ?? [] }
          : { cert_file: c.cert_file ?? '', chain_file: c.chain_file ?? '', key_file: c.key_file ?? '' }));
      if (tlsOptionsEditable) {
        spec.options = {
          ...(minVersion !== '' ? { min_version: minVersion } : {}),
          ...(cipherSuites.length > 0 ? { cipher_suites: cipherSuites } : {}),
        };
      } else if (tlsOptions) {
        spec.options = tlsOptions;
      }
      const engine = dtlsEngineValue(dtlsEngine, { protocol: protocol, tlsMode: tlsMode, editable: dtlsEngineInfo !== null, initial: tls.dtls_engine });
      if (engine !== undefined) spec.dtls_engine = engine;
      // none のときは CA も中間 CA も送らない（欄は隠れている）
      spec.client_auth = clientAuthMode === 'none'
        ? { mode: 'none' }
        : { mode: clientAuthMode, ca_file: clientAuthCa, chain_file: clientAuthChain };
      if (protocol === 'tcp') {
        spec.alpn = alpnText.split(',').map((a) => a.trim()).filter((a) => a !== '');
      }
      // L7 のルールは tls を付けずに欄の値だけ（#187）。L4 は「再暗号化する」のときだけ
      const upstream = ruleUpstreamSpec(l7, upstreamTls, upstreamForm);
      if (upstream !== undefined) {
        const upstreamEngine = dtlsUpstreamEngineValue(dtlsUpstreamEngine, {
          protocol: protocol, tlsMode: tlsMode, upstreamTls: upstreamTls, editable: dtlsUpstreamEngineInfo !== null, initial: tls.upstream?.dtls_engine,
        });
        if (upstreamEngine !== undefined) upstream.dtls_engine = upstreamEngine;
        spec.upstream = upstream;
      }
    }
    return spec;
  };

  // 入力を確かめてルールを組み立てる。誤りがあればタブに印を付けて null
  const buildRule = (): ForwardRule | null => {
    const newErrors: FieldErrors = {
      node: manyNodes && !editMode && chosenTarget === '' ? 'ルールを置くノードかグループを選んでください。' : '',
      extraListenAddrs: (() => {
        try {
          normalizeExtraListenAddrs(extraAddrs.map((a) => a.trim()).filter((a) => a !== ''), srcAddr);
          return '';
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      })(),
      srcAddr: validateSrcAddress(srcAddr) ||
        (clash ? `rproxy の${clash.purpose === 'control API' ? '制御 API' : clash.purpose}（${clash.addr}:${clash.port}）と重なります。別のアドレスかポートを選んでください。` : ''),
      srcPort: validatePort(srcPort),
      srcPortEnd: validateRange(),
      distAddr: l7 || multi ? '' : validateDistAddress(distAddr),
      distPort: l7 || multi ? '' : validatePort(distPort),
      targets: '',
      sourceIp: editMode || availableSourceIps.includes(sourceIp) ? '' : 'この送信元 IP の扱いは選択できません。',
      udpIdleSecs: validateUdpIdleSecs(udpIdleSecs),
      allowFrom: '',
      tls: '',
      http: '',
      v04: '',
      proxyProtocol: '',
      relayTimeouts: '',
      connectTimeout: '',
    };

    if (l7) {
      const problems = validateHttp(httpRules, caps.features?.middlewares);
      if (tlsMode === 'sni') problems.unshift('L7（HTTP）は TLS のモードが terminate か passthrough（平文の HTTP）のときだけ使えます（TLS タブ）。');
      if (!editMode && rangeEnd() !== null) problems.unshift('L7（HTTP）のルールはポート範囲にできません（基本タブ）。');
      if (sourceIp === 'proxy_v1' || sourceIp === 'proxy_v2') problems.unshift('L7（HTTP）のルールでは PROXY ヘッダ（proxy_v1 / proxy_v2）を使えません（詳細タブ）。');
      newErrors.http = problems.join('\n');
    }

    const allowFrom = checkAllowFrom(splitAllowFromText(allowFromText));
    if (!allowFrom.ok) newErrors.allowFrom = allowFrom.error;

    const end = editMode ? initialData?.srcPortEnd ?? null : rangeEnd();
    let balancing: Balancing = NO_BALANCING;
    if (multi && !l7) {
      try {
        const count = newErrors.srcPortEnd || newErrors.srcPort ? 1 : portCount(Number(srcPort), end, 0);
        balancing = buildBalancing(targetRows, balance, healthCheck, protocol, count);
      } catch (err) {
        newErrors.targets = err instanceof Error ? err.message : String(err);
      }
    }
    const starttlsValue = showStartTls && starttls !== '' ? starttls : null;
    let tlsSpec: TlsSpec = { mode: 'passthrough' };
    try {
      // ACME の証明書の resolver と名前を、rproxy の resolver の challenge と allowed_names で先に確かめる
      if (tlsMode === 'terminate' && acmeEditable) {
        certificates.forEach((c, i) => {
          if (c.acme === undefined) return;
          const problem = acmeRowProblem(acmeInfoForCheck, { acme: c.acme, domainsText: c.domainsText ?? '' });
          if (problem) throw new Error(`証明書 ${i + 1}（ACME）: ${problem}`);
        });
      }
      if (tlsMode === 'terminate') {
        certificates.forEach((c, i) => {
          if (c.cert !== undefined && c.cert.trim() === '') throw new Error(`証明書 ${i + 1}: 登録済みの証明書を選んでください。`);
        });
      }
      tlsSpec = normalizeTls(buildTls());
      const count = newErrors.srcPortEnd || newErrors.srcPort || newErrors.distPort || l7
        ? 1 : portCount(Number(srcPort), end, multi ? 0 : Number(distPort));
      checkTls(protocol, tlsSpec, starttlsValue, count, l7);
    } catch (err) {
      newErrors.tls = err instanceof Error ? err.message : String(err);
    }

    // v0.4 の項目：rproxy が使える項目だけを欄から作り、使えない項目は編集を始めたときの値を残す
    const v04Editable = caps.features?.v04 ?? NO_V04;
    let v04 = { ...initialV04 };
    try {
      v04 = buildV04(v04Form, protocol, l7, v04Editable, initialV04);
    } catch (err) {
      newErrors.v04 = err instanceof Error ? err.message : String(err);
    }
    // PROXY protocol の受け取り（「詳細」タブ）：編集できなければ編集を始めたときの値を残す
    try {
      const pp = buildProxyProtocol(ppForm, protocol, ppEditable, initialV04.proxyProtocol);
      if (pp) v04 = { ...v04, proxyProtocol: pp };
      else delete v04.proxyProtocol;
    } catch (err) {
      newErrors.proxyProtocol = err instanceof Error ? err.message : String(err);
    }
    // 中継の時間切れ（「詳細」タブ）：編集できなければ編集を始めたときの値を残す
    try {
      const { idleTimeout: _i, halfCloseTimeout: _h, ...rest } = v04;
      void _i; void _h;
      v04 = { ...rest, ...buildRelayTimeouts(rtForm, protocol, l7, rtFeature, initialV04) };
    } catch (err) {
      newErrors.relayTimeouts = err instanceof Error ? err.message : String(err);
    }
    // 宛先への接続の時間（「詳細」タブ）：編集できなければ編集を始めたときの値を残す
    try {
      const { connectTimeout: _c, ...rest } = v04;
      void _c;
      v04 = { ...rest, ...buildConnectTimeout(ctForm, protocol, l7, ctEditable, initialV04) };
    } catch (err) {
      newErrors.connectTimeout = err instanceof Error ? err.message : String(err);
    }

    if (Object.values(newErrors).some((e) => e !== '')) {
      setErrors(newErrors);
      // エラーのある最初のタブを開く
      const first = TAB_IDS.find((t) => errorCount(newErrors, t) > 0);
      if (first) setActiveTab(first);
      return null;
    }
    setErrors(EMPTY_ERRORS);

    const rule: ForwardRule = {
      protocol: protocol,
      srcAddr: srcAddr,
      srcPort: Number(srcPort),
      srcPortEnd: end,
      distAddr: l7 || multi ? '' : distAddr,
      distPort: l7 || multi ? 0 : Number(distPort),
      sourceIp: sourceIp,
      udpIdleSecs: protocol === 'udp' ? Number(udpIdleSecs) : DEFAULT_UDP_IDLE_SECS,
      tls: tlsSpec,
      starttls: starttlsValue,
      starttlsRequired: normalizeStartTlsRequired(starttlsRequired, starttlsValue),
      allowFrom: allowFrom.ok ? allowFrom.value : [],
      http: l7 ? cleanHttp(httpRules) : null,
      crowdsec: crowdsec,
      ...(l7 ? NO_BALANCING : balancing),
      extraListenAddrs: normalizeExtraListenAddrs(extraAddrs.map((a) => a.trim()).filter((a) => a !== ''), srcAddr),
      // ノードを設定しているときだけ送る（RPROXY_UI_NODES がなければ API は使わない）
      ...(nodesInfo?.configured && chosenTarget ? { target: chosenTarget } : {}),
      ...v04,
    };
    // 編集できる v0.4 の項目で空にしたものは null で送る（変更の API は送られていない項目を今のまま保つので、外すことを伝える）
    const editableNow: Record<V04Key, boolean> = { ...v04Editable, proxy_protocol: ppEditable, idle_timeout: rtFeature && rtShown, half_close_timeout: rtFeature && rtShown,
      connect_timeout: ctEditable && rtShown,
    };
    const clears = Object.fromEntries(V04_KEYS
      .filter((k) => editableNow[k] && !rule[V04_FIELD[k]])
      .map((k) => [V04_FIELD[k], null]));
    return { ...rule, ...clears } as ForwardRule;
  };

  const handleSubmit = () => {
    const rule = buildRule();
    if (rule) void onSubmit(rule);
  };

  // 保存する前に、rproxy で何が変わるかを聞く（何も変えない）
  const handlePlan = async () => {
    if (!onPlan) return;
    const rule = buildRule();
    if (!rule) return;
    setPlanning(true);
    setPlanError('');
    try {
      setPlan(await onPlan(rule));
    } catch (err) {
      setPlan(null);
      setPlanError(`差分を取得できませんでした: ${err instanceof Error ? err.message : err}`);
    } finally {
      setPlanning(false);
    }
  };

  const toNumber = (value: string): number | '' => (value === '' ? '' : Number(value));

  const updateRoute = (index: number, patch: Partial<RouteRow>) =>
    setRoutes(routes.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const updateCertificate = (index: number, patch: Partial<CertRow>) =>
    setCertificates(certificates.map((c, i) => (i === index ? { ...c, ...patch } : c)));

  const tabLabel = (tab: TabId): string => {
    switch (tab) {
      case 'basic': return '基本';
      case 'http': return 'L7 (HTTP)';
      case 'tls': return protocol === 'udp' ? 'DTLS' : 'TLS / DTLS';
      case 'mail': return 'メール (STARTTLS)';
      case 'limits': return '制限・GeoIP';
      case 'advanced': return '詳細';
    }
  };
  const tabDisabled = (tab: TabId): boolean => (tab === 'mail' && !showStartTls) || (tab === 'http' && !l7);

  // 矢印キー / Home / End でタブを移る（WAI-ARIA の Tabs パターン）
  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const index = TAB_IDS.indexOf(activeTab);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (index + 1) % TAB_IDS.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + TAB_IDS.length) % TAB_IDS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TAB_IDS.length - 1;
    if (next === null) return;
    e.preventDefault();
    const tab = TAB_IDS[next];
    setActiveTab(tab);
    document.getElementById(`rule-tab-${tab}`)?.focus();
  };

  const tabClass = (tab: TabId): string => {
    const base = 'shrink-0 whitespace-nowrap px-3 py-2 max-lg:min-h-11 text-sm border-b-2 focus:outline-hidden focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-blue-500';
    if (tab === activeTab) return `${base} border-blue-600 text-blue-700 font-semibold bg-white`;
    if (tabDisabled(tab)) return `${base} border-transparent text-gray-400`;
    return `${base} border-transparent text-gray-700 hover:text-gray-900`;
  };

  const panelProps = (tab: TabId) => ({
    role: 'tabpanel',
    id: `rule-panel-${tab}`,
    'aria-labelledby': `rule-tab-${tab}`,
    hidden: activeTab !== tab,
    tabIndex: 0,
    className: 'pt-4 focus:outline-hidden',
  });

  const labelClass = 'block text-sm font-medium text-gray-800 mb-1';
  const helpClass = 'mt-1 text-xs text-gray-600';
  const errorClass = 'text-red-700 text-xs mt-1';

  return (
    <form
      noValidate
      aria-label={editMode ? 'ルールの変更' : 'ルールの追加'}
      onSubmit={(e) => {
        e.preventDefault();
        if (!submitting) handleSubmit();
      }}
      className="card p-4 md:p-6"
    >
      <div role="tablist" aria-label="ルールの設定" className="flex overflow-x-auto lg:flex-wrap shadow-[inset_0_-1px_0_#d1d5db]">
        {TAB_IDS.map((tab) => {
          const count = errorCount(errors, tab);
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`rule-tab-${tab}`}
              aria-selected={activeTab === tab}
              aria-controls={`rule-panel-${tab}`}
              aria-disabled={tabDisabled(tab) || undefined}
              tabIndex={activeTab === tab ? 0 : -1}
              onClick={() => setActiveTab(tab)}
              onKeyDown={handleTabKeyDown}
              className={tabClass(tab)}
            >
              {tabLabel(tab)}
              {count > 0 && (
                <span className="ml-1 inline-block rounded-full bg-red-600 text-white text-xs leading-4 px-1.5" aria-label={`エラー ${count} 件`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div {...panelProps('basic')}>
        {restricted && <p className="mb-3 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-sm px-2 py-1" data-testid="user-targets-note">{USER_TARGETS_NOTE}</p>}
        {manyNodes && nodesInfo && (
          <div className="mb-4">
            <label htmlFor="rule-target" className={labelClass}>ノード／グループ:</label>
            {editMode ?
              <input id="rule-target" type="text" value={chosenTarget} className={inputClass} readOnly /> :
              <select id="rule-target" className={inputClass} value={chosenTarget} onChange={(e) => setTargetChoice(e.target.value)}>
                {chosenTarget === '' && <option value="">選んでください</option>}
                {targetChoices(nodesInfo).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            }
            <p className={helpClass}>
              {editMode
                ? '置き場所は変えられません（別のノードに置くときは作り直してください）。'
                : 'グループを選ぶと、そのすべてのノードに同じルールを送ります（1 台でも失敗したら、ほかのノードも元に戻します）。'}
            </p>
            {errors.node && <p className={errorClass}>{errors.node}</p>}
          </div>
        )}
        {!editMode && (
          <div className="mb-4">
            <label htmlFor="rule-profile" className={labelClass}>プロファイル:</label>
            <select id="rule-profile" className={inputClass} value={profileId} onChange={(e) => applyProfile(e.target.value)}>
              <option value="">カスタム（手動で入力）</option>
              {PROFILES.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
            {profile && (
              <p className="mt-1 text-xs text-gray-800 bg-yellow-50 border border-yellow-300 rounded-sm px-2 py-1">
                {profile.description}
                <br />
                アドレスと証明書のパスは環境に合わせて入力してください（ほかのタブの項目も設定されます）。
              </p>
            )}
          </div>
        )}
        <div className="mb-4">
          <label htmlFor="rule-protocol" className={labelClass}>プロトコル:</label>
          {editMode ?
            <input id="rule-protocol" type='text' value={protocol} className={inputClass} readOnly /> :
            <select
              id="rule-protocol"
              className={inputClass}
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as Protocol)}
            >
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
            </select>
          }
        </div>
        <div className="mb-4">
          <label htmlFor="rule-src-addr" className={labelClass}>待ち受けアドレス:</label>
          {editMode ?
            <input id="rule-src-addr" type='text' value={srcAddr} className={inputClass} readOnly /> :
            <>
              {!addrCustom && (
                <select
                  id="rule-src-addr"
                  value={addrOptions.some((o) => o.value === srcAddr) ? srcAddr : ''}
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setAddrCustom(true);
                    } else {
                      setSrcAddr(e.target.value);
                    }
                  }}
                  className={inputClass}
                  aria-invalid={errors.srcAddr !== '' || undefined}
                >
                  <option value="" disabled>選択してください</option>
                  {addrOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  <option value="__custom__">手入力（カスタム）…</option>
                </select>
              )}
              {addrCustom && (
                <div className="flex gap-2">
                  <input
                    id="rule-src-addr"
                    type="text"
                    value={srcAddr}
                    onChange={(e) => setSrcAddr(e.target.value.trim())}
                    className={inputClass}
                    placeholder="例: 192.168.1.10、0.0.0.0、::"
                    aria-invalid={errors.srcAddr !== '' || undefined}
                  />
                  {interfaces && (
                    <button type="button" className="shrink-0 text-sm text-blue-700 underline max-lg:min-h-11" onClick={() => setAddrCustom(false)}>
                      一覧から選ぶ
                    </button>
                  )}
                </div>
              )}
              {interfacesError && <p className="text-yellow-800 text-xs mt-1">{interfacesError}</p>}
              {clash && !errors.srcAddr && (
                <p className="text-yellow-800 text-xs mt-1">
                  rproxy の制御 API（{clash.addr}:{clash.port}）と重なります。別のアドレスかポートを選んでください。
                </p>
              )}
            </>
          }
          {errors.srcAddr && <p className={errorClass}>{errors.srcAddr}</p>}
        </div>
        <fieldset className="mb-4">
          <legend className={labelClass}>追加の待ち受けアドレス（任意）:</legend>
          <p className={helpClass} id="rule-extra-listen-help">
            同じポートで、ほかのアドレスでも待ち受けます（例: 代表の IPv4 と GUA の IPv6、または 0.0.0.0 と ::）。統計とログは 1 つのルールにまとめます。
            最大 {MAX_EXTRA_LISTEN_ADDRS} 件。
          </p>
          <datalist id="rule-listen-candidates">
            {addrOptions.filter((o) => o.value !== srcAddr).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </datalist>
          {extraAddrs.map((a, i) => (
            <div key={i} className="flex items-center gap-1 mb-1" data-testid="extra-listen-row">
              <input
                type="text"
                list="rule-listen-candidates"
                value={a}
                onChange={(e) => setExtraAddrs(extraAddrs.map((x, j) => (j === i ? e.target.value : x)))}
                className={inputClass}
                placeholder="例: 2001:db8::5、::"
                aria-label={`追加の待ち受けアドレス ${i + 1}`}
                aria-describedby="rule-extra-listen-help"
                aria-invalid={errors.extraListenAddrs !== '' || undefined}
              />
              <button type="button" onClick={() => setExtraAddrs(extraAddrs.filter((_, j) => j !== i))} className={removeButtonClass}
                aria-label={`追加の待ち受けアドレス ${i + 1} を削除`}>削除</button>
            </div>
          ))}
          {extraAddrs.length < MAX_EXTRA_LISTEN_ADDRS && (
            <button type="button" onClick={() => setExtraAddrs([...extraAddrs, ''])} className={smallButtonClass}>
              ＋ 待ち受けアドレスを追加
            </button>
          )}
          {extraClash && !errors.extraListenAddrs && (
            <p className="text-yellow-800 text-xs mt-1">
              追加の待ち受けアドレスが rproxy の制御 API（{extraClash.addr}:{extraClash.port}）と重なります。別のアドレスかポートを選んでください。
            </p>
          )}
          {errors.extraListenAddrs && <p className={errorClass}>{errors.extraListenAddrs}</p>}
        </fieldset>
        <div className="mb-4 flex flex-col sm:flex-row gap-2">
          <div className="flex-1">
            <label htmlFor="rule-src-port" className={labelClass}>待ち受けポート:</label>
            {editMode ?
              <input id="rule-src-port" type='number' value={srcPort} className={inputClass} readOnly /> :
              <input
                id="rule-src-port"
                type="number"
                value={srcPort}
                onChange={(e) => setSrcPort(toNumber(e.target.value))}
                className={inputClass}
                placeholder="ポート番号（1-65535）"
                min="1"
                max="65535"
                aria-invalid={errors.srcPort !== '' || undefined}
              />
            }
            {errors.srcPort && <p className={errorClass}>{errors.srcPort}</p>}
          </div>
          <div className="flex-1">
            <label htmlFor="rule-src-port-end" className={labelClass}>範囲の終わり（任意）:</label>
            {editMode ?
              <input id="rule-src-port-end" type='text' value={srcPortEnd === '' ? '（単一ポート）' : srcPortEnd} className={inputClass} readOnly /> :
              <input
                id="rule-src-port-end"
                type="number"
                value={srcPortEnd}
                onChange={(e) => setSrcPortEnd(toNumber(e.target.value))}
                className={inputClass}
                placeholder="空欄なら単一ポート"
                min="1"
                max="65535"
                aria-invalid={errors.srcPortEnd !== '' || undefined}
              />
            }
            {errors.srcPortEnd && <p className={errorClass}>{errors.srcPortEnd}</p>}
          </div>
        </div>
        {http3Conflicts.length > 0 && (
          <p className="-mt-3 mb-4 text-xs rounded-sm border border-amber-300 bg-amber-50 text-amber-900 px-2 py-1" data-testid="http3-conflict">
            {protocol === 'udp'
              ? `同じアドレス・ポートで HTTP/3（QUIC）を受ける L7 のルールがあります（${joinList(http3Conflicts.map((r) => `${r.protocol} ${hostPort(r.srcAddr, r.srcPort)}`))}）。UDP の同じポートは併用できないので、rproxy に断られます。L7 のルールの HTTP/3 を外すか、別のポートを選んでください。`
              : `同じアドレス・ポートの UDP のルールがあります（${joinList(http3Conflicts.map((r) => `${r.protocol} ${hostPort(r.srcAddr, r.srcPort)}`))}）。HTTP/3（QUIC）は同じポートの UDP を使うので、HTTP/3 を有効にすると rproxy に断られます。`}
          </p>
        )}
        {!editMode && srcPortEnd !== '' && (
          <p className="-mt-3 mb-4 text-xs text-gray-600">
            各ポートを、転送先ポートから順に同じ数だけずらして転送します（最大 {caps.maxRangePorts} ポート）。範囲は作成後に変更できません。
          </p>
        )}
        {l7Available && (
          <div className="mb-4">
            <label htmlFor="rule-l7" className="flex items-center gap-2 text-sm text-gray-900">
              <input
                id="rule-l7"
                type="checkbox"
                checked={l7}
                disabled={editMode}
                onChange={(e) => setL7(e.target.checked)}
              />
              L7（HTTP）で振り分ける（Host・パスなどでリクエストごとに転送先を選ぶ）
            </label>
            <p className={helpClass}>
              {editMode
                ? 'L4 と L7 の切り替えは、ルールを作り直すときだけできます。'
                : 'TLS を終端（HTTPS）するか、TLS なし（平文の HTTP）で使います。ポート範囲・STARTTLS とは組み合わせられません。'}
            </p>
          </div>
        )}
        {l7 ? (
          <p className="mb-4 text-sm text-gray-900 bg-blue-50 border border-blue-300 rounded-sm px-3 py-2" data-testid="http-rule-note">
            このルールは L7（HTTP）のルールです。転送先は「L7 (HTTP)」タブのルートとサービスで決まります。
            <button type="button" className="ml-1 text-blue-700 underline" onClick={() => setActiveTab('http')}>L7 の設定を開く</button>
          </p>
        ) : multi ? (
          <TargetsEditor
            protocol={protocol}
            rows={targetRows}
            onRowsChange={setTargetRows}
            balance={balance}
            onBalanceChange={setBalance}
            healthCheck={healthCheck}
            onHealthCheckChange={setHealthCheck}
            capsEditable={targetCapsEditable}
            range={srcPortEnd !== '' || (initialData?.srcPortEnd ?? null) !== null}
            onSingle={() => {
              // 1 件目を単一の宛先として残す
              const first = targetRows[0];
              if (first) {
                setDistAddr(first.addr);
                setDistPort(first.port);
              }
              setTargetRows([]);
            }}
            error={errors.targets}
          />
        ) : (
          <>
          <div className="mb-4">
            <label htmlFor="rule-dist-addr" className={labelClass}>転送先アドレス:</label>
            <input
              id="rule-dist-addr"
              type="text"
              value={distAddr}
              onChange={(e) => setDistAddr(e.target.value.trim())}
              className={inputClass}
              placeholder="例: 192.168.1.1 または example.com"
              aria-invalid={errors.distAddr !== '' || undefined}
            />
            {errors.distAddr && <p className={errorClass}>{errors.distAddr}</p>}
          </div>
          <div className="mb-4">
            <label htmlFor="rule-dist-port" className={labelClass}>転送先ポート{srcPortEnd !== '' ? '（範囲の先頭）' : ''}:</label>
            <input
              id="rule-dist-port"
              type="number"
              value={distPort}
              onChange={(e) => setDistPort(toNumber(e.target.value))}
              className={inputClass}
              placeholder="ポート番号（1-65535）"
              min="1"
              max="65535"
              aria-invalid={errors.distPort !== '' || undefined}
            />
            {errors.distPort && <p className={errorClass}>{errors.distPort}</p>}
          </div>
          <div className="mb-4">
            <button
              type="button"
              className={smallButtonClass}
              onClick={() => setTargetRows([firstRow(distAddr, distPort), { ...EMPTY_ROW }])}
            >
              宛先を追加
            </button>
            <p className={helpClass}>宛先を複数にすると、ラウンドロビン・最少接続・フェイルオーバーで振り分けられます。</p>
          </div>
          </>
        )}
      </div>

      <div {...panelProps('http')}>
        {l7 && (
          <>
            {caps.features === null && (
              <p className="mb-3 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-sm px-2 py-1">
                rproxy から使える L7 の機能（features）を取得できませんでした。すべての項目を出していますが、rproxy が対応していない項目は保存時に断られます。
              </p>
            )}
            <HttpEditor
              value={httpRules}
              onChange={setHttpRules}
              middlewares={caps.features?.middlewares ?? null}
              httpOptions={caps.features?.httpOptions ?? null}
              serviceOptions={caps.features?.services ?? null}
              http3={caps.features?.http3 === true || httpRules.http3 === true}
              targetCaps={targetCapsEditable}
              streamLimits={caps.features?.httpStreamLimits === true}
              filesLocked={restricted}
              cacheCaps={cacheCaps}
            />
            {errors.http && (
              <ul className="mt-2 text-red-700 text-xs list-disc pl-5" role="alert">
                {errors.http.split('\n').map((e) => <li key={e}>{e}</li>)}
              </ul>
            )}
          </>
        )}
      </div>

      <div {...panelProps('tls')}>
        <div className="mb-4">
          <label htmlFor="rule-tls-mode" className={labelClass}>モード:</label>
          <select id="rule-tls-mode" className={inputClass} value={tlsMode} onChange={(e) => setTlsMode(e.target.value as TlsMode)}>
            {availableTlsModes.map((m) => (
              <option key={m} value={m}>{tlsModeLabel(m, protocol)}</option>
            ))}
          </select>
          {protocol === 'udp' && tlsMode === 'terminate' && (
            <p className="text-xs text-yellow-800 mt-1">WebRTC のメディアには使えません（DTLS-SRTP の鍵がブラウザとメディアサーバの間で結びついているため）。</p>
          )}
          {protocol === 'udp' && tlsMode === 'sni' && (
            <div className="mt-1 text-xs rounded-sm border border-amber-300 bg-amber-50 text-amber-900 px-2 py-1 space-y-1" data-testid="udp-sni-notes">
              {UDP_SNI_NOTES.map((n) => <p key={n}>{n}</p>)}
              {udpSni === null && <p data-testid="udp-sni-version-note">{UDP_SNI_VERSION_NOTE}</p>}
            </div>
          )}
          {capabilitiesError && <p className="text-yellow-800 text-xs mt-1">{capabilitiesError}</p>}
        </div>

        {(tlsMode === 'sni' || tlsMode === 'terminate') && (
          <fieldset className="mb-4">
            <legend className={labelClass}>
              {l7
                ? '終端せずにそのまま流すサーバ名（任意。ほかの名前は L7 のルートで振り分け）:'
                : protocol === 'udp' && tlsMode === 'sni'
                  ? 'サーバ名ごとの転送先（DTLS・QUIC の名前。一致しない名前と名前を読めない UDP は「基本」の転送先へ）:'
                  : 'サーバ名ごとの転送先（任意。一致しない名前は「基本」の転送先へ）:'}
            </legend>
            <p className={helpClass} id="rule-tls-routes-help">
              サーバ名はカンマ区切りで複数書けます。<span className="font-mono">*.example.com</span> は 1 階層（a.example.com）だけ、
              <span className="font-mono">**.example.com</span> は何階層でも（a.example.com、a.b.example.com）一致します（example.com 自体には一致しない）。
              複数に一致するときは、完全一致 → <span className="font-mono">*.</span> → <span className="font-mono">**.</span>（長い方）→ 上の行の順に選びます。
              {tlsMode === 'terminate' && '「終端しない」にした名前は、rproxy で TLS を終端せずに ClientHello ごと転送先へ流します（証明書は転送先のもの）。'}
            </p>
            {routeSourceIpEditable && <p className={helpClass} id="rule-tls-routes-source-ip-help">{ROUTE_SOURCE_IP_HELP}</p>}
            {routeUpstreamEditable && protocol === 'tcp' && tlsMode === 'terminate' && !l7 && (
              <p className={helpClass} id="rule-tls-routes-upstream-help">{ROUTE_UPSTREAM_HELP}</p>
            )}
            {routes.map((r, i) => (
              <div key={i} className="mb-2" data-testid="tls-route-row">
                <div className="flex flex-col sm:flex-row sm:items-center gap-1">
                <input type="text" value={r.names} onChange={(e) => updateRoute(i, { names: e.target.value })}
                  className={inputClass} placeholder="例: git.example.com, **.tenant.example.com" aria-label={`サーバ名 ${i + 1}`}
                  aria-describedby="rule-tls-routes-help" />
                {r.targets.length === 0 && (
                  <>
                    <input type="text" value={r.remote_addr} onChange={(e) => updateRoute(i, { remote_addr: e.target.value.trim() })}
                      className={inputClass} placeholder="転送先アドレス" aria-label={`転送先アドレス ${i + 1}`} />
                    <input type="number" value={r.remote_port} onChange={(e) => updateRoute(i, { remote_port: toNumber(e.target.value) })}
                      className="border border-gray-300 rounded-sm px-2 py-1 sm:w-28 max-lg:min-h-11" placeholder="ポート" min="1" max="65535" aria-label={`転送先ポート ${i + 1}`} />
                    {routeTargetsEditable && (
                      <button type="button" className={`${smallButtonClass} whitespace-nowrap`} aria-label={`転送先 ${i + 1} を複数の宛先にする`}
                        onClick={() => updateRoute(i, { targets: [firstRow(r.remote_addr, r.remote_port), { ...EMPTY_ROW }] })}>
                        複数の宛先
                      </button>
                    )}
                  </>
                )}
                {tlsMode === 'terminate' && (
                  <label className="flex items-center gap-1 text-sm text-gray-900 whitespace-nowrap">
                    <input type="checkbox" checked={l7 || r.passthrough} disabled={l7}
                      onChange={(e) => updateRoute(i, { passthrough: e.target.checked })} aria-label={`転送先 ${i + 1} は終端しない（passthrough）`} />
                    終端しない
                  </label>
                )}
                {routeSourceIpEditable && routeRowAtL4(r, routeCtx) && (
                  <select value={routeSourceIpChoices.includes(r.source_ip as RouteSourceIp) ? r.source_ip : ''}
                    onChange={(e) => updateRoute(i, { source_ip: e.target.value as RouteSourceIp | '' })}
                    className="border border-gray-300 rounded-sm px-2 py-1 sm:w-auto max-lg:min-h-11 bg-white text-gray-900"
                    aria-label={`転送先 ${i + 1} の送信元 IP の渡し方`} aria-describedby="rule-tls-routes-source-ip-help">
                    <option value="">{`送信元 IP: ルールと同じ（${sourceIp}）`}</option>
                    {routeSourceIpChoices.map((s) => <option key={s} value={s}>{ROUTE_SOURCE_IP_LABELS[s]}</option>)}
                  </select>
                )}
                <button type="button" onClick={() => setRoutes(routes.filter((_, j) => j !== i))} className={`${removeButtonClass} whitespace-nowrap`}
                  aria-label={`転送先 ${i + 1} を削除`}>削除</button>
                </div>
                {!routeSourceIpEditable && r.source_ip !== '' && (
                  <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-sm px-2 py-1 mt-1 break-all" data-testid="route-source-ip-preserved">
                    送信元 IP の渡し方: <span className="font-mono">{r.source_ip}</span>（この rproxy では使えないので編集できません。そのまま残して送ります）
                    <button type="button" className="ml-2 text-blue-700 underline" onClick={() => updateRoute(i, { source_ip: '' })}
                      aria-label={`転送先 ${i + 1} の送信元 IP の渡し方を外す`}>外す</button>
                  </p>
                )}
                {routeUpstreamEditable && routeRowTakesUpstream(r, routeCtx) && (
                  <div className="mt-1" data-testid="route-upstream">
                    <select value={routeUpstreamChoice(r.upstream)}
                      onChange={(e) => updateRoute(i, { upstream: withRouteUpstreamChoice(r.upstream, e.target.value as RouteUpstreamChoice) })}
                      className="border border-gray-300 rounded-sm px-2 py-1 w-full sm:w-auto max-w-full max-lg:min-h-11 bg-white text-gray-900"
                      aria-label={`転送先 ${i + 1} への TLS`} aria-describedby="rule-tls-routes-upstream-help">
                      <option value="inherit">{`転送先への TLS: ルールと同じ（${upstreamTls ? '再暗号化する' : '平文'}）`}</option>
                      <option value="plain">転送先への TLS: この名前は平文（再暗号化しない）</option>
                      <option value="tls">転送先への TLS: この名前だけの設定で再暗号化する</option>
                    </select>
                    {r.upstream !== null && r.upstream.tls && (
                      <UpstreamFields idPrefix={`rule-route-${i + 1}-upstream`} value={r.upstream} filesLocked={restricted}
                        onChange={(patch) => updateRoute(i, { upstream: r.upstream === null ? null : { ...r.upstream, ...patch } })} />
                    )}
                    {r.upstream !== null && !r.upstream.tls && upstreamFormUsed(r.upstream) && (
                      // 平文では使わない値（rproxy-gateway が書いたものなど）。消さずに送り、「消す」で外せる
                      <p className="text-xs text-gray-700 mt-1 break-all" data-testid="route-upstream-unused">
                        平文では使わない値も送ります: <span className="font-mono">{upstreamSummary({ ...r.upstream, tls: false })}</span>
                        <button type="button" className="ml-2 text-blue-700 underline"
                          onClick={() => updateRoute(i, { upstream: { ...EMPTY_UPSTREAM_FORM, tls: false } })}
                          aria-label={`転送先 ${i + 1} への TLS の使わない値を消す`}>消す</button>
                      </p>
                    )}
                  </div>
                )}
                {!routeUpstreamEditable && r.upstream !== null && (
                  <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-sm px-2 py-1 mt-1 break-all" data-testid="route-upstream-preserved">
                    転送先への TLS: <span className="font-mono">{upstreamSummary(r.upstream)}</span>（この rproxy では使えないので編集できません。そのまま残して送ります）
                    <button type="button" className="ml-2 text-blue-700 underline" onClick={() => updateRoute(i, { upstream: null })}
                      aria-label={`転送先 ${i + 1} への TLS を外す`}>外す</button>
                  </p>
                )}
                {r.targets.length > 0 && (
                  <RouteTargetsEditor index={i} rows={r.targets} balance={r.balance} editable={routeTargetsEditable} capsEditable={targetCapsEditable}
                    onChange={(rows, balance) => updateRoute(i, { targets: rows, balance: balance })}
                    onSingle={() => updateRoute(i, { targets: [], balance: DEFAULT_BALANCE, remote_addr: r.targets[0]?.addr ?? '', remote_port: r.targets[0]?.port ?? '' })} />
                )}
              </div>
            ))}
            <button type="button" onClick={() => setRoutes([...routes, { names: '', remote_addr: '', remote_port: '', passthrough: l7, targets: [], balance: DEFAULT_BALANCE, source_ip: '', upstream: null }])} className={smallButtonClass}>
              ＋ 転送先を追加
            </button>
          </fieldset>
        )}

        {showUnmatched && (
          <div className="mb-4">
            <label htmlFor="rule-tls-unmatched" className={labelClass}>どのサーバ名にも一致しない接続:</label>
            <select id="rule-tls-unmatched" className={inputClass} value={unmatched} onChange={(e) => setUnmatched(e.target.value as TlsUnmatched)}
              aria-describedby="rule-tls-unmatched-help">
              {(['default', 'reject'] as TlsUnmatched[]).map((u) => (
                <option key={u} value={u}>{UNMATCHED_LABELS[u]}</option>
              ))}
            </select>
            <p id="rule-tls-unmatched-help" className={helpClass}>
              SNI のない接続も含みます。「切断する」では{tlsMode === 'terminate' ? 'ハンドシェイクを完了せずに' : ''}切断し、拒否した接続として数えます。
            </p>
          </div>
        )}

        {tlsMode === 'terminate' && (
          <>
            <fieldset className="mb-4">
              <legend className={labelClass}>証明書（PEM。複数あれば SNI で選び、一致しなければ先頭を使う）:</legend>
              {certificates.map((c, i) => (c.cert !== undefined ? (
                <div key={i} className="border border-gray-300 rounded-sm p-3 mb-2 bg-gray-50 text-gray-900" data-testid="certificate-row">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-sm font-semibold text-gray-800">証明書 {i + 1}（登録済み）</span>
                    <button type="button" onClick={() => setCertificates(certificates.filter((_, j) => j !== i))} className={removeButtonClass}
                      aria-label={`証明書 ${i + 1} を削除`}>削除</button>
                  </div>
                  <label htmlFor={`rule-cert-${i}-name`} className="block text-xs font-medium text-gray-800">登録済みの証明書の名前</label>
                  {storedCerts !== null && storedCerts.length > 0 ? (
                    <select id={`rule-cert-${i}-name`} value={c.cert} onChange={(e) => updateCertificate(i, { cert: e.target.value })} className={inputClass}>
                      <option value="">選んでください</option>
                      {c.cert !== '' && !storedCerts.some((sc) => sc.name === c.cert) && <option value={c.cert}>{c.cert}</option>}
                      {storedCerts.map((sc) => (
                        <option key={sc.name} value={sc.name}>{sc.sans.length > 0 ? `${sc.name}（${sc.sans.join(', ')}）` : sc.name}</option>
                      ))}
                    </select>
                  ) : (
                    <input id={`rule-cert-${i}-name`} type="text" value={c.cert} onChange={(e) => updateCertificate(i, { cert: e.target.value.trim() })}
                      className={inputClass} placeholder="例: example-com" />
                  )}
                  {!certStoreFeature && (
                    <p className="mt-1 text-xs text-amber-900" data-testid="cert-store-note">この rproxy は登録済みの証明書（features.cert_store）に対応していないため、保存すると断られます。</p>
                  )}
                </div>
              ) : c.acme !== undefined && acmeEditable ? (
                <AcmeCertificateEditor key={i} index={i} info={acmeInfoForCheck}
                  row={{ acme: c.acme, domainsText: c.domainsText ?? '' }}
                  onChange={(patch) => updateCertificate(i, patch)}
                  onRemove={() => setCertificates(certificates.filter((_, j) => j !== i))} />
              ) : c.acme !== undefined ? (
                // ACME の証明書を編集できない（古い rproxy・global.acme がない・UDP）。削除はできる
                <div key={i} className="border border-gray-300 rounded-sm p-3 mb-2 bg-gray-50 text-gray-900" data-testid="certificate-row">
                  <div className="flex justify-between items-center mb-1">
                    <span className="text-sm font-semibold text-gray-800">証明書 {i + 1}（ACME）</span>
                    <button type="button" onClick={() => setCertificates(certificates.filter((_, j) => j !== i))} className={removeButtonClass}
                      aria-label={`証明書 ${i + 1} を削除`}>削除</button>
                  </div>
                  <p className="text-sm break-all">resolver: <span className="font-mono">{c.acme}</span> / 名前: <span className="font-mono">{(c.domains ?? []).join(', ')}</span></p>
                  <p className={helpClass}>ACME の証明書はこのフォームでは編集できません（そのまま保たれます）。</p>
                  <p className="mt-1 text-xs text-amber-900" data-testid="acme-note">
                    {protocol === 'udp'
                      ? 'ACME の証明書は TCP のルールでだけ使えます（DTLS では証明書のファイルを指定してください）。'
                      : !acmeFeature ? ACME_UNSUPPORTED_NOTE
                        : acmeInfo === null ? 'rproxy の ACME の設定を読み込んでいます…' : ACME_NOT_CONFIGURED_NOTE}
                  </p>
                </div>
              ) : (
                <div key={i} className="border border-gray-300 rounded-sm p-3 mb-2 bg-gray-50 text-gray-900" data-testid="certificate-row">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-sm font-semibold text-gray-800">証明書 {i + 1}</span>
                    <button type="button" onClick={() => setCertificates(certificates.filter((_, j) => j !== i))} className={removeButtonClass}
                      aria-label={`証明書 ${i + 1} を削除`}>削除</button>
                  </div>
                  <label htmlFor={`rule-cert-${i}-cert`} className="block text-xs font-medium text-gray-800">サーバ証明書</label>
                  <input id={`rule-cert-${i}-cert`} type="text" readOnly={restricted} value={c.cert_file ?? ''} onChange={(e) => updateCertificate(i, { cert_file: e.target.value.trim() })}
                    className={`${inputClass} mb-2`} placeholder="例: /etc/rproxy/certs/example.pem" />
                  <label htmlFor={`rule-cert-${i}-chain`} className="block text-xs font-medium text-gray-800">中間 CA（任意）</label>
                  <input id={`rule-cert-${i}-chain`} type="text" readOnly={restricted} value={c.chain_file ?? ''} onChange={(e) => updateCertificate(i, { chain_file: e.target.value.trim() })}
                    className={inputClass} placeholder="例: /etc/rproxy/certs/intermediates.pem" aria-describedby={`rule-cert-${i}-chain-help`} />
                  <p id={`rule-cert-${i}-chain-help`} className={`${helpClass} mb-2`}>{CHAIN_HELP}</p>
                  <label htmlFor={`rule-cert-${i}-key`} className="block text-xs font-medium text-gray-800">秘密鍵</label>
                  <input id={`rule-cert-${i}-key`} type="text" readOnly={restricted} value={c.key_file ?? ''} onChange={(e) => updateCertificate(i, { key_file: e.target.value.trim() })}
                    className={inputClass} placeholder="例: /etc/rproxy/certs/example.key" />
                </div>
              )))}
              <div className="flex flex-wrap gap-2">
                {!restricted && (
                  <button type="button" onClick={() => setCertificates([...certificates, { cert_file: '', chain_file: '', key_file: '' }])} className={smallButtonClass}>
                    ＋ 証明書を追加
                  </button>
                )}
                {(certStoreFeature || restricted) && (
                  <button type="button" onClick={() => setCertificates([...certificates, { cert: storedCerts?.length === 1 ? storedCerts[0].name : '' }])} className={smallButtonClass}>
                    ＋ 登録済みの証明書を追加
                  </button>
                )}
                {acmeEditable && (
                  <button type="button" onClick={() => setCertificates([...certificates, { acme: acmeInfo?.resolvers.length === 1 ? acmeInfo.resolvers[0].name : '', domains: [], domainsText: '' }])}
                    className={smallButtonClass}>
                    ＋ ACME の証明書を追加
                  </button>
                )}
              </div>
              {acmeEditable && acmeInfoError && <p className="mt-1 text-xs text-amber-900">{acmeInfoError}</p>}
              {certStoreFeature && storedCertsError && <p className="mt-1 text-xs text-amber-900">{storedCertsError}</p>}
              {protocol === 'tcp' && acmeFeature && acmeInfo?.configured === false && (
                <p className={helpClass} data-testid="acme-not-configured">{ACME_NOT_CONFIGURED_NOTE}</p>
              )}
              <p className={helpClass}>サーバ証明書のファイルにチェーンを連結してある場合は、中間 CA は空欄のままで構いません。</p>
              {protocol === 'udp' && <p className={helpClass}>DTLS の秘密鍵は PKCS#8（-----BEGIN PRIVATE KEY-----）に限ります。</p>}
              {tlsOptions && !tlsOptionsEditable && (
                <p className={helpClass} data-testid="tls-options-note">
                  TLS のオプション（{joinList([tlsOptions.min_version && `最小バージョン ${tlsOptions.min_version}`, tlsOptions.cipher_suites && `暗号スイート ${tlsOptions.cipher_suites.length} 件`].filter((s): s is string => Boolean(s)))}）はこのフォームでは編集できません（そのまま保たれます）。
                </p>
              )}
            </fieldset>

            {dtlsEngineShown && dtlsEngineInfo !== null && (
              <div className="mb-4" data-testid="dtls-engine">
                <label htmlFor="rule-dtls-engine" className={labelClass}>DTLS の実装:</label>
                <select id="rule-dtls-engine" className={inputClass} value={dtlsEngine} onChange={(e) => setDtlsEngine(e.target.value)}
                  aria-describedby="rule-dtls-engine-help">
                  {dtlsEngineChoices(dtlsEngineInfo, dtlsEngine, tls.dtls_engine).map((e) => (
                    <option key={e} value={e}>{dtlsEngineOptionLabel(dtlsEngineInfo, e)}</option>
                  ))}
                </select>
                {dtlsEngineDeprecatedNote(dtlsEngineInfo, dtlsEngine) !== null && (
                  <p className="mt-1 text-xs text-yellow-800" data-testid="dtls-engine-deprecated">{dtlsEngineDeprecatedNote(dtlsEngineInfo, dtlsEngine)}</p>
                )}
                <p id="rule-dtls-engine-help" className={helpClass}>{joinSentences(dtlsEngineHelp(dtlsEngineInfo))}</p>
                <p className={helpClass} data-testid="dtls-engine-group-note">
                  グループで rproxy-api の版が混ざっているときは、書かなかったルールの既定が版で違います（v0.4.x のノードは webrtc）。v0.4.x のノードがあるグループで実装を選ぶと、そのノードが断り、保存は取り消されます。
                </p>
              </div>
            )}
            {dtlsEngineShown && dtlsEngineInfo === null && tls.dtls_engine !== undefined && (
              <p className={`${helpClass} mb-4`} data-testid="dtls-engine-preserved">
                {`DTLS の実装（${tls.dtls_engine}）は、この rproxy が選べると言わない（features.dtls_engines がない）ため、このフォームでは編集できません（そのまま保たれます）。`}
              </p>
            )}

            {tlsOptionsEditable && (
              <fieldset className="mb-4" data-testid="tls-options">
                <legend className={labelClass}>TLS のオプション（任意）:</legend>
                <label htmlFor="rule-tls-min-version" className="block text-xs font-medium text-gray-800">最小バージョン</label>
                <select id="rule-tls-min-version" className={`${inputClass} mb-2`} value={minVersion}
                  onChange={(e) => setMinVersion(e.target.value as '' | '1.2' | '1.3')}>
                  <option value="">既定（TLS 1.2 と 1.3）</option>
                  <option value="1.2">TLS 1.2 以上</option>
                  <option value="1.3">TLS 1.3 だけ（TLS 1.2 のクライアントを断る）</option>
                </select>
                <p className="block text-xs font-medium text-gray-800">暗号スイート</p>
                <p className={helpClass} id="rule-tls-ciphers-help">
                  選ばなければ rproxy の既定（すべて）。選んだスイートがない版は提示しません（TLS 1.3 のものだけを選べば TLS 1.3 だけになります）。
                </p>
                {[
                  { label: 'TLS 1.3', names: TLS13_CIPHER_SUITES as readonly string[] },
                  { label: 'TLS 1.2', names: TLS12_CIPHER_SUITES as readonly string[] },
                  { label: 'この UI が知らない名前', names: cipherSuites.filter((c) => !CIPHER_SUITES.includes(c)) },
                ].filter((g) => g.names.length > 0).map((g) => (
                  <div key={g.label} className="mt-1">
                    <p className="text-xs text-gray-700">{g.label}</p>
                    {g.names.map((name) => (
                      <label key={name} className="flex items-center gap-2 text-xs font-mono text-gray-900 break-all">
                        <input type="checkbox" checked={cipherSuites.includes(name)} aria-describedby="rule-tls-ciphers-help"
                          onChange={(e) => setCipherSuites(e.target.checked ? [...cipherSuites, name] : cipherSuites.filter((c) => c !== name))} />
                        {name}
                      </label>
                    ))}
                  </div>
                ))}
                {l7 && httpRules.http3 && cipherSuites.length > 0 && !cipherSuites.some(isTls13Suite) && (
                  <p className="mt-1 text-xs text-yellow-800" data-testid="tls-options-quic-note">
                    HTTP/3（QUIC）は TLS 1.3 だけなので、TLS 1.3 の暗号スイートがないと HTTP/3 を受けられません。
                  </p>
                )}
              </fieldset>
            )}

            <div className="mb-4">
              <label htmlFor="rule-client-auth" className={labelClass}>クライアント証明書の検証（mTLS）:</label>
              <select id="rule-client-auth" className={inputClass} value={clientAuthMode} onChange={(e) => setClientAuthMode(e.target.value as ClientAuthMode)}>
                {CLIENT_AUTH_MODES.map((m) => (
                  <option key={m} value={m}>{CLIENT_AUTH_LABELS[m]}</option>
                ))}
              </select>
              {clientAuthMode !== 'none' && (
                <div className="mt-2 space-y-2">
                  <div>
                    <label htmlFor="rule-client-auth-ca" className="block text-xs font-medium text-gray-800">CA ファイル（ルート CA。信頼の起点）</label>
                    <input id="rule-client-auth-ca" type="text" readOnly={restricted} value={clientAuthCa} onChange={(e) => setClientAuthCa(e.target.value.trim())}
                      className={inputClass} placeholder="例: /etc/rproxy/clients-root.pem" />
                  </div>
                  <div>
                    <label htmlFor="rule-client-auth-chain" className="block text-xs font-medium text-gray-800">中間 CA（任意）</label>
                    <input id="rule-client-auth-chain" type="text" readOnly={restricted} value={clientAuthChain} onChange={(e) => setClientAuthChain(e.target.value.trim())}
                      className={inputClass} placeholder="例: /etc/rproxy/clients-intermediates.pem" aria-describedby="rule-client-auth-chain-help" />
                    <p id="rule-client-auth-chain-help" className={helpClass}>
                      クライアント証明書を発行した中間 CA。中間 CA を送ってこないクライアントのために検証の経路を補います（信頼の起点にはしません）。
                    </p>
                  </div>
                </div>
              )}
            </div>

            {protocol === 'tcp' && (
              <div className="mb-4">
                <label htmlFor="rule-alpn" className={labelClass}>ALPN（任意。カンマ区切り）:</label>
                <input id="rule-alpn" type="text" value={alpnText} onChange={(e) => setAlpnText(e.target.value)}
                  className={inputClass} placeholder="例: h2, http/1.1" />
              </div>
            )}

            {l7 ? (
              // L7 のルール（#187）：TLS でつなぐかは転送先の URL（https://）で決まるので「再暗号化する」のチェックは出さず、欄をいつも出す
              <fieldset className="mb-4" data-testid="http-upstream">
                <legend className="text-sm font-medium text-gray-800">https:// の転送先への TLS</legend>
                <p className={helpClass} id="rule-upstream-http-help">{HTTP_UPSTREAM_HELP}</p>
                {servicesWithOwnTls(httpRules).length > 0 && (
                  <p className="mt-1 text-xs text-amber-900" data-testid="http-upstream-overridden">
                    {`転送先への TLS を設定したサービス（${servicesWithOwnTls(httpRules).join(', ')}）では、ここの設定を使いません。`}
                  </p>
                )}
                <UpstreamFields idPrefix="rule-upstream" value={upstreamForm} onChange={(patch) => setUpstreamForm({ ...upstreamForm, ...patch })} filesLocked={restricted} />
              </fieldset>
            ) : (
            <div className="mb-4">
              <label className="inline-flex items-center text-sm font-medium text-gray-800">
                <input type="checkbox" checked={upstreamTls} onChange={(e) => setUpstreamTls(e.target.checked)} className="mr-2" />
                {protocol === 'udp' ? '転送先へ DTLS で再暗号化する' : '転送先へ TLS で再暗号化する'}
              </label>
              {upstreamTls && (
                <UpstreamFields idPrefix="rule-upstream" value={upstreamForm} onChange={(patch) => setUpstreamForm({ ...upstreamForm, ...patch })} filesLocked={restricted} />
              )}
              {dtlsUpstreamEngineShown && dtlsUpstreamEngineInfo !== null && (
                <div className="mt-2 border-l-2 border-gray-300 pl-3" data-testid="dtls-upstream-engine">
                  <label htmlFor="rule-upstream-dtls-engine" className="block text-xs font-medium text-gray-800">転送先への DTLS の実装</label>
                  <select id="rule-upstream-dtls-engine" className={inputClass} value={dtlsUpstreamEngine} onChange={(e) => setDtlsUpstreamEngine(e.target.value)}
                    aria-describedby="rule-upstream-dtls-engine-help">
                    {dtlsEngineChoices(dtlsUpstreamEngineInfo, dtlsUpstreamEngine, tls.upstream?.dtls_engine).map((e) => (
                      <option key={e} value={e}>{dtlsEngineOptionLabel(dtlsUpstreamEngineInfo, e)}</option>
                    ))}
                  </select>
                  {dtlsEngineDeprecatedNote(dtlsUpstreamEngineInfo, dtlsUpstreamEngine) !== null && (
                    <p className="mt-1 text-xs text-yellow-800" data-testid="dtls-upstream-engine-deprecated">{dtlsEngineDeprecatedNote(dtlsUpstreamEngineInfo, dtlsUpstreamEngine)}</p>
                  )}
                  <p id="rule-upstream-dtls-engine-help" className={helpClass}>{joinSentences(dtlsUpstreamEngineHelp(dtlsUpstreamEngineInfo))}</p>
                  <p className={helpClass} data-testid="dtls-upstream-engine-group-note">
                    グループで rproxy-api の版が混ざっているときは、書かなかったルールの既定がノードの版で違うことがあります（v0.5.2 は webrtc、v0.5.3 からは dtls13）。v0.5.1 以前のノードはこの項目を知らないので、そのノードがあるグループで実装を選ぶと、そのノードが断り、保存は取り消されます。
                  </p>
                </div>
              )}
              {dtlsUpstreamEngineShown && dtlsUpstreamEngineInfo === null && tls.upstream?.dtls_engine !== undefined && (
                <p className={`${helpClass} mt-2`} data-testid="dtls-upstream-engine-preserved">
                  {`転送先への DTLS の実装（${tls.upstream.dtls_engine}）は、この rproxy が選べると言わない（features.dtls_upstream_engines がない）ため、このフォームでは編集できません（そのまま保たれます）。`}
                </p>
              )}
              {routes.some((r) => r.upstream !== null) && (
                <p className={helpClass}>サーバ名ごとの転送先に「転送先への TLS」を指定した名前では、ここの設定の代わりにそれを使います。</p>
              )}
            </div>
            )}
            <p className={helpClass} data-testid="file-owner-note">{FILE_OWNER_NOTE}</p>
            {restricted && <p className="mt-1 text-xs text-amber-900" data-testid="user-files-note">{USER_FILES_NOTE}</p>}
          </>
        )}
        {errors.tls && <p className={errorClass} role="alert">{errors.tls}</p>}
      </div>

      <div {...panelProps('mail')}>
        {!showStartTls ? (
          <p className="text-sm text-gray-700">
            STARTTLS は TCP で、TLS のモードが「終端」のときだけ使えます（「TLS / DTLS」タブで設定してください）。
          </p>
        ) : (
          <div className="mb-4">
            <label htmlFor="rule-starttls" className={labelClass}>STARTTLS:</label>
            <select
              id="rule-starttls"
              className={inputClass}
              value={starttls}
              onChange={(e) => {
                const value = e.target.value as StartTls | '';
                setStarttls(value);
                if (value !== 'smtp') setStarttlsRequired(true);
              }}
            >
              <option value="">使わない（接続直後から TLS）</option>
              {availableStartTls.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            {starttls !== '' && (
              <label className="inline-flex items-center text-sm text-gray-800 mt-2">
                <input
                  type="checkbox"
                  checked={starttlsRequired}
                  disabled={starttls !== 'smtp'}
                  onChange={(e) => setStarttlsRequired(e.target.checked)}
                  className="mr-2"
                />
                STARTTLS を必須にする
                {starttls !== 'smtp' && <span className="ml-1 text-xs text-gray-600">（IMAP / POP3 では常に必須）</span>}
              </label>
            )}
            {starttls === 'smtp' && !starttlsRequired && (
              <p className="text-xs text-yellow-800 mt-1">STARTTLS をしないクライアントも平文のまま通します（MTA 間の 25 番向け）。</p>
            )}
          </div>
        )}
      </div>

      <div {...panelProps('limits')}>
        <LimitsEditor
          value={v04Form}
          onChange={setV04Form}
          protocol={protocol}
          l7={l7}
          available={caps.features?.v04 ?? NO_V04}
          current={initialV04}
          error={errors.v04}
        />
      </div>

      <div {...panelProps('advanced')}>
        <div className="mb-4">
          <label htmlFor="rule-source-ip" className={labelClass}>送信元 IP の扱い（source_ip）:</label>
          {editMode ?
            <input id="rule-source-ip" type='text' value={sourceIp} className={inputClass} readOnly /> :
            <select
              id="rule-source-ip"
              className={inputClass}
              aria-describedby={sourceIpHint ? 'rule-source-ip-hint' : undefined}
              value={sourceIp}
              onChange={(e) => setSourceIp(e.target.value as SourceIp)}
            >
              {availableSourceIps.map((s) => (
                <option key={s} value={s}>{SOURCE_IP_LABELS[s] ?? s}</option>
              ))}
            </select>
          }
          {capabilitiesError && <p className="text-yellow-800 text-xs mt-1">{capabilitiesError}</p>}
          {sourceIpHint && (
            <p
              id="rule-source-ip-hint"
              className={sourceIpHint.kind === 'selected'
                ? 'text-xs mt-1 rounded-sm border border-amber-300 bg-amber-50 text-amber-900 px-2 py-1'
                : 'text-xs mt-1 text-gray-700'}
            >
              {sourceIpHint.message}
            </p>
          )}
          <p className="text-xs mt-1 text-gray-700">
            それぞれの意味と転送先の設定の例：
            <a href={SOURCE_IP_DOC_URL} target="_blank" rel="noreferrer" className="link">送信元 IP の引き渡し（rproxy-api のドキュメント）</a>
          </p>
          {errors.sourceIp && <p className={errorClass}>{errors.sourceIp}</p>}
        </div>
        {protocol === 'udp' && (
          <div className="mb-4">
            <label htmlFor="rule-udp-idle" className={labelClass}>UDP のアイドルタイムアウト（秒）:</label>
            <input
              id="rule-udp-idle"
              type="number"
              value={udpIdleSecs}
              onChange={(e) => setUdpIdleSecs(toNumber(e.target.value))}
              className={inputClass}
              placeholder="秒数（1-86400）"
              min="1"
              max="86400"
              aria-invalid={errors.udpIdleSecs !== '' || undefined}
            />
            {errors.udpIdleSecs && <p className={errorClass}>{errors.udpIdleSecs}</p>}
          </div>
        )}
        {rtShown && (rtFeature ? (
          <fieldset className="mb-4" data-testid="relay-timeouts">
            <legend className={labelClass}>TCP の中継の時間切れ:</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="rule-idle-timeout" className="block text-xs font-medium text-gray-800">何も運ばない接続（idle_timeout）</label>
                <input
                  id="rule-idle-timeout"
                  type="text"
                  value={rtForm.idle}
                  onChange={(e) => setRtForm({ ...rtForm, idle: e.target.value })}
                  className={`${inputClass} font-mono`}
                  placeholder={`空欄で既定（${RELAY_TIMEOUT_DEFAULTS.idle_timeout}）`}
                  aria-describedby="rule-relay-timeouts-help"
                  aria-invalid={errors.relayTimeouts !== '' || undefined}
                  spellCheck={false}
                />
              </div>
              <div>
                <label htmlFor="rule-half-close-timeout" className="block text-xs font-medium text-gray-800">片側が送り終えた後（half_close_timeout）</label>
                <input
                  id="rule-half-close-timeout"
                  type="text"
                  value={rtForm.halfClose}
                  onChange={(e) => setRtForm({ ...rtForm, halfClose: e.target.value })}
                  className={`${inputClass} font-mono`}
                  placeholder={`空欄で既定（${RELAY_TIMEOUT_DEFAULTS.half_close_timeout}）`}
                  aria-describedby="rule-relay-timeouts-help"
                  aria-invalid={errors.relayTimeouts !== '' || undefined}
                  spellCheck={false}
                />
              </div>
            </div>
            <p id="rule-relay-timeouts-help" className={helpClass}>{RELAY_TIMEOUT_HELP}</p>
            {errors.relayTimeouts && <p className={errorClass}>{errors.relayTimeouts}</p>}
          </fieldset>
        ) : (initialV04.idleTimeout || initialV04.halfCloseTimeout) && (
          <p className="mb-4 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-sm px-2 py-1 break-all" data-testid="relay-timeouts-preserved">
            {`TCP の中継の時間切れ: idle_timeout ${relayTimeoutText('idle_timeout', initialV04.idleTimeout)}、half_close_timeout ${relayTimeoutText('half_close_timeout', initialV04.halfCloseTimeout)}`}
            <br />
            この rproxy では使えないので編集できません。そのまま残して送ります。
          </p>
        ))}
        {rtShown && (ctEditable ? (
          <div className="mb-4" data-testid="connect-timeout">
            <label htmlFor="rule-connect-timeout" className={labelClass}>宛先への接続の時間（connect_timeout）:</label>
            <input
              id="rule-connect-timeout"
              type="text"
              value={ctForm}
              onChange={(e) => setCtForm(e.target.value)}
              className={`${inputClass} font-mono`}
              placeholder="空欄で既定（ほかに宛先があれば 5s、なければ 30s）"
              aria-describedby="rule-connect-timeout-help"
              aria-invalid={errors.connectTimeout !== '' || undefined}
              spellCheck={false}
            />
            <p id="rule-connect-timeout-help" className={helpClass}>{CONNECT_TIMEOUT_HELP}</p>
            {errors.connectTimeout && <p className={errorClass}>{errors.connectTimeout}</p>}
          </div>
        ) : (initialV04.connectTimeout || ctApiOnly) && (
          <p className="mb-4 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-sm px-2 py-1 break-all" data-testid="connect-timeout-preserved">
            {`宛先への接続の時間（connect_timeout）: ${connectTimeoutText(initialV04.connectTimeout)}`}
            <br />
            {ctBlockingNodes.length > 0 ? (
              <span>{`置き場所のノード ${joinList(ctBlockingNodes)} は、UI の DB から connect_timeout を戻せない（rproxy-api v0.4.21 より前）か、問い合わせできないので、ここでは編集できません。`}</span>
            ) : ctApiOnly ? (
              <span>この rproxy（rproxy-api v0.4.21 より前）は、UI の DB に書いた connect_timeout を再起動のときに戻せない（そのルールが戻らなくなる）ので、ここでは編集できません。</span>
            ) : (
              <span>この rproxy では使えないので編集できません。</span>
            )}
            {initialV04.connectTimeout && <span>今の値は変えずにそのまま送ります。</span>}
          </p>
        ))}
        <div className="mb-4">
          <label htmlFor="rule-allow-from" className={labelClass}>接続を許可する送信元（allow_from）:</label>
          <textarea
            id="rule-allow-from"
            value={allowFromText}
            onChange={(e) => setAllowFromText(e.target.value)}
            className={`${inputClass} font-mono`}
            rows={4}
            placeholder={'1 行に 1 件（CIDR か IP アドレス）\n例: 172.16.0.0/16\n例: 10.0.0.5\n例: fd00::/8'}
            aria-describedby="rule-allow-from-help"
            aria-invalid={errors.allowFrom !== '' || undefined}
            spellCheck={false}
          />
          <p id="rule-allow-from-help" className={helpClass}>
            {ALLOW_FROM_HELP}（最大 {MAX_ALLOW_FROM} 件。{protocol === 'udp' ? 'UDP では範囲外の送信元のデータグラムを捨てます。' : ''}保存すると 10.0.0.5 → 10.0.0.5/32 のように正規化します）。
          </p>
          {errors.allowFrom && <p className={errorClass}>{errors.allowFrom}</p>}
        </div>
        {ppEditable ? (
          <fieldset className="mb-4" data-testid="proxy-protocol">
            <legend className={labelClass}>PROXY protocol の受け取り（proxy_protocol）:</legend>
            <label htmlFor="rule-proxy-protocol" className="flex items-center gap-2 text-sm text-gray-900">
              <input id="rule-proxy-protocol" type="checkbox" checked={ppForm.enabled} aria-describedby="rule-proxy-protocol-help"
                onChange={(e) => setPpForm({ ...ppForm, enabled: e.target.checked })} />
              前段が付ける PROXY protocol（v1 / v2）のヘッダを読む
            </label>
            <p id="rule-proxy-protocol-help" className={helpClass}>{PROXY_PROTOCOL_IN_HELP}</p>
            {ppForm.enabled && (
              <div className="mt-2 space-y-2 border-l-2 border-gray-300 pl-3">
                <div>
                  <label htmlFor="rule-proxy-protocol-from" className="block text-xs font-medium text-gray-800">ヘッダを信じる前段（from。1 行に 1 件）</label>
                  <textarea
                    id="rule-proxy-protocol-from"
                    value={ppForm.fromText}
                    onChange={(e) => setPpForm({ ...ppForm, fromText: e.target.value })}
                    className={`${inputClass} font-mono`}
                    rows={3}
                    placeholder={'CIDR か IP アドレス\n例: 10.2.0.0/16\n例: 172.16.10.19'}
                    aria-describedby="rule-proxy-protocol-from-help"
                    aria-invalid={errors.proxyProtocol !== '' || undefined}
                    spellCheck={false}
                  />
                  <p id="rule-proxy-protocol-from-help" className={helpClass}>
                    {`すぐ前の段（TCP の接続元）のアドレスです。空にはできず、0.0.0.0/0・::/0（だれでも）は書けません（最大 ${MAX_ALLOW_FROM} 件）。`}
                  </p>
                </div>
                <label htmlFor="rule-proxy-protocol-required" className="flex items-center gap-2 text-sm text-gray-900">
                  <input id="rule-proxy-protocol-required" type="checkbox" checked={ppForm.required} aria-describedby="rule-proxy-protocol-required-help"
                    onChange={(e) => setPpForm({ ...ppForm, required: e.target.checked })} />
                  前段からの接続にヘッダを必須にする（required）
                </label>
                <p id="rule-proxy-protocol-required-help" className={helpClass}>{PROXY_PROTOCOL_REQUIRED_HELP}</p>
              </div>
            )}
            {errors.proxyProtocol && <p className={errorClass}>{errors.proxyProtocol}</p>}
          </fieldset>
        ) : initialV04.proxyProtocol && (
          <p className="mb-4 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-sm px-2 py-1 break-all" data-testid="proxy-protocol-preserved">
            {`PROXY protocol の受け取り（${initialV04.proxyProtocol.required ? 'ヘッダは必須' : 'ヘッダは任意'}）: `}
            <span className="font-mono">{initialV04.proxyProtocol.from.join(', ')}</span>
            <br />
            この rproxy では使えないので編集できません。そのまま残して送ります。
          </p>
        )}
        <div className="mb-4">
          <label htmlFor="rule-crowdsec" className="flex items-center gap-2 text-sm text-gray-900">
            <input id="rule-crowdsec" type="checkbox" checked={crowdsec} onChange={(e) => setCrowdsec(e.target.checked)} />
            CrowdSec の判定で接続元を遮断する（L4）
          </label>
          <p className={helpClass}>
            CrowdSec で禁止された接続元を、TLS より前（allow_from と同じところ）で切ります{protocol === 'udp' ? '（UDP はデータグラムを捨てます）' : ''}。
            rproxy の設定ファイルに global.crowdsec（LAPI の URL と API キー）が必要です（rproxy v0.3.2 以降）。
            {l7 ? ' L7 のルールでは、ミドルウェアの crowdsec でリクエストごと（AppSec を含む）にも判定できます。' : ''}
          </p>
        </div>
      </div>

      {(plan || planError) && (
        <div className="mt-4" data-testid="plan-result">
          {planError && <p className="text-red-700 text-sm" role="alert">{planError}</p>}
          {plan && <PlanView plan={plan} onClose={() => setPlan(null)} />}
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2 mt-4 border-t border-gray-200 pt-4">
        <button type="button" onClick={onCancel} className="btn-secondary">
          キャンセル
        </button>
        {onPlan && caps.features?.dryRun && (
          <button type="button" onClick={() => void handlePlan()} disabled={planning || submitting} className="btn-secondary">
            {planning ? '確かめています…' : '差分を見る'}
          </button>
        )}
        <button type="submit" disabled={submitting} className="btn-primary">
          {submitting ? '保存中…' : editMode ? '変更を保存' : 'ルールを追加'}
        </button>
      </div>
    </form>
  );
};

export default RuleForm;
