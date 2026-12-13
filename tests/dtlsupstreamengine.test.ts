// udp の terminate の転送先への DTLS の実装（rproxy-api v0.5.2 の tls.upstream.dtls_engine、
// features.dtls_upstream_engines・dtls_upstream_engine_default）。
// 選べるのは rproxy が features.dtls_upstream_engines を返すときだけ、書くのは選んだときだけ（既定なら書かない）、編集では今の値を残す。
// 終端の実装（tls.dtls_engine、tests/dtlsengine.test.ts）とは別の項目
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { dtlsEngineCaps, dtlsEngineChoices, dtlsUpstreamEngineApplies, dtlsUpstreamEngineCaps, dtlsUpstreamEngineValue } from '@/components/dtlsengine';
import { TlsError, checkTls, normalizeTls, optionsJson, parseOptions } from '@/components/tls';
import { ruleChanges } from '@/components/history';
import { exportDoc, parseDoc, settingsRuleToBody, toRproxyRule } from '@/components/settingsdoc';
import { toRproxyPatch } from '@/components/ruledb';
import { ruleFromStatus } from '@/components/dashboard';
import { ruleDrift } from '@/components/drift';
import type { RproxyRuleStatus } from '@/components/rproxy';
import RuleForm from '@/components/RuleForm';
import { TlsSection } from '@/pages/rules/[protocol]/[listenAddr]/[listenPort]/index';
import type { ForwardRule, ForwardRules, TlsSpec, TlsUpstream } from '@/components/lib';

const CERT = { cert_file: '/etc/rproxy/dtls.pem', key_file: '/etc/rproxy/dtls.key' };

const udpReencrypt = (upstream: Partial<TlsUpstream> = {}, tls: Partial<TlsSpec> = {}): ForwardRule => ({
  protocol: 'udp', srcAddr: '0.0.0.0', srcPort: 5349, srcPortEnd: null, distAddr: '10.0.0.30', distPort: 3478,
  sourceIp: 'proxy', udpIdleSecs: 30, starttls: null, starttlsRequired: true, allowFrom: [], http: null, crowdsec: false,
  targets: [], balance: 'round_robin', healthCheck: null,
  tls: { mode: 'terminate', certificates: [CERT], upstream: { tls: true, server_name: 'media-back.internal', ...upstream }, ...tls },
});

describe('dtlsUpstreamEngineCaps', () => {
  it('reads features.dtls_upstream_engines and features.dtls_upstream_engine_default (rproxy-api v0.5.2)', () => {
    expect(dtlsUpstreamEngineCaps({ dtls_upstream_engines: ['webrtc', 'dtls13'], dtls_upstream_engine_default: 'webrtc' }))
      .toEqual({ engines: ['webrtc', 'dtls13'], defaultEngine: 'webrtc', deprecated: [] });
  });

  it('a v0.5.0 / v0.5.1 rproxy (only the termination engines) gives null: the field is not offered', () => {
    const v050 = { dtls_engines: ['webrtc', 'dtls13'], dtls_engine_default: 'dtls13' };
    expect(dtlsUpstreamEngineCaps(v050)).toBeNull();
    expect(dtlsUpstreamEngineCaps({ dtls_upstream_engines: [] })).toBeNull();
    expect(dtlsUpstreamEngineCaps(null)).toBeNull();
  });

  it('the list and the default come from the node, not from the UI (a node without webrtc offers no webrtc)', () => {
    const caps = dtlsUpstreamEngineCaps({ dtls_upstream_engines: ['dtls13'], dtls_upstream_engine_default: 'dtls13' })!;
    expect(dtlsEngineChoices(caps, '')).toEqual(['', 'dtls13']);
    // 編集中のルールの値は、node が挙げなくても消さずに出す
    expect(dtlsEngineChoices(caps, 'webrtc')).toEqual(['', 'dtls13', 'webrtc']);
    // 終端の実装の選択肢も同じ（#214 の選択も capabilities から）
    expect(dtlsEngineChoices(dtlsEngineCaps({ dtls_engines: ['dtls13'] })!, '')).toEqual(['', 'dtls13']);
  });
});

