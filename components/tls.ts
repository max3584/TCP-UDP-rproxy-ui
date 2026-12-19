// TLS / STARTTLS / ポート範囲の入力の正規化と検証。画面（RuleForm）と API route の両方から使う。
// 組み合わせの規則は rproxy-api の src/tlsconf.rs の validate と同じにしてある（最終的な判定は rproxy）。
// エラーコードも rproxy に揃える（組み合わせの誤りは tls_config、形の誤りは invalid）。UDP の sni は rproxy v0.3.8 から（DTLS・QUIC のサーバ名で振り分ける）。

import { trimEndChar } from './trim';
import {
  BALANCES,
  Balance,
  DEFAULT_BALANCE,
  HealthCheck,
  Target,
  CLIENT_AUTH_MODES,
  ClientAuthMode,
  Protocol,
  STARTTLS_PROTOCOLS,
  HttpSpec,
  StartTls,
  TLS_MODES,
  TlsCertificate,
  TlsClientAuth,
  TlsMode,
  TlsOptions,
  TlsRoute,
  TlsSpec,
  TlsUnmatched,
  TlsUpstream,
  ROUTE_SOURCE_IPS,
  RouteSourceIp,
  routeNames,
  routeRelaysAtL4,
  routeTakesUpstream,
  MAX_EXTRA_LISTEN_ADDRS,
  DTLS_ENGINES,
  DtlsEngine,
} from './lib';
import { checkAllowFrom, parseCidr } from './cidr';
import { V04_KEYS, normalizeV04, v04Fields } from './v04';
import type { V04Settings } from './v04';

import { TlsError } from './tlserror';
// TlsError は v04.ts（tls.ts を読み込まない）からも使うので別のファイルに置く
export { TlsError } from './tlserror';
export type { TlsErrorCode } from './tlserror';

export const DEFAULT_TLS: TlsSpec = { mode: 'passthrough' };

// tls.options.cipher_suites に書ける名前（rproxy の rustls（ring）の暗号スイート。rproxy の src/tls/config.rs の suite_name）。
// TLS 1.3 のものは TLS13_ で始まる。rproxy は知らない名前を tls_config で断る
export const TLS13_CIPHER_SUITES = [
  'TLS13_AES_256_GCM_SHA384',
  'TLS13_AES_128_GCM_SHA256',
  'TLS13_CHACHA20_POLY1305_SHA256',
] as const;
export const TLS12_CIPHER_SUITES = [
  'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384',
  'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
  'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256',
  'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
  'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
  'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256',
] as const;
export const CIPHER_SUITES: readonly string[] = [...TLS13_CIPHER_SUITES, ...TLS12_CIPHER_SUITES];
export const isTls13Suite = (name: string): boolean => name.startsWith('TLS13_');

// tls.options の組み合わせ（rproxy の server_crypto と同じ規則）。TCP の終端だけで使える
export function checkTlsOptions(protocol: Protocol, options: TlsOptions | undefined): void {
  if (!options) return;
  if (protocol === 'udp') {
    throw new TlsError('TLS のオプション（最小バージョン・暗号スイート）は TCP でだけ使えます（DTLS では使えません）。', 'unsupported');
  }
  const suites = options.cipher_suites ?? [];
  const unknown = suites.filter((s) => !CIPHER_SUITES.includes(s));
  if (unknown.length > 0) {
    throw new TlsError(`知らない暗号スイートです: ${unknown.join(', ')}（使えるもの: ${CIPHER_SUITES.join(', ')}）`, 'tls_config');
  }
  if (options.min_version === '1.3' && suites.length > 0 && !suites.some(isTls13Suite)) {
    throw new TlsError('最小バージョンを 1.3 にするときは、TLS 1.3 の暗号スイート（TLS13_…）を 1 つ以上選んでください。', 'tls_config');
  }
}

const HOSTNAME_PATTERN = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const IPV4_PATTERN = /^(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)){3}$/;
const IPV6_CHARS = /^[0-9A-Fa-f:.]+$/;

