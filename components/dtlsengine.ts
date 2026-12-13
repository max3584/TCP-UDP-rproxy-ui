// udp の terminate（DTLS の終端）の実装の選択（rproxy-api v0.5.0 の tls.dtls_engine、features.dtls_engines・dtls_engine_default）。
// React に依存しない（RuleForm と tests/dtlsengine.test.ts）。
// v0.4 の rproxy はこの項目を知らない（tls の知らない項目として断る）ので、rproxy が features.dtls_engines を返すときだけ選ばせ、
// 利用者が選んだときだけ書く（「既定」なら書かない。rproxy の既定に任せる）。
// 転送先への DTLS の実装（rproxy-api v0.5.2 の tls.upstream.dtls_engine、features.dtls_upstream_engines・dtls_upstream_engine_default）も同じ決まり。
// rproxy-api v0.5.3 は webrtc-rs を外し、選べる値を ["dtls13"] にして、webrtc を読めるが非推奨の値（features.dtls_engines_deprecated）にした：
// 非推奨の値は新しく選ばせず、書いてある値だけ残して「非推奨（既定の実装で動きます）」と出す。説明は node が挙げる値から組み立てる
import type { Protocol, TlsMode } from './lib';

// GET /capabilities から読んだもの。dtls_engines を返さない rproxy（v0.4.x）では null
export interface DtlsEngineCaps {
  // 新しく選べる実装（features.dtls_engines。非推奨の値は除く）
  engines: string[];
  // 省いたときの実装（features.dtls_engine_default。返さなければ null）。非推奨の値を書いたルールもこれで動く
  defaultEngine: string | null;
  // 読めるが非推奨の値（features.dtls_engines_deprecated、rproxy-api v0.5.3。返さない rproxy では空）
  deprecated: string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((e): e is string => typeof e === 'string' && e !== '') : [];
}

// features の一覧（listKey）と既定（defaultKey）を読む。一覧が配列でなければ（空なら）null：選ばせない。
// 選択肢は rproxy が返したものだけにする（UI に実装の名前を決め打ちしない。rproxy が webrtc をやめたら出さない）。
// 非推奨の値（dtls_engines_deprecated。終端と転送先で共通）は一覧にあっても新しい選択肢にしない
function engineCaps(features: unknown, listKey: string, defaultKey: string): DtlsEngineCaps | null {
  if (typeof features !== 'object' || features === null) return null;
  const f = features as Record<string, unknown>;
  if (!Array.isArray(f[listKey])) return null;
  const deprecated = strings(f.dtls_engines_deprecated);
  const engines = strings(f[listKey]).filter((e) => !deprecated.includes(e));
  if (engines.length === 0) return null;
  const def = f[defaultKey];
  return {
    engines: engines,
    defaultEngine: typeof def === 'string' && def !== '' ? def : null,
    deprecated: deprecated,
  };
}

// GET /capabilities の features から読む（dtls_engines が配列でなければ null：選ばせない）
export function dtlsEngineCaps(features: unknown): DtlsEngineCaps | null {
  return engineCaps(features, 'dtls_engines', 'dtls_engine_default');
}

// 転送先への DTLS の実装（rproxy-api v0.5.2 の tls.upstream.dtls_engine）を features から読む
// （features.dtls_upstream_engines・dtls_upstream_engine_default。返さない rproxy（v0.5.1 以前）では null）
export function dtlsUpstreamEngineCaps(features: unknown): DtlsEngineCaps | null {
  return engineCaps(features, 'dtls_upstream_engines', 'dtls_upstream_engine_default');
}

// この項目を使うルールか（udp の terminate だけ。rproxy もほかのルールでは tls_config で断る）
export function dtlsEngineApplies(protocol: Protocol, mode: TlsMode): boolean {
  return protocol === 'udp' && mode === 'terminate';
}

// 選べる値（'' は既定）。rproxy が挙げない値（非推奨の webrtc など）は、編集中のルールに書いてある値（kept：今の選択と
// 保存してある値）だけ残す（新しくは選ばせない。保存してある値は、ほかを選んだ後でも戻せるように残す）
export function dtlsEngineChoices(caps: DtlsEngineCaps, ...kept: (string | undefined)[]): string[] {
  const list = ['', ...caps.engines];
  for (const v of kept) {
    if (v !== undefined && v !== '' && !list.includes(v)) list.push(v);
  }
  return list;
}

// 値が node の言う非推奨の値か（'' は既定なので違う）
export function dtlsEngineDeprecated(caps: DtlsEngineCaps, value: string): boolean {
  return value !== '' && caps.deprecated.includes(value);
}

// 選択肢の表示（'' は既定の名前、非推奨の値には印）
export function dtlsEngineOptionLabel(caps: DtlsEngineCaps, value: string): string {
  if (value === '') return caps.defaultEngine !== null ? `既定（${caps.defaultEngine}）` : '既定（rproxy の既定）';
  return dtlsEngineDeprecated(caps, value) ? `${value}（非推奨）` : value;
}