describe('dtlsUpstreamEngineApplies / dtlsUpstreamEngineValue', () => {
  const ctx = { protocol: 'udp' as const, tlsMode: 'terminate' as const, upstreamTls: true, editable: true, initial: undefined };

  it('only udp terminate rules that re-encrypt take it', () => {
    expect(dtlsUpstreamEngineApplies('udp', 'terminate', true)).toBe(true);
    expect(dtlsUpstreamEngineApplies('udp', 'terminate', false)).toBe(false);
    expect(dtlsUpstreamEngineApplies('udp', 'sni', true)).toBe(false);
    expect(dtlsUpstreamEngineApplies('tcp', 'terminate', true)).toBe(false);
  });

  it('writes the field only when a value is picked', () => {
    expect(dtlsUpstreamEngineValue('', ctx)).toBeUndefined();
    expect(dtlsUpstreamEngineValue('dtls13', ctx)).toBe('dtls13');
    expect(dtlsUpstreamEngineValue('', { ...ctx, initial: 'dtls13' })).toBeUndefined();
  });

  it('keeps the existing value when rproxy does not offer the field, and never adds one', () => {
    expect(dtlsUpstreamEngineValue('', { ...ctx, editable: false, initial: 'dtls13' })).toBe('dtls13');
    expect(dtlsUpstreamEngineValue('dtls13', { ...ctx, editable: false })).toBeUndefined();
  });

  it('is not sent once re-encryption is off or for other rules', () => {
    expect(dtlsUpstreamEngineValue('dtls13', { ...ctx, upstreamTls: false })).toBeUndefined();
    expect(dtlsUpstreamEngineValue('dtls13', { ...ctx, editable: false, initial: 'dtls13', upstreamTls: false })).toBeUndefined();
    expect(dtlsUpstreamEngineValue('dtls13', { ...ctx, protocol: 'tcp' })).toBeUndefined();
  });
});

describe('normalizeTls / checkTls with upstream.dtls_engine', () => {
  it('keeps a written engine (after key_file, as rproxy answers) and leaves it out otherwise', () => {
    const tls = normalizeTls({ mode: 'terminate', certificates: [CERT], upstream: { tls: true, dtls_engine: 'dtls13', key_file: '/k', cert_file: '/c' } });
    expect(tls.upstream).toEqual({ tls: true, cert_file: '/c', key_file: '/k', dtls_engine: 'dtls13' });
    expect(Object.keys(tls.upstream!)).toEqual(['tls', 'cert_file', 'key_file', 'dtls_engine']);
    expect('dtls_engine' in normalizeTls({ mode: 'terminate', certificates: [CERT], upstream: { tls: true } }).upstream!).toBe(false);
    expect('dtls_engine' in normalizeTls({ mode: 'terminate', certificates: [CERT], upstream: { tls: true, dtls_engine: '' } }).upstream!).toBe(false);
  });

  it('refuses an unknown engine as rproxy does (tls_config)', () => {
    try {
      normalizeTls({ mode: 'terminate', certificates: [CERT], upstream: { tls: true, dtls_engine: 'openssl' } });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TlsError);
      expect((err as TlsError).code).toBe('tls_config');
    }
  });

  it('only udp terminate rules with upstream.tls may write it (rproxy\'s validate: tls_config)', () => {
    expect(() => checkTls('udp', normalizeTls(udpReencrypt({ dtls_engine: 'dtls13' }).tls), null, 1)).not.toThrow();
    // 終端の実装と組み合わせてよい
    expect(() => checkTls('udp', normalizeTls(udpReencrypt({ dtls_engine: 'webrtc' }, { dtls_engine: 'dtls13' }).tls), null, 1)).not.toThrow();
    for (const [protocol, tls] of [
      ['udp', { mode: 'terminate', certificates: [CERT], upstream: { server_name: 'x', dtls_engine: 'dtls13' } }],
      ['tcp', { mode: 'terminate', certificates: [CERT], upstream: { tls: true, dtls_engine: 'dtls13' } }],
    ] as const) {
      try {
        checkTls(protocol, normalizeTls(tls), null, 1);
        expect.unreachable();
      } catch (err) {
        expect((err as TlsError).code).toBe('tls_config');
        expect((err as Error).message).toMatch(/転送先への DTLS の実装/);
      }
    }
  });

  it('per-server-name upstreams (tcp) cannot write it', () => {
    const tls = normalizeTls({
      mode: 'terminate', certificates: [CERT],
      routes: [{ server_name: 'a.example.com', remote_addr: '10.0.0.1', remote_port: 443, upstream: { tls: true, dtls_engine: 'dtls13' } }],
    });
    expect(() => checkTls('tcp', tls, null, 1)).toThrow(/転送先への DTLS の実装/);
  });
});

