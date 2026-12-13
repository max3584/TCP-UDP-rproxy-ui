// udp の terminate（DTLS の終端）の実装の選択（rproxy-api v0.5.0 の tls.dtls_engine、features.dtls_engines・dtls_engine_default）。
// React に依存しない（RuleForm と tests/dtlsengine.test.ts）。
// v0.4 の rproxy はこの項目を知らない（tls の知らない項目として断る）ので、rproxy が features.dtls_engines を返すときだけ選ばせ、
// 利用者が選んだときだけ書く（「既定」なら書かない。rproxy の既定に任せる）。
// 転送先への DTLS の実装（rproxy-api v0.5.2 の tls.upstream.dtls_engine、features.dtls_upstream_engines・dtls_upstream_engine_default）も同じ決まり
import type { Protocol, TlsMode } from './lib';

// GET /capabilities から読んだもの。dtls_engines を返さない rproxy（v0.4.x）では null
export interface DtlsEngineCaps {
  // 書ける実装（features.dtls_engines）
  engines: string[];
  // 省いたときの実装（features.dtls_engine_default。返さなければ null）
  defaultEngine: string | null;
}

// features の一覧（listKey）と既定（defaultKey）を読む。一覧が配列でなければ（空なら）null：選ばせない。
// 選択肢は rproxy が返したものだけにする（UI に実装の名前を決め打ちしない。rproxy が webrtc をやめたら出さない）
function engineCaps(features: unknown, listKey: string, defaultKey: string): DtlsEngineCaps | null {
  if (typeof features !== 'object' || features === null) return null;
  const f = features as Record<string, unknown>;
  const list = f[listKey];
  if (!Array.isArray(list)) return null;
  const engines = list.filter((e): e is string => typeof e === 'string' && e !== '');
  if (engines.length === 0) return null;
  const def = f[defaultKey];
  return {
    engines: engines,
    defaultEngine: typeof def === 'string' && def !== '' ? def : null,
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

// 選べる値（'' は既定）。rproxy が知らないと言う今の値（編集中のルールのもの）も残す
export function dtlsEngineChoices(caps: DtlsEngineCaps, current: string): string[] {
  const list = ['', ...caps.engines];
  if (current !== '' && !list.includes(current)) list.push(current);
  return list;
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
