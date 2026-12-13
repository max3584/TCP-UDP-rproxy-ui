// rproxy-api v0.5.3 の非推奨の DTLS の実装（features.dtls_engines_deprecated: ["webrtc"]。webrtc-rs を外し、
// 選べる値は ["dtls13"]、webrtc は読めて既定の dtls13 で動く）。v0.5.2 の形（webrtc も選べる）と並べて確かめる：
// 非推奨の値は新しい選択肢にしない・書いてある値は残す・「非推奨（dtls13 で動きます）」と出す・確かめは今の値と非推奨の値の両方を通す・
// 説明は node が挙げる値から組み立てる（v0.5.3 では webrtc-rs の動きを書かない）
import { describe, expect, it } from 'vitest';
import {
  dtlsEngineCaps, dtlsEngineChoices, dtlsEngineDeprecated, dtlsEngineDeprecatedLabel, dtlsEngineDeprecatedNote, dtlsEngineHelp,
  dtlsEngineOptionLabel, dtlsUpstreamEngineCaps, dtlsUpstreamEngineHelp,
} from '@/components/dtlsengine';
import { DTLS_ENGINES } from '@/components/lib';
import { checkTls, normalizeTls } from '@/components/tls';
import { joinSentences, translate } from '@/i18n/core';

const CERT = { cert_file: '/etc/rproxy/dtls.pem', key_file: '/etc/rproxy/dtls.key' };

// GET /capabilities の features（DTLS の部分）
const V052 = {
  dtls_engines: ['webrtc', 'dtls13'], dtls_engine_default: 'dtls13',
  dtls_upstream_engines: ['webrtc', 'dtls13'], dtls_upstream_engine_default: 'webrtc',
};
const V053 = {
  dtls_engines: ['dtls13'], dtls_engine_default: 'dtls13',
  dtls_upstream_engines: ['dtls13'], dtls_upstream_engine_default: 'dtls13',
  dtls_engines_deprecated: ['webrtc'],
};

describe('reading features.dtls_engines_deprecated', () => {
  it('v0.5.2: webrtc is a choice, nothing is deprecated', () => {
    expect(dtlsEngineCaps(V052)).toEqual({ engines: ['webrtc', 'dtls13'], defaultEngine: 'dtls13', deprecated: [] });
    expect(dtlsUpstreamEngineCaps(V052)).toEqual({ engines: ['webrtc', 'dtls13'], defaultEngine: 'webrtc', deprecated: [] });
  });

  it('v0.5.3: only dtls13 is a choice, webrtc is deprecated for both fields', () => {
    expect(dtlsEngineCaps(V053)).toEqual({ engines: ['dtls13'], defaultEngine: 'dtls13', deprecated: ['webrtc'] });
    expect(dtlsUpstreamEngineCaps(V053)).toEqual({ engines: ['dtls13'], defaultEngine: 'dtls13', deprecated: ['webrtc'] });
  });

  it('a deprecated value is never a new choice, even when a node also lists it as one', () => {
    const both = { dtls_engines: ['webrtc', 'dtls13'], dtls_engines_deprecated: ['webrtc'] };
    expect(dtlsEngineCaps(both)!.engines).toEqual(['dtls13']);
    // 選べる値が非推奨の値だけなら、欄は出さない（書いてある値はそのまま送る）
    expect(dtlsEngineCaps({ dtls_engines: ['webrtc'], dtls_engines_deprecated: ['webrtc'] })).toBeNull();
    // 形の違う dtls_engines_deprecated は無視する
    expect(dtlsEngineCaps({ dtls_engines: ['dtls13'], dtls_engines_deprecated: 'webrtc' })!.deprecated).toEqual([]);
  });
});