describe('saving, sending and exporting keep the engine', () => {
  const rule = udpReencrypt({ dtls_engine: 'dtls13' });
  const live = (r: ForwardRule) => ({ ...toRproxyRule(r), state: 'running', error: null, connections: 0, resolved: [] } as unknown as RproxyRuleStatus);

  it('DB options round trip', () => {
    expect(parseOptions(optionsJson(rule.tls, null, true)).tls).toEqual(rule.tls);
  });

  it('POST and PATCH carry it; a rule without it sends none', () => {
    expect((toRproxyRule(rule).tls as TlsSpec).upstream?.dtls_engine).toBe('dtls13');
    expect((toRproxyPatch(rule).tls as TlsSpec).upstream?.dtls_engine).toBe('dtls13');
    expect('dtls_engine' in (toRproxyRule(udpReencrypt()).tls as TlsSpec).upstream!).toBe(false);
  });

  it('export and import give the same value', () => {
    const body = settingsRuleToBody(parseDoc(JSON.stringify(exportDoc([rule]))).rules[0]);
    expect(normalizeTls(body.tls).upstream?.dtls_engine).toBe('dtls13');
  });

  it('rproxy\'s view (shown only when written) maps back and does not drift; a difference does', () => {
    expect(ruleFromStatus(live(rule), 0).tls.upstream?.dtls_engine).toBe('dtls13');
    expect(ruleDrift(rule, live(rule))).toEqual([]);
    expect(ruleDrift(udpReencrypt(), live(udpReencrypt()))).toEqual([]);
    expect(ruleDrift(udpReencrypt(), live(rule))).toEqual(['tls']);
  });
});

describe('history', () => {
  it('names the change on its own, apart from the termination engine', () => {
    expect(ruleChanges(udpReencrypt(), udpReencrypt({ dtls_engine: 'dtls13' }))).toEqual(['転送先への DTLS の実装: 既定 → dtls13']);
    expect(ruleChanges(udpReencrypt({ dtls_engine: 'dtls13' }), udpReencrypt())).toEqual(['転送先への DTLS の実装: dtls13 → 既定']);
    expect(ruleChanges(udpReencrypt(), udpReencrypt({ dtls_engine: 'dtls13' }, { dtls_engine: 'webrtc' })))
      .toEqual(['DTLS の実装: 既定 → webrtc', '転送先への DTLS の実装: 既定 → dtls13']);
  });

  it('still notes other TLS changes', () => {
    expect(ruleChanges(udpReencrypt(), udpReencrypt({ dtls_engine: 'dtls13', ca_file: '/etc/rproxy/back-ca.pem' })))
      .toEqual(['転送先への DTLS の実装: 既定 → dtls13', 'TLS の設定を変更']);
  });
});

describe('RuleForm', () => {
  const render = (initialData: ForwardRule) =>
    renderToStaticMarkup(createElement(RuleForm, { onCancel: () => undefined, onSubmit: () => undefined, initialData: initialData }));

  it('before the capabilities arrive (or on an rproxy before v0.5.2) there is no selector, and a stored engine is shown as kept', () => {
    const html = render(udpReencrypt({ dtls_engine: 'dtls13' }));
    expect(html).not.toContain('id="rule-upstream-dtls-engine"');
    expect(html).toContain('data-testid="dtls-upstream-engine-preserved"');
    expect(html).toContain('転送先への DTLS の実装（dtls13）');
  });

  it('a rule without an engine shows nothing about it', () => {
    const html = render(udpReencrypt());
    expect(html).not.toContain('id="rule-upstream-dtls-engine"');
    expect(html).not.toContain('dtls-upstream-engine-preserved');
  });
});

describe('rule details', () => {
  const render = (rule: ForwardRule) => renderToStaticMarkup(createElement(TlsSection, { rule: { ...rule, id: 1 } as unknown as ForwardRules }));

  it('shows the engine towards the backend for udp rules that re-encrypt', () => {
    expect(render(udpReencrypt({ dtls_engine: 'dtls13' }))).toMatch(/data-testid="dtls-upstream-engine-detail".*dtls13/);
    expect(render(udpReencrypt())).toMatch(/data-testid="dtls-upstream-engine-detail".*既定（rproxy の既定）/);
    expect(render(udpReencrypt({}, { upstream: undefined }))).not.toContain('dtls-upstream-engine-detail');
  });
});
