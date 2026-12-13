// udp の terminate の DTLS の実装（rproxy-api v0.5.0 の tls.dtls_engine、features.dtls_engines・dtls_engine_default）。
// 選べるのは rproxy が features.dtls_engines を返すときだけ、書くのは選んだときだけ（既定なら書かない）、編集では今の値を残す
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { dtlsEngineApplies, dtlsEngineCaps, dtlsEngineChoices, dtlsEngineValue } from '@/components/dtlsengine';
import { TlsError, checkTls, normalizeTls, optionsJson, parseOptions } from '@/components/tls';
import { ruleChanges } from '@/components/history';
import { exportDoc, parseDoc, settingsRuleToBody, toRproxyRule } from '@/components/settingsdoc';
import { toRproxyPatch } from '@/components/ruledb';
import { ruleFromStatus } from '@/components/dashboard';
import { ruleDrift } from '@/components/drift';
import type { RproxyRuleStatus } from '@/components/rproxy';
import RuleForm from '@/components/RuleForm';
import type { ForwardRule, TlsSpec } from '@/components/lib';

const CERT = { cert_file: '/etc/rproxy/dtls.pem', key_file: '/etc/rproxy/dtls.key' };

const udpTerminate = (tls: Partial<TlsSpec> = {}): ForwardRule => ({
  protocol: 'udp', srcAddr: '0.0.0.0', srcPort: 5349, srcPortEnd: null, distAddr: '10.0.0.30', distPort: 3478,
  sourceIp: 'proxy', udpIdleSecs: 30, starttls: null, starttlsRequired: true, allowFrom: [], http: null, crowdsec: false,
  targets: [], balance: 'round_robin', healthCheck: null,
  tls: { mode: 'terminate', certificates: [CERT], ...tls },
});

describe('dtlsEngineCaps', () => {
  it('reads features.dtls_engines and features.dtls_engine_default (rproxy-api v0.5.0)', () => {
    expect(dtlsEngineCaps({ dtls_engines: ['webrtc', 'dtls13'], dtls_engine_default: 'dtls13' }))
      .toEqual({ engines: ['webrtc', 'dtls13'], defaultEngine: 'dtls13', deprecated: [] });
  });

  it('without dtls_engine_default the default is not named', () => {
    expect(dtlsEngineCaps({ dtls_engines: ['webrtc', 'dtls13'] })).toEqual({ engines: ['webrtc', 'dtls13'], defaultEngine: null, deprecated: [] });
  });

  it('a v0.4 rproxy (no dtls_engines) or no features gives null: the field is not offered', () => {
    expect(dtlsEngineCaps({ http: true, tls_options: true })).toBeNull();
    expect(dtlsEngineCaps({ dtls_engines: [] })).toBeNull();
    expect(dtlsEngineCaps({ dtls_engines: 'dtls13' })).toBeNull();
    expect(dtlsEngineCaps(null)).toBeNull();
    expect(dtlsEngineCaps(undefined)).toBeNull();
  });
});

describe('dtlsEngineApplies / dtlsEngineChoices', () => {
  it('only udp terminate rules take it', () => {
    expect(dtlsEngineApplies('udp', 'terminate')).toBe(true);
    expect(dtlsEngineApplies('udp', 'sni')).toBe(false);
    expect(dtlsEngineApplies('udp', 'passthrough')).toBe(false);
    expect(dtlsEngineApplies('tcp', 'terminate')).toBe(false);
  });

  it('offers the default first, then what rproxy names, and keeps a value rproxy does not name', () => {
    const caps = { engines: ['webrtc', 'dtls13'], defaultEngine: 'dtls13', deprecated: [] };
    expect(dtlsEngineChoices(caps, '')).toEqual(['', 'webrtc', 'dtls13']);
    expect(dtlsEngineChoices(caps, 'webrtc')).toEqual(['', 'webrtc', 'dtls13']);
    expect(dtlsEngineChoices({ engines: ['dtls13'], defaultEngine: null, deprecated: [] }, 'webrtc')).toEqual(['', 'dtls13', 'webrtc']);
  });
});

describe('dtlsEngineValue (what the form sends)', () => {
  const ctx = { protocol: 'udp' as const, tlsMode: 'terminate' as const, editable: true, initial: undefined };

  it('writes the field only when a value is picked', () => {
    expect(dtlsEngineValue('', ctx)).toBeUndefined();
    expect(dtlsEngineValue('webrtc', ctx)).toBe('webrtc');
    expect(dtlsEngineValue('dtls13', ctx)).toBe('dtls13');
  });

  it('picking the default on edit drops an existing value', () => {
    expect(dtlsEngineValue('', { ...ctx, initial: 'webrtc' })).toBeUndefined();
  });

  it('keeps the existing value when rproxy does not offer the field, and never adds one', () => {
    expect(dtlsEngineValue('', { ...ctx, editable: false, initial: 'webrtc' })).toBe('webrtc');
    expect(dtlsEngineValue('dtls13', { ...ctx, editable: false, initial: undefined })).toBeUndefined();
  });

  it('is not sent for rules other than udp terminate', () => {
    expect(dtlsEngineValue('webrtc', { ...ctx, protocol: 'tcp' })).toBeUndefined();
    expect(dtlsEngineValue('webrtc', { ...ctx, tlsMode: 'sni' })).toBeUndefined();
    expect(dtlsEngineValue('webrtc', { ...ctx, editable: false, initial: 'webrtc', tlsMode: 'passthrough' })).toBeUndefined();
  });
});