describe('choices and labels', () => {
  const v052 = dtlsEngineCaps(V052)!;
  const v053 = dtlsEngineCaps(V053)!;
  const up053 = dtlsUpstreamEngineCaps(V053)!;

  it('a new rule on v0.5.3 is offered the default and dtls13 only', () => {
    expect(dtlsEngineChoices(v053, '', undefined)).toEqual(['', 'dtls13']);
    expect(dtlsEngineChoices(up053, '', undefined)).toEqual(['', 'dtls13']);
  });

  it('a stored webrtc stays a choice (also after picking another value), labelled deprecated', () => {
    expect(dtlsEngineChoices(v053, 'webrtc', 'webrtc')).toEqual(['', 'dtls13', 'webrtc']);
    expect(dtlsEngineChoices(v053, 'dtls13', 'webrtc')).toEqual(['', 'dtls13', 'webrtc']);
    expect(dtlsEngineChoices(v053, '', 'webrtc')).toEqual(['', 'dtls13', 'webrtc']);
    expect(['', 'dtls13', 'webrtc'].map((e) => dtlsEngineOptionLabel(v053, e))).toEqual(['既定（dtls13）', 'dtls13', 'webrtc（非推奨）']);
    expect(['', 'webrtc', 'dtls13'].map((e) => dtlsEngineOptionLabel(v052, e))).toEqual(['既定（dtls13）', 'webrtc', 'dtls13']);
    expect(dtlsEngineOptionLabel({ engines: ['dtls13'], defaultEngine: null, deprecated: [] }, '')).toBe('既定（rproxy の既定）');
  });

  it('notes a deprecated value with what it runs; nothing for current values, the default or v0.5.2', () => {
    expect(dtlsEngineDeprecated(v053, 'webrtc')).toBe(true);
    expect(dtlsEngineDeprecated(v053, '')).toBe(false);
    expect(dtlsEngineDeprecated(v052, 'webrtc')).toBe(false);
    expect(dtlsEngineDeprecatedLabel(v053, 'webrtc')).toBe('非推奨（dtls13 で動きます）');
    expect(dtlsEngineDeprecatedLabel(up053, 'webrtc')).toBe('非推奨（dtls13 で動きます）');
    expect(dtlsEngineDeprecatedNote(v053, 'webrtc')).toMatch(/^webrtc は非推奨（dtls13 で動きます）。/);
    expect(dtlsEngineDeprecatedNote(v053, 'dtls13')).toBeNull();
    expect(dtlsEngineDeprecatedNote(v053, '')).toBeNull();
    expect(dtlsEngineDeprecatedNote(v052, 'webrtc')).toBeNull();
    expect(dtlsEngineDeprecatedLabel({ ...v053, defaultEngine: null }, 'webrtc')).toBe('非推奨（rproxy の既定の実装で動きます）');
  });

  it('translates the labels and the note', () => {
    expect(translate(dtlsEngineOptionLabel(v053, 'webrtc'), 'en')).toBe('webrtc (deprecated)');
    expect(translate(dtlsEngineDeprecatedLabel(v053, 'webrtc')!, 'en')).toBe('Deprecated (runs dtls13)');
    expect(translate(dtlsEngineDeprecatedNote(v053, 'webrtc')!, 'en')).toMatch(/^webrtc is deprecated \(runs dtls13\)\. /);
    expect(translate(dtlsEngineDeprecatedNote({ ...v053, defaultEngine: null }, 'webrtc')!, 'en'))
      .toMatch(/^webrtc is deprecated \(runs rproxy's default implementation\)\. /);
  });
});

describe('help texts describe what the node offers', () => {
  it('v0.5.2 describes webrtc-rs; v0.5.3 does not and calls webrtc deprecated', () => {
    const v052 = joinSentences(dtlsEngineHelp(dtlsEngineCaps(V052)!), 'ja');
    const v053 = joinSentences(dtlsEngineHelp(dtlsEngineCaps(V053)!), 'ja');
    expect(v052).toContain('webrtc は webrtc-rs の DTLS 1.2 です。');
    expect(v052).not.toContain('非推奨');
    expect(v053).not.toContain('webrtc-rs');
    expect(v053).toContain('webrtc は非推奨の値で、新しくは選べません');
    expect(v053).toContain('dtls13 は DTLS 1.3 と 1.2');
    const up052 = joinSentences(dtlsUpstreamEngineHelp(dtlsUpstreamEngineCaps(V052)!), 'ja');
    const up053 = joinSentences(dtlsUpstreamEngineHelp(dtlsUpstreamEngineCaps(V053)!), 'ja');
    expect(up052).toContain('webrtc-rs');
    expect(up053).not.toContain('webrtc-rs');
    expect(up053).toContain('webrtc は非推奨の値');
  });

  it('every sentence has an English translation', () => {
    for (const features of [V052, V053]) {
      for (const parts of [dtlsEngineHelp(dtlsEngineCaps(features)!), dtlsUpstreamEngineHelp(dtlsUpstreamEngineCaps(features)!)]) {
        expect(joinSentences(parts, 'en')).not.toMatch(/[぀-ヿ]/);
      }
    }
    expect(joinSentences(dtlsEngineHelp(dtlsEngineCaps(V053)!), 'en')).toContain('webrtc is deprecated and cannot be newly picked');
  });
});

describe('validation takes current and deprecated values', () => {
  it('knows dtls13 and webrtc', () => {
    expect([...DTLS_ENGINES].sort()).toEqual(['dtls13', 'webrtc']);
  });

  it('a stored webrtc rule (termination and towards the backend) still normalizes and checks', () => {
    const tls = normalizeTls({ mode: 'terminate', certificates: [CERT], dtls_engine: 'webrtc', upstream: { tls: true, dtls_engine: 'webrtc' } });
    expect(tls.dtls_engine).toBe('webrtc');
    expect(tls.upstream?.dtls_engine).toBe('webrtc');
    expect(() => checkTls('udp', tls, null, 1)).not.toThrow();
  });
});