// 非推奨の値の短い印（ルールの詳細の画面。非推奨でなければ null）
export function dtlsEngineDeprecatedLabel(caps: DtlsEngineCaps, value: string): string | null {
  if (!dtlsEngineDeprecated(caps, value)) return null;
  return caps.defaultEngine !== null ? `非推奨（${caps.defaultEngine} で動きます）` : '非推奨（rproxy の既定の実装で動きます）';
}

// 選んだ（書いてある）値が非推奨のときの注意（非推奨でなければ null）
export function dtlsEngineDeprecatedNote(caps: DtlsEngineCaps, value: string): string | null {
  if (!dtlsEngineDeprecated(caps, value)) return null;
  return caps.defaultEngine !== null
    ? `${value} は非推奨（${caps.defaultEngine} で動きます）。このまま保存すると値は残り、rproxy が警告（rule.deprecated）を出します。既定か選べる実装にすると警告が出なくなります。非推奨と言わないノード（v0.5.2 以前）では、書いた実装のまま動きます。`
    : `${value} は非推奨（rproxy の既定の実装で動きます）。このまま保存すると値は残り、rproxy が警告（rule.deprecated）を出します。既定か選べる実装にすると警告が出なくなります。非推奨と言わないノード（v0.5.2 以前）では、書いた実装のまま動きます。`;
}

// 実装の説明（node が選べると言う値だけ。webrtc を挙げない node では webrtc の動きを書かない）
function engineSentences(caps: DtlsEngineCaps, upstream: boolean): string[] {
  const out: string[] = [];
  if (caps.engines.includes('dtls13')) {
    out.push(upstream ? 'dtls13 は DTLS 1.3 と 1.2 を両方出します（転送先が 1.3 を話せば 1.3）。' : 'dtls13 は DTLS 1.3 と 1.2（X25519MLKEM768、状態を持たない cookie）です。');
  }
  if (caps.engines.includes('webrtc')) out.push('webrtc は webrtc-rs の DTLS 1.2 です。');
  if (caps.deprecated.length > 0) {
    out.push(`${caps.deprecated.join(' / ')} は非推奨の値で、新しくは選べません（書いてあるルールは読めて、既定の実装で動きます）。`);
  }
  return out;
}

// 終端の「DTLS の実装」の説明（joinSentences でつなぐ）
export function dtlsEngineHelp(caps: DtlsEngineCaps): string[] {
  return [...engineSentences(caps, false), '選べる実装はこのノードが挙げるものです。既定のままなら書かず、rproxy の既定に従います。'];
}

// 「転送先への DTLS の実装」の説明（joinSentences でつなぐ）
export function dtlsUpstreamEngineHelp(caps: DtlsEngineCaps): string[] {
  return [
    'rproxy が転送先への DTLS のクライアントになるときの実装です。',
    ...engineSentences(caps, true),
    '上の「DTLS の実装」（終端の実装）とは別の項目です。既定のままなら書かず、rproxy の既定に従います。',
  ];
}

// rproxy に送る値（undefined なら tls.dtls_engine を書かない）。
// 選べる（caps がある）なら選んだ値（既定なら書かない）。選べない（v0.4 の rproxy）なら、編集を始めたときの値を消さずにそのまま送る（rproxy が判断する）
export function dtlsEngineValue(
  choice: string,
  ctx: { protocol: Protocol; tlsMode: TlsMode; editable: boolean; initial: string | undefined },
): string | undefined {
  if (!dtlsEngineApplies(ctx.protocol, ctx.tlsMode)) return undefined;
  if (ctx.editable) return choice === '' ? undefined : choice;
  return ctx.initial;
}

// 転送先への DTLS の実装（tls.upstream.dtls_engine、rproxy-api v0.5.2）を使うルールか：udp の terminate で、
// 転送先へ DTLS で再暗号化する（upstream.tls: true）ときだけ（rproxy もほかでは tls_config で断る。終端の実装とは別の項目）
export function dtlsUpstreamEngineApplies(protocol: Protocol, mode: TlsMode, upstreamTls: boolean): boolean {
  return dtlsEngineApplies(protocol, mode) && upstreamTls;
}

// rproxy に送る tls.upstream.dtls_engine（undefined なら書かない）。決め方は dtlsEngineValue と同じ
export function dtlsUpstreamEngineValue(
  choice: string,
  ctx: { protocol: Protocol; tlsMode: TlsMode; upstreamTls: boolean; editable: boolean; initial: string | undefined },
): string | undefined {
  if (!dtlsUpstreamEngineApplies(ctx.protocol, ctx.tlsMode, ctx.upstreamTls)) return undefined;
  if (ctx.editable) return choice === '' ? undefined : choice;
  return ctx.initial;
}