describe('normalizeTls / checkTls with dtls_engine', () => {
  it('keeps a written engine and leaves it out otherwise', () => {
    expect(normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: 'webrtc' }).dtls_engine).toBe('webrtc');
    expect(normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: 'dtls13' }).dtls_engine).toBe('dtls13');
    expect('dtls_engine' in normalizeTls({ mode: 'terminate', certificates: [CERT] })).toBe(false);
    expect('dtls_engine' in normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: '' })).toBe(false);
  });

  it('refuses an unknown engine as rproxy does (tls_config)', () => {
    expect(() => normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: 'openssl' })).toThrow(TlsError);
    try {
      normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: 'openssl' });
    } catch (err) {
      expect((err as TlsError).code).toBe('tls_config');
    }
  });

  it('only udp terminate rules may write it (tcp, sni and passthrough are tls_config)', () => {
    expect(() => checkTls('udp', normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: 'webrtc' }), null, 1)).not.toThrow();
    for (const [protocol, tls] of [
      ['tcp', { mode: 'terminate', certificates: [CERT], dtls_engine: 'webrtc' }],
      ['udp', { mode: 'sni', routes: [{ server_name: 'a.example.com', remote_addr: '10.0.0.1', remote_port: 1 }], dtls_engine: 'dtls13' }],
      ['udp', { mode: 'passthrough', dtls_engine: 'dtls13' }],
    ] as const) {
      expect(() => checkTls(protocol, normalizeTls(tls), null, 1)).toThrow(/DTLS の実装/);
    }
  });
});

describe('saving, sending and exporting keep the engine', () => {
  const rule = udpTerminate({ dtls_engine: 'webrtc' });
  const live = (r: ForwardRule) => ({ ...toRproxyRule(r), state: 'running', error: null, connections: 0, resolved: [] } as unknown as RproxyRuleStatus);

  it('DB options round trip', () => {
    expect(parseOptions(optionsJson(rule.tls, null, true)).tls).toEqual(rule.tls);
  });

  it('POST and PATCH carry it; a rule without it sends none', () => {
    expect((toRproxyRule(rule).tls as TlsSpec).dtls_engine).toBe('webrtc');
    expect((toRproxyPatch(rule).tls as TlsSpec).dtls_engine).toBe('webrtc');
    expect('dtls_engine' in (toRproxyRule(udpTerminate()).tls as TlsSpec)).toBe(false);
  });

  it('export and import give the same value', () => {
    const body = settingsRuleToBody(parseDoc(JSON.stringify(exportDoc([rule]))).rules[0]);
    expect(normalizeTls(body.tls).dtls_engine).toBe('webrtc');
  });

  it('rproxy\'s view (shown only when written) maps back and does not drift; a difference does', () => {
    expect(ruleFromStatus(live(rule), 0).tls.dtls_engine).toBe('webrtc');
    expect(ruleDrift(rule, live(rule))).toEqual([]);
    expect(ruleDrift(udpTerminate(), live(udpTerminate()))).toEqual([]);
    expect(ruleDrift(udpTerminate(), live(rule))).toEqual(['tls']);
  });
});

describe('history', () => {
  it('names the engine change on its own', () => {
    expect(ruleChanges(udpTerminate(), udpTerminate({ dtls_engine: 'webrtc' }))).toEqual(['DTLS の実装: 既定 → webrtc']);
    expect(ruleChanges(udpTerminate({ dtls_engine: 'webrtc' }), udpTerminate())).toEqual(['DTLS の実装: webrtc → 既定']);
  });

  it('still notes other TLS changes', () => {
    const next = udpTerminate({ dtls_engine: 'dtls13', certificates: [{ cert_file: '/etc/rproxy/b.pem', key_file: '/etc/rproxy/b.key' }] });
    expect(ruleChanges(udpTerminate(), next)).toEqual(['DTLS の実装: 既定 → dtls13', 'TLS の設定を変更']);
  });
});

describe('RuleForm', () => {
  const render = (initialData: ForwardRule) =>
    renderToStaticMarkup(createElement(RuleForm, { onCancel: () => undefined, onSubmit: () => undefined, initialData: initialData }));

  it('before the capabilities arrive (or on a v0.4 rproxy) there is no selector, and a stored engine is shown as kept', () => {
    const html = render(udpTerminate({ dtls_engine: 'webrtc' }));
    expect(html).not.toContain('id="rule-dtls-engine"');
    expect(html).toContain('data-testid="dtls-engine-preserved"');
    expect(html).toContain('DTLS の実装（webrtc）');
  });

  it('a rule without an engine shows nothing about it', () => {
    const html = render(udpTerminate());
    expect(html).not.toContain('id="rule-dtls-engine"');
    expect(html).not.toContain('dtls-engine-preserved');
  });
});