// 転送先に書けるアドレス（IP アドレスかホスト名）。IPv6 は文字種だけを見る
export function isRemoteAddr(addr: string): boolean {
  return IPV4_PATTERN.test(addr) || (addr.includes(':') && IPV6_CHARS.test(addr)) || HOSTNAME_PATTERN.test(addr);
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

// `*.example.com` は 1 階層だけ、`**.example.com` は 1 階層以上（何階層でも。example.com 自体は含まない）のワイルドカード
// （rproxy の valid_pattern と同じ）
export function isServerNamePattern(pattern: string): boolean {
  const name = pattern.startsWith('**.') ? pattern.slice(3) : pattern.startsWith('*.') ? pattern.slice(2) : pattern;
  return name.length > 0 && name.length <= 253
    && name.split('.').every((l) => l.length > 0 && l.length <= 63 && /^[A-Za-z0-9-]+$/.test(l));
}

// フォームのサーバ名の欄（カンマか空白で区切って複数）を名前の配列にする
export function splitServerNames(text: string): string[] {
  return text.split(/[\s,]+/).map((n) => n.trim()).filter((n) => n !== '');
}

function invalid(message: string): TlsError {
  return new TlsError(message, 'invalid');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// rproxy は未知のキーを拒否する（DB の options も deny_unknown_fields で読む）ので、ここでも拒否する
function checkKeys(obj: Record<string, unknown>, allowed: string[], where: string): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw invalid(`${where} に不明な項目があります: ${unknown.join(', ')}`);
}

// 空文字は「指定なし」として扱う
function optionalString(value: unknown, where: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalid(`${where} は文字列で指定してください。`);
  const s = value.trim();
  return s === '' ? undefined : s;
}

function requiredString(value: unknown, where: string): string {
  const s = optionalString(value, where);
  if (s === undefined) throw invalid(`${where} を指定してください。`);
  return s;
}

function optionalBool(value: unknown, where: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw invalid(`${where} は true か false で指定してください。`);
  return value;
}

function list(value: unknown, where: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${where} は配列で指定してください。`);
  return value;
}

// rproxy の証明書の API の名前（docs/API.md「証明書の API」）
export const CERT_NAME_PATTERN = /^[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?$/;

// 入力の形を確かめて、既定値の項目を省いた形に揃える。組み合わせは checkTls で確かめる
export function normalizeTls(input: unknown): TlsSpec {
  if (input === undefined || input === null) return { ...DEFAULT_TLS };
  if (!isObject(input)) throw invalid('TLS の設定の形式が不正です。');
  checkKeys(input, ['mode', 'routes', 'certificates', 'client_auth', 'alpn', 'upstream', 'unmatched', 'options', 'dtls_engine'], 'tls');

  const mode = input.mode ?? 'passthrough';
  if (!TLS_MODES.includes(mode as TlsMode)) throw invalid('TLS のモードは passthrough / sni / terminate から選んでください。');
  const tls: TlsSpec = { mode: mode as TlsMode };

  const routes = list(input.routes, 'tls.routes').map((r): TlsRoute => {
    if (!isObject(r)) throw invalid('サーバ名ごとの転送先の形式が不正です。');
    checkKeys(r, ['server_name', 'server_names', 'remote_addr', 'remote_port', 'passthrough', 'targets', 'balance', 'upstream', 'source_ip'], 'tls.routes');
    // 名前ごとの複数の宛先（rproxy の #234）：remote_addr / remote_port の代わりに targets と balance
    const targets = r.targets === undefined || r.targets === null ? [] : normalizeTargets(r.targets);
    const hasRemote = (r.remote_addr !== undefined && r.remote_addr !== null && r.remote_addr !== '')
      || (r.remote_port !== undefined && r.remote_port !== null && r.remote_port !== 0);
    if (targets.length > 0 && hasRemote) {
      throw new TlsError('サーバ名ごとの転送先には、転送先（remote_addr / remote_port）か複数の宛先（targets）のどちらか一方を指定してください。', 'tls_config');
    }
    const balance = normalizeBalance(r.balance);
    if (targets.length === 0 && balance !== DEFAULT_BALANCE) {
      throw new TlsError('サーバ名ごとの振り分け方（balance）は、複数の宛先（targets）を指定したときだけ使えます。', 'tls_config');
    }
    const remotePort = r.remote_port;
    if (targets.length === 0 && !isPort(remotePort)) throw invalid('サーバ名ごとの転送先のポート番号は1から65535の範囲で指定してください。');
    const hasOne = r.server_name !== undefined && r.server_name !== null;
    const hasMany = r.server_names !== undefined && r.server_names !== null;
    if (hasOne === hasMany) {
      throw new TlsError('サーバ名ごとの転送先には、サーバ名（server_name）か複数のサーバ名（server_names）のどちらか一方を指定してください。', 'tls_config');
    }
    if (r.passthrough !== undefined && r.passthrough !== null && typeof r.passthrough !== 'boolean') {
      throw invalid('passthrough は true か false で指定してください。');
    }
    // キーの順番は rproxy の応答（server_name / server_names, remote_addr, remote_port, passthrough）に揃える
    const names: Pick<TlsRoute, 'server_name' | 'server_names'> = hasOne
      ? { server_name: requiredString(r.server_name, 'サーバ名').toLowerCase() }
      : {
        server_names: list(r.server_names, 'tls.routes.server_names').map((n) => requiredString(n, 'サーバ名').toLowerCase()),
      };
    if (names.server_names !== undefined && names.server_names.length === 0) {
      throw new TlsError('複数のサーバ名（server_names）には 1 つ以上の名前を指定してください。', 'tls_config');
    }
    // この名前の転送先への TLS（rproxy-api v0.4.7、BackendTLSPolicy）。{}（平文）と省略（ルールの upstream）は意味が違うので、空でも残す
    const upstream = r.upstream === undefined || r.upstream === null ? undefined : normalizeUpstream(r.upstream, 'tls.routes.upstream');
    const sourceIp = normalizeRouteSourceIp(r.source_ip);
    // キーの順番は rproxy の応答（…, passthrough, targets, balance, upstream, source_ip）に揃える
    return {
      ...names,
      ...(targets.length === 0 ? { remote_addr: requiredString(r.remote_addr, 'サーバ名ごとの転送先のアドレス'), remote_port: remotePort as number } : {}),
      ...(r.passthrough === true ? { passthrough: true } : {}),
      ...(targets.length > 0 ? { targets: targets } : {}),
      ...(targets.length > 0 && balance !== DEFAULT_BALANCE ? { balance: balance } : {}),
      ...(upstream !== undefined ? { upstream: upstream } : {}),
      ...(sourceIp !== undefined ? { source_ip: sourceIp } : {}),
    };
  });
  if (routes.length > 0) tls.routes = routes;

  const certificates = list(input.certificates, 'tls.certificates').map((c): TlsCertificate => {
    if (!isObject(c)) throw invalid('証明書の指定の形式が不正です。');
    checkKeys(c, ['cert', 'cert_file', 'chain_file', 'key_file', 'acme', 'domains'], 'tls.certificates');
    // rproxy の証明書の API に登録した証明書の名前（rproxy-api v0.4.2、features.cert_store）。ファイル・ACME とは一緒に書けない
    const certName = optionalString(c.cert, '証明書の名前');
    if (certName !== undefined) {
      const others = [c.cert_file, c.chain_file, c.key_file, c.acme].some((f) => optionalString(f, '証明書のファイル') !== undefined)
        || list(c.domains, 'tls.certificates.domains').length > 0;
      if (others) throw new TlsError('登録済みの証明書（cert）には、ファイル・ACME を一緒に指定できません。', 'tls_config');
      if (!CERT_NAME_PATTERN.test(certName)) throw invalid(`証明書の名前 ${certName} は英小文字・数字と . _ - で書いてください（rproxy の証明書の API の名前）。`);
      return { cert: certName };
    }
    // ACME（v0.3）：ファイルの代わりに resolver の名前と名前の一覧。ファイルとは一緒に書けない（rproxy と同じく tls_config）
    const acme = optionalString(c.acme, 'ACME の resolver');
    if (acme !== undefined) {
      const hasFiles = [c.cert_file, c.chain_file, c.key_file].some((f) => optionalString(f, '証明書のファイル') !== undefined);
      if (hasFiles) throw new TlsError('ACME の証明書には証明書・中間 CA・秘密鍵のファイルを指定できません。', 'tls_config');
      // CA が見る形（小文字、末尾の . なし。rproxy の normalize_name）にして、重なりを除く
      const domains = [...new Set(list(c.domains, 'tls.certificates.domains')
        .map((d) => trimEndChar(requiredString(d, 'ACME の証明書の名前'), '.').toLowerCase()))];
      if (domains.length === 0) throw new TlsError('ACME の証明書には名前（domains）を 1 つ以上指定してください。', 'tls_config');
      if (domains.length > 100) throw invalid('ACME の証明書に入れられる名前は 100 個までです。');
      // キーの順番は rproxy の応答（acme, domains）に揃える
      return { acme: acme, domains: domains };
    }
    if (list(c.domains, 'tls.certificates.domains').length > 0) {
      throw new TlsError('証明書の名前（domains）は ACME（acme）と一緒にだけ指定できます。', 'tls_config');
    }
    // キーの順番も rproxy の応答（cert_file, chain_file, key_file）に揃える
    const certFile = requiredString(c.cert_file, '証明書のファイル');
    const chain = optionalString(c.chain_file, '中間 CA のファイル');
    const keyFile = requiredString(c.key_file, '秘密鍵のファイル');
    return chain === undefined
      ? { cert_file: certFile, key_file: keyFile }
      : { cert_file: certFile, chain_file: chain, key_file: keyFile };
  });
  if (certificates.length > 0) tls.certificates = certificates;

  if (input.client_auth !== undefined && input.client_auth !== null) {
    if (!isObject(input.client_auth)) throw invalid('クライアント認証の設定の形式が不正です。');
    checkKeys(input.client_auth, ['mode', 'ca_file', 'chain_file'], 'tls.client_auth');
    const authMode = input.client_auth.mode ?? 'none';
    if (!CLIENT_AUTH_MODES.includes(authMode as ClientAuthMode)) {
      throw invalid('クライアント認証は none / optional / required から選んでください。');
    }
    const ca = optionalString(input.client_auth.ca_file, 'クライアント認証の CA ファイル');
    const chain = optionalString(input.client_auth.chain_file, 'クライアント証明書の中間 CA のファイル');
    // none でも chain_file があれば残して、checkTls で組み合わせの誤り（tls_config）にする（rproxy と同じ）
    if (authMode !== 'none' || chain !== undefined) {
      const auth: TlsClientAuth = { mode: authMode as ClientAuthMode };
      if (ca !== undefined && authMode !== 'none') auth.ca_file = ca;
      if (chain !== undefined) auth.chain_file = chain;
      tls.client_auth = auth;
    }
  }

  const alpn = list(input.alpn, 'tls.alpn').map((a) => {
    const s = requiredString(a, 'ALPN');
    if (s.length > 255) throw invalid('ALPN のプロトコル名が長すぎます。');
    return s;
  });
  if (alpn.length > 0) tls.alpn = alpn;

  if (input.upstream !== undefined && input.upstream !== null) {
    const upstream = normalizeUpstream(input.upstream, 'tls.upstream');
    if (Object.keys(upstream).length > 0) tls.upstream = upstream;
  }

  // 既定の default は省く（rproxy の応答には常に含まれる）
  const unmatched = input.unmatched ?? 'default';
  if (unmatched !== 'default' && unmatched !== 'reject') {
    throw invalid('どのサーバ名にも一致しない接続の扱い（unmatched）は default か reject で指定してください。');
  }
  if ((unmatched as TlsUnmatched) === 'reject') tls.unmatched = 'reject';

  // TLS のオプション（v0.3）。空なら省く
  if (input.options !== undefined && input.options !== null) {
    if (!isObject(input.options)) throw invalid('TLS のオプションの形式が不正です。');
    checkKeys(input.options, ['min_version', 'cipher_suites'], 'tls.options');
    const options: TlsOptions = {};
    const minVersion = optionalString(input.options.min_version, 'TLS の最小バージョン');
    if (minVersion !== undefined) {
      if (minVersion !== '1.2' && minVersion !== '1.3') {
        throw new TlsError('TLS の最小バージョン（min_version）は 1.2 か 1.3 で指定してください。', 'tls_config');
      }
      options.min_version = minVersion;
    }
    const suites = list(input.options.cipher_suites, 'tls.options.cipher_suites').map((c) => requiredString(c, '暗号スイート'));
    if (suites.length > 0) options.cipher_suites = suites;
    if (Object.keys(options).length > 0) tls.options = options;
  }

  // DTLS の終端の実装（rproxy-api v0.5.0）。書いたときだけ残す（省略は rproxy の既定。webrtc を書いたものと省略は違う）。
  // 非推奨の値（webrtc。rproxy-api v0.5.3）も通す（rproxy も読むので、書いた今のルールを読み・保存できるように）
  const dtlsEngine = optionalString(input.dtls_engine, 'DTLS の実装（dtls_engine）');
  if (dtlsEngine !== undefined) {
    if (!DTLS_ENGINES.includes(dtlsEngine as DtlsEngine)) {
      throw new TlsError(`DTLS の実装（dtls_engine）は ${DTLS_ENGINES.join(' / ')} から選んでください: ${dtlsEngine}`, 'tls_config');
    }
    tls.dtls_engine = dtlsEngine as DtlsEngine;
  }

  return tls;
}

// 転送先への TLS（ルールの tls.upstream と tls.routes[].upstream で同じ形。rproxy の Upstream）。
// 既定値（false・空欄）の項目は省く。キーの順番は rproxy の応答（tls, server_name, ca_file, insecure_skip_verify, cert_file, chain_file, key_file, dtls_engine）に揃える
export function normalizeUpstream(value: unknown, where: string): TlsUpstream {
  if (!isObject(value)) throw invalid('転送先の TLS の設定の形式が不正です。');
  const u = value;
  checkKeys(u, ['tls', 'server_name', 'ca_file', 'insecure_skip_verify', 'cert_file', 'chain_file', 'key_file', 'dtls_engine'], where);
  const upstream: TlsUpstream = {};
  if (optionalBool(u.tls, 'upstream.tls')) upstream.tls = true;
  const serverName = optionalString(u.server_name, '転送先のサーバ名');
  if (serverName !== undefined) upstream.server_name = serverName;
  const ca = optionalString(u.ca_file, '転送先の CA ファイル');
  if (ca !== undefined) upstream.ca_file = ca;
  if (optionalBool(u.insecure_skip_verify, 'upstream.insecure_skip_verify')) upstream.insecure_skip_verify = true;
  const cert = optionalString(u.cert_file, '転送先へのクライアント証明書');
  if (cert !== undefined) upstream.cert_file = cert;
  const chain = optionalString(u.chain_file, '転送先へのクライアント証明書の中間 CA');
  if (chain !== undefined) upstream.chain_file = chain;
  const key = optionalString(u.key_file, '転送先へのクライアント証明書の秘密鍵');
  if (key !== undefined) upstream.key_file = key;
  // 転送先への DTLS の実装（rproxy-api v0.5.2）。書いたときだけ残す（省略は rproxy の既定。どのルールで書けるかは checkTls）。
  // 非推奨の値（webrtc。rproxy-api v0.5.3）も通す
  const engine = optionalString(u.dtls_engine, '転送先への DTLS の実装（upstream.dtls_engine）');
  if (engine !== undefined) {
    if (!DTLS_ENGINES.includes(engine as DtlsEngine)) {
      throw new TlsError(`転送先への DTLS の実装（upstream.dtls_engine）は ${DTLS_ENGINES.join(' / ')} から選んでください: ${engine}`, 'tls_config');
    }
    upstream.dtls_engine = engine as DtlsEngine;
  }
  return upstream;
}

// tls.routes[].source_ip（rproxy-api v0.4.13、#297）。省略・null・'' は「ルールと同じ」。transparent はルールの単位だけ（rproxy も unsupported）
export function normalizeRouteSourceIp(value: unknown): RouteSourceIp | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === 'transparent') {
    throw new TlsError('サーバ名ごとの送信元 IP の渡し方に transparent は選べません（透過のソケットとルーティングはルールの単位で用意するため。ルールの source_ip で選んでください）。', 'unsupported');
  }
  if (!ROUTE_SOURCE_IPS.includes(value as RouteSourceIp)) {
    throw invalid('サーバ名ごとの送信元 IP の渡し方（source_ip）は proxy / proxy_v1 / proxy_v2 から選んでください。');
  }
  return value as RouteSourceIp;
}

export function normalizeStartTls(value: unknown): StartTls | null {
  if (value === undefined || value === null || value === '') return null;
  if (!STARTTLS_PROTOCOLS.includes(value as StartTls)) throw invalid('STARTTLS は smtp / imap / pop3 から選んでください。');
  return value as StartTls;
}

// STARTTLS を必須にしないことを選べるのは SMTP だけ（IMAP / POP3 では rproxy が常に必須にする）
export function normalizeStartTlsRequired(value: unknown, starttls: StartTls | null): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'boolean') throw invalid('starttlsRequired は true か false で指定してください。');
  return starttls === 'smtp' ? value : true;
}

export function isDefaultTls(tls: TlsSpec): boolean {
  return tls.mode === 'passthrough' && Object.keys(tls).length === 1;
}

// 組み合わせを確かめる。portCount はポート範囲のポート数（単一ポートなら 1）。http は L7（ルールの http）のルールか
export function checkTls(protocol: Protocol, tls: TlsSpec, starttls: StartTls | null, portCount: number, http = false): void {
  const certificates = tls.certificates ?? [];
  const routes = tls.routes ?? [];
  if (tls.mode === 'terminate' && certificates.length === 0) {
    throw new TlsError('終端（terminate）には証明書と秘密鍵を 1 組以上指定してください。', 'tls_config');
  }
  if (tls.mode !== 'terminate' && certificates.length > 0) {
    throw new TlsError('証明書は終端（terminate）でのみ使います。', 'tls_config');
  }
  if (tls.mode === 'passthrough' && routes.length > 0) {
    throw new TlsError('サーバ名ごとの転送先は sni か terminate でのみ使えます。', 'tls_config');
  }
  if (tls.mode !== 'terminate' && (tls.client_auth || tls.upstream || tls.alpn)) {
    throw new TlsError('クライアント認証・ALPN・転送先の TLS は終端（terminate）でのみ使えます。', 'tls_config');
  }
  if (tls.mode !== 'terminate' && tls.options) {
    throw new TlsError('TLS のオプションは終端（terminate）でのみ使えます。', 'tls_config');
  }
  checkTlsOptions(protocol, tls.options);
  // DTLS の実装は udp の terminate だけ（rproxy の validate と同じ。tls_config）
  if (tls.dtls_engine !== undefined && (protocol !== 'udp' || tls.mode !== 'terminate')) {
    throw new TlsError('DTLS の実装（dtls_engine）は、UDP の終端（terminate。DTLS）のルールでだけ指定できます。', 'tls_config');
  }
  // 転送先への DTLS の実装は udp の terminate で upstream.tls: true のときだけ（rproxy の validate と同じ。tls_config）
  if (tls.upstream?.dtls_engine !== undefined && (protocol !== 'udp' || tls.mode !== 'terminate' || tls.upstream.tls !== true)) {
    throw new TlsError('転送先への DTLS の実装（upstream.dtls_engine）は、UDP の終端（terminate）で転送先へ DTLS で再暗号化する（upstream.tls）ルールでだけ指定できます。', 'tls_config');
  }
  // ACME の証明書は tcp の terminate だけ（rproxy も udp は tls_config で断る）
  if (protocol === 'udp' && certificates.some((c) => c.acme !== undefined)) {
    throw new TlsError('ACME の証明書は TCP のルールでだけ使えます（DTLS では証明書のファイルを指定してください）。', 'tls_config');
  }
  if (tls.client_auth && tls.client_auth.mode !== 'none' && !tls.client_auth.ca_file) {
    throw new TlsError('クライアント証明書を検証するには CA ファイル（ルート CA）を指定してください。', 'tls_config');
  }
  if (tls.client_auth && tls.client_auth.mode === 'none' && tls.client_auth.chain_file !== undefined) {
    throw new TlsError('クライアント証明書の中間 CA は、クライアント証明書を検証する（optional / required）ときだけ指定できます。', 'tls_config');
  }
  if (tls.upstream && (tls.upstream.cert_file === undefined) !== (tls.upstream.key_file === undefined)) {
    throw new TlsError('転送先へのクライアント証明書と秘密鍵は両方とも指定してください。', 'tls_config');
  }
  if (tls.upstream && tls.upstream.chain_file !== undefined && tls.upstream.cert_file === undefined) {
    throw new TlsError('転送先へのクライアント証明書の中間 CA は、クライアント証明書と一緒に指定してください。', 'tls_config');
  }
  if (protocol === 'udp' && tls.alpn) {
    throw new TlsError('ALPN は TCP でのみ使えます。', 'tls_config');
  }
  for (const route of routes) {
    const names = routeNames(route);
    for (const name of names) {
      if (!isServerNamePattern(name)) {
        throw new TlsError(`サーバ名の形式が不正です: ${name}`, 'tls_config');
      }
    }
    if (route.targets && route.targets.length > 0) {
      // ポート範囲では各宛先のポートも同じだけずれる
      for (const [i, t] of route.targets.entries()) {
        if (t.port + portCount - 1 > 65535) throw invalid(`${names.join(', ')} の宛先 ${i + 1} のポートにポート範囲の長さを足すと 65535 を超えます。`);
      }
    } else {
      if (!isRemoteAddr(route.remote_addr ?? '')) {
        throw invalid(`サーバ名ごとの転送先には IP アドレスかホスト名を指定してください: ${route.remote_addr ?? ''}`);
      }
      // ポート範囲では routes の remote_port も同じだけずれる
      if ((route.remote_port ?? 0) + portCount - 1 > 65535) {
        throw invalid(`${names.join(', ')} の転送先ポートにポート範囲の長さを足すと 65535 を超えます。`);
      }
    }
    if (route.passthrough && protocol === 'udp') {
      throw new TlsError('「終端しない（passthrough）」は TCP のルールでだけ指定できます（UDP の sni ではすべての名前が終端されずに流れます）。', 'tls_config');
    }
    if (route.passthrough && tls.mode !== 'terminate') {
      throw new TlsError('「終端しない（passthrough）」は終端（terminate）のルールでだけ指定できます（sni ではすべての名前が終端されずに流れます）。', 'tls_config');
    }
    if (route.passthrough && starttls !== null) {
      throw new TlsError('STARTTLS のルールでは「終端しない（passthrough）」を使えません。', 'tls_config');
    }
    if (http && !route.passthrough) {
      throw new TlsError('L7（HTTP）のルールでは、サーバ名ごとの転送先は「終端しない（passthrough）」ものだけ使えます（ほかの名前は L7 のルートで振り分けます）。', 'tls_config');
    }
    // route ごとの source_ip（rproxy の check_route_source_ip と同じ規則・コード）
    if (route.source_ip !== undefined) {
      if (!routeRelaysAtL4(tls.mode, route)) {
        throw new TlsError(`${names.join(', ')}: 送信元 IP の渡し方は、TLS を終端しないサーバ名（「終端しない」にした名前か、sni のルール）にだけ指定できます（rproxy が終端する名前はルールの source_ip を使います）。`, 'unsupported');
      }
      if (protocol === 'udp' && route.source_ip === 'proxy_v1') {
        throw new TlsError(`${names.join(', ')}: PROXY protocol v1 は TCP でだけ使えます（UDP では proxy_v2 を選んでください）。`, 'unsupported');
      }
    }
    // route ごとの upstream（rproxy の validate の tls.routes[].upstream と同じ規則。どれも tls_config）
    if (route.upstream !== undefined) {
      if (!routeTakesUpstream(protocol, tls.mode, route)) {
        throw new TlsError(`${names.join(', ')}: 転送先への TLS は、TCP の終端（terminate）のルールで rproxy が終端するサーバ名（「終端しない」にしていない名前）にだけ指定できます。`, 'tls_config');
      }
      if ((route.upstream.cert_file === undefined) !== (route.upstream.key_file === undefined)) {
        throw new TlsError(`${names.join(', ')}: 転送先へのクライアント証明書と秘密鍵は両方とも指定してください。`, 'tls_config');
      }
      if (route.upstream.chain_file !== undefined && route.upstream.cert_file === undefined) {
        throw new TlsError(`${names.join(', ')}: 転送先へのクライアント証明書の中間 CA は、クライアント証明書と一緒に指定してください。`, 'tls_config');
      }
      // route は tcp なので DTLS の実装は書けない（rproxy も tls_config）
      if (route.upstream.dtls_engine !== undefined) {
        throw new TlsError(`${names.join(', ')}: 転送先への DTLS の実装（upstream.dtls_engine）は UDP のルールの項目です（サーバ名ごとの転送先には指定できません）。`, 'tls_config');
      }
    }
  }
  // rproxy の check_http_tls と同じ：L7 は転送先の URL（https://）で TLS を決めるので tls.upstream.tls は使わない（#187。検証・クライアント証明書の項目は使う）
  if (http && tls.upstream?.tls) {
    throw new TlsError('L7（HTTP）のルールでは「転送先へ TLS で再暗号化する」（tls.upstream.tls）を使えません。https:// の転送先へは URL で TLS を使うので、検証とクライアント証明書の項目だけを指定してください。', 'tls_config');
  }
  if (http && tls.unmatched === 'reject') {
    throw new TlsError('L7（HTTP）のルールでは「一致しない接続を切断する（unmatched: reject）」を使えません（一致しない名前は L7 の「一致しないとき」で扱います）。', 'tls_config');
  }
  if (starttls !== null && (protocol !== 'tcp' || tls.mode !== 'terminate')) {
    throw new TlsError('STARTTLS は TCP で終端（terminate）のときだけ使えます。', 'tls_config');
  }
  // UDP は sni だけが名前を読んでから転送先を選ぶ（DTLS の終端は名前で振り分けない）
  if (tls.unmatched !== undefined && tls.unmatched !== 'default'
    && ((protocol === 'udp' && tls.mode !== 'sni') || tls.mode === 'passthrough' || routes.length === 0)) {
    throw new TlsError('どのサーバ名にも一致しない接続を切断する（unmatched: reject）のは、sni（TCP / UDP）か TCP の終端（terminate）で、サーバ名ごとの転送先があるときだけ指定できます。', 'tls_config');
  }
}

// allow_from（接続を許可する送信元）。CIDR か単一の IP の配列で、最大 64 件。正規化した形（10.0.0.5 → 10.0.0.5/32）にする
export function normalizeAllowFrom(value: unknown): string[] {
  const items = list(value, 'allow_from').map((v) => {
    if (typeof v !== 'string') throw invalid('接続を許可する送信元は文字列（CIDR か IP アドレス）で指定してください。');
    return v;
  });
  const r = checkAllowFrom(items);
  if (!r.ok) throw invalid(r.error);
  return r.value;
}

// ポート範囲のポート数。範囲の終わりが不正なら TlsError（invalid）
export function portCount(srcPort: number, srcPortEnd: number | null, distPort: number, maxRangePorts?: number): number {
  if (srcPortEnd === null) return 1;
  if (srcPortEnd < srcPort) throw invalid('ポート範囲の終わりは開始ポート以上にしてください。');
  const count = srcPortEnd - srcPort + 1;
  if (maxRangePorts !== undefined && count > maxRangePorts) {
    throw invalid(`ポート範囲は 1 ルールで ${maxRangePorts} ポートまでです。`);
  }
  if (distPort + count - 1 > 65535) throw invalid('転送先ポートにポート範囲の長さを足すと 65535 を超えます。');
  return count;
}

// 宛先を複数にしたとき（rproxy v0.3.3 の targets / balance / health_check）。targets が空なら単一の宛先
export interface Balancing {
  targets: Target[];
  balance: Balance;
  healthCheck: HealthCheck | null;
}

export const NO_BALANCING: Balancing = { targets: [], balance: DEFAULT_BALANCE, healthCheck: null };

// 宛先は最大 64 件（rproxy と同じ上限の目安）
export const MAX_TARGETS = 64;

const DURATION_PATTERN = /^[0-9]+(ms|s|m|h)$/;

// targets の 1 件ずつを確かめ、既定値（weight 1、backup false）を省いた形に揃える
export function normalizeTargets(value: unknown): Target[] {
  const items = list(value, 'targets');
  if (items.length > MAX_TARGETS) throw invalid(`宛先は ${MAX_TARGETS} 件までです。`);
  const targets = items.map((t, i): Target => {
    const where = `宛先 ${i + 1}`;
    if (!isObject(t)) throw invalid(`${where} の形式が不正です。`);
    checkKeys(t, ['addr', 'port', 'weight', 'backup', 'max_connections'], 'targets');
    const addr = requiredString(t.addr, `${where} のアドレス`);
    if (!isRemoteAddr(addr)) throw invalid(`${where} には IP アドレスかホスト名を指定してください。`);
    if (!isPort(t.port)) throw invalid(`${where} のポート番号は1から65535の範囲で指定してください。`);
    const target: Target = { addr: addr, port: t.port };
    if (t.weight !== undefined && t.weight !== null) {
      if (typeof t.weight !== 'number' || !Number.isInteger(t.weight) || t.weight < 1 || t.weight > 1000) {
        throw invalid(`${where} の重みは1から1000の整数で指定してください。`);
      }
      if (t.weight !== 1) target.weight = t.weight;
    }
    if (optionalBool(t.backup, `${where} の backup`)) target.backup = true;
    const max = normalizeMaxConnections(t.max_connections, where);
    if (max !== undefined) target.max_connections = max;
    return target;
  });
  if (targets.length > 0 && targets.every((t) => t.backup)) {
    throw invalid('予備（backup）でない宛先を 1 件以上指定してください。');
  }
  return targets;
}

// 宛先ごとの上限（rproxy v0.4.19 の targets[].max_connections・servers[].max_connections。#341）の最大（rproxy の u32）
export const MAX_TARGET_CONNECTIONS = 4294967295;

// 宛先ごとの上限を確かめる（rproxy と同じく 1 以上の整数。省略・null は上限なし）
export function normalizeMaxConnections(value: unknown, where: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_TARGET_CONNECTIONS) {
    throw invalid(`${where} の同時接続の上限は1以上の整数で指定してください。`);
  }
  return value;
}

export function normalizeBalance(value: unknown): Balance {
  if (value === undefined || value === null || value === '') return DEFAULT_BALANCE;
  if (!BALANCES.includes(value as Balance)) throw invalid('振り分け方は round_robin / least_conn / failover から選んでください。');
  return value as Balance;
}

export function normalizeHealthCheck(value: unknown): HealthCheck | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw invalid('ヘルスチェックの設定の形式が不正です。');
  checkKeys(value, ['interval', 'timeout', 'port'], 'health_check');
  const hc: HealthCheck = {};
  for (const [key, label] of [['interval', '間隔'], ['timeout', 'タイムアウト']] as const) {
    const v = optionalString(value[key], `ヘルスチェックの${label}`);
    if (v === undefined) continue;
    if (!DURATION_PATTERN.test(v)) throw invalid(`ヘルスチェックの${label}は 10s・500ms・1m のように指定してください。`);
    hc[key] = v;
  }
  if (value.port !== undefined && value.port !== null) {
    if (!isPort(value.port)) throw invalid('ヘルスチェックのポート番号は1から65535の範囲で指定してください。');
    hc.port = value.port;
  }
  return hc;
}

// 宛先の組み合わせを確かめる（ポート範囲では各宛先のポートも範囲の長さだけずれる）
export function checkBalancing(protocol: Protocol, b: Balancing, portCount: number): void {
  if (b.targets.length === 0) {
    if (b.healthCheck !== null) throw invalid('ヘルスチェックは宛先を複数にしたときだけ使えます。');
    return;
  }
  for (const [i, t] of b.targets.entries()) {
    if (t.port + portCount - 1 > 65535) throw invalid(`宛先 ${i + 1} のポートにポート範囲の長さを足すと 65535 を超えます。`);
  }
  if (protocol === 'udp' && b.healthCheck !== null && b.healthCheck.port === undefined) {
    throw invalid('UDP のルールのヘルスチェックには、確かめる TCP のポートを指定してください。');
  }
}

// 追加の待ち受けアドレス（rproxy の extra_listen_addrs）。IP アドレスだけで最大 16 件、待ち受けアドレス（listenAddr）と重ならない。
// rproxy の応答と比べられるように、IPv6 は圧縮表記、IPv4-mapped は IPv4 にする
export function normalizeExtraListenAddrs(value: unknown, listenAddr?: string): string[] {
  const items = list(value, 'extra_listen_addrs').map((v) => {
    if (typeof v !== 'string') throw invalid('追加の待ち受けアドレスは文字列（IP アドレス）で指定してください。');
    const parsed = v.includes('/') ? null : parseCidr(v);
    if (!parsed || !parsed.ok) throw invalid(`追加の待ち受けアドレスには IP アドレスを指定してください: ${v}`);
    return parsed.value.replace(/\/\d+$/, '');
  });
  if (items.length > MAX_EXTRA_LISTEN_ADDRS) throw invalid(`追加の待ち受けアドレスは ${MAX_EXTRA_LISTEN_ADDRS} 件までです。`);
  const main = listenAddr !== undefined && listenAddr !== '' ? parseCidr(listenAddr) : null;
  const mainValue = main && main.ok ? main.value.replace(/\/\d+$/, '') : null;
  const seen = new Set<string>();
  for (const a of items) {
    if (a === mainValue) throw invalid(`追加の待ち受けアドレスが待ち受けアドレスと同じです: ${a}`);
    if (seen.has(a)) throw invalid(`追加の待ち受けアドレスが重複しています: ${a}`);
    seen.add(a);
  }
  return items;
}

// DB の options 列（{"tls", "starttls", "starttls_required", "allow_from", "http", "crowdsec", "targets", "balance", "health_check",
// "extra_listen_addrs"} の JSON）。
// 既定のままなら null を保存する。allow_from は空なら、http は null なら、crowdsec は false なら省く。
// targets は空なら省き、balance（既定の round_robin は省く）と health_check は targets があるときだけ書く。
// rproxy は deny_unknown_fields で読むので、これ以外のキーを入れてはいけない
// （crowdsec は rproxy v0.3.2、targets / balance / health_check / extra_listen_addrs は v0.3.3 から。extra_listen_addrs は空なら省く）
// enabled は UI での一時停止（false のときだけ保存する。rproxy は起動時にその行を作らない。rproxy の API には送らない）
// v0.4 の labels・limits・bandwidth・geoip・outlier_detection は rproxy の API と同じ形で、使うときだけ書く（rproxy v0.4 から読める）
export const OPTIONS_KEYS = ['tls', 'starttls', 'starttls_required', 'allow_from', 'http', 'crowdsec', 'targets', 'balance', 'health_check', 'extra_listen_addrs', 'enabled', ...V04_KEYS];

export function optionsJson(
  tls: TlsSpec,
  starttls: StartTls | null,
  starttlsRequired: boolean,
  allowFrom: string[] = [],
  http: HttpSpec | null = null,
  crowdsec = false,
  balancing: Balancing = NO_BALANCING,
  extraListenAddrs: string[] = [],
  enabled = true,
  v04: V04Settings = {},
): string | null {
  const multi = balancing.targets.length > 0;
  const extra = v04Fields(v04);
  if (isDefaultTls(tls) && starttls === null && allowFrom.length === 0 && http === null && !crowdsec && !multi && extraListenAddrs.length === 0 && enabled
    && Object.keys(extra).length === 0) {
    return null;
  }
  return JSON.stringify({
    tls: tls,
    starttls: starttls,
    starttls_required: starttlsRequired,
    ...(allowFrom.length > 0 ? { allow_from: allowFrom } : {}),
    ...(http !== null ? { http: http } : {}),
    ...(crowdsec ? { crowdsec: true } : {}),
    ...(multi ? { targets: balancing.targets } : {}),
    ...(multi && balancing.balance !== DEFAULT_BALANCE ? { balance: balancing.balance } : {}),
    ...(multi && balancing.healthCheck !== null ? { health_check: balancing.healthCheck } : {}),
    ...(extraListenAddrs.length > 0 ? { extra_listen_addrs: extraListenAddrs } : {}),
    ...(enabled ? {} : { enabled: false }),
    ...extra,
  });
}

// options の enabled（UI での一時停止）。省略は true
export function normalizeEnabled(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'boolean') throw invalid('enabled は true か false で指定してください。');
  return value;
}

// ルールの crowdsec（L4 で CrowdSec の判定に入っている接続元を切る）。省略は false
export function normalizeCrowdsec(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw invalid('crowdsec は true か false で指定してください。');
  return value;
}

// L7 の設定（ルールの http）。中身は rproxy が検証するので、オブジェクトであることだけを確かめる
export function normalizeHttp(value: unknown): HttpSpec | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw invalid('L7 の設定（http）の形式が不正です。');
  return value;
}

export interface RuleOptions {
  tls: TlsSpec;
  starttls: StartTls | null;
  starttlsRequired: boolean;
  allowFrom: string[];
  http: HttpSpec | null;
  crowdsec: boolean;
  balancing: Balancing;
  extraListenAddrs: string[];
  // false なら UI で一時停止中（rproxy には作らない）
  enabled: boolean;
  // v0.4 の項目（ないものは省く）
  v04: V04Settings;
}

// options 列を読む。ドライバによっては JSON がオブジェクトで返るので両方を受け付ける
export function parseOptions(value: unknown): RuleOptions {
  const empty = (): RuleOptions => ({
    tls: { ...DEFAULT_TLS }, starttls: null, starttlsRequired: true, allowFrom: [], http: null, crowdsec: false, balancing: { ...NO_BALANCING },
    extraListenAddrs: [],
    enabled: true,
    v04: {},
  });
  if (value === undefined || value === null || value === '') return empty();
  const data = typeof value === 'string' ? JSON.parse(value) : value;
  if (data === null) return empty();
  if (!isObject(data)) throw invalid('options 列の形式が不正です。');
  // rproxy と同じく未知のキーは拒否する
  checkKeys(data, OPTIONS_KEYS, 'options');
  const starttls = normalizeStartTls(data.starttls);
  return {
    tls: normalizeTls(data.tls),
    starttls: starttls,
    starttlsRequired: normalizeStartTlsRequired(data.starttls_required, starttls),
    allowFrom: normalizeAllowFrom(data.allow_from),
    http: normalizeHttp(data.http),
    crowdsec: normalizeCrowdsec(data.crowdsec),
    balancing: {
      targets: normalizeTargets(data.targets),
      balance: normalizeBalance(data.balance),
      healthCheck: normalizeHealthCheck(data.health_check),
    },
    extraListenAddrs: normalizeExtraListenAddrs(data.extra_listen_addrs),
    enabled: normalizeEnabled(data.enabled),
    v04: normalizeV04(data, undefined, data.http !== undefined && data.http !== null),
  };
}
