// 入力の長さの 2 乗以上の時間がかかっていた正規表現（CodeQL の js/polynomial-redos）を置き換えた所の試験。
// どれも利用者の入力（フォーム・API の本文・rproxy の応答）が届く。前の正規表現と同じ結果になることと、
// 長い悪意のある入力でもすぐ終わることを確かめる（前の正規表現は、ここの長さで数十秒〜それ以上かかる）
import { describe, expect, it } from 'vitest';
import { en } from '@/i18n/en';
import { matchTemplate, normalize, splitOuterSpace, translate } from '@/i18n/core';
import { parseCidr } from '@/components/cidr';
import { normalizeAcmeName } from '@/components/acme';
import { normalizeTls } from '@/components/tls';
import { trimEndChar, trimStartChar } from '@/components/trim';

// 時間の上限は CI の遅いマシンでも揺れないように大きめにとる（直した後は数ミリ秒、前は数十秒以上）
const LIMIT_MS = 1000;
const elapsed = (f: () => void): number => {
  const start = performance.now();
  f();
  return performance.now() - start;
};

// 決まった並びの擬似乱数（試験を毎回同じにする）
function rng(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x100000000;
  };
}

describe('trimEndChar / trimStartChar', () => {
  it.each([
    ['', '.'], ['.', '.'], ['...', '.'], ['a', '.'], ['a.', '.'], ['a..', '.'], ['.a.', '.'], ['a.b', '.'], ['a.b...', '.'],
    ['[fd00::]', ']'], ['fd00::]]]', ']'], [']]', ']'], ['x]y', ']'],
  ])('%j から %j を除いた形が正規表現と同じ', (s, ch) => {
    const esc = ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(trimEndChar(s, ch)).toBe(s.replace(new RegExp(`${esc}+$`), ''));
    expect(trimStartChar(s, ch)).toBe(s.replace(new RegExp(`^${esc}+`), ''));
  });

  it('長い並びの後に別の文字が来てもすぐ終わる', () => {
    const s = '.'.repeat(1_000_000) + 'x';
    expect(elapsed(() => expect(trimEndChar(s, '.')).toBe(s))).toBeLessThan(LIMIT_MS);
    expect(elapsed(() => expect(trimStartChar('x' + s, '.')).toBe('x' + s))).toBeLessThan(LIMIT_MS);
  });
});

describe('parseCidr の前後の [ ]', () => {
  it.each([
    ['[fd00::]/8', 'fd00::/8'],
    ['[[fd00::1]]', 'fd00::1/128'],
    ['[10.0.0.1]', '10.0.0.1/32'],
    ['10.0.0.1]]]', '10.0.0.1/32'],
    [' [ 10.0.0.1 ] /24', null],
  ])('%j → %j', (input, want) => {
    const r = parseCidr(input);
    expect(r.ok ? r.value : null).toBe(want);
  });

  it('] の長い並びの後に別の文字が来てもすぐ終わる（allow_from の 1 行）', () => {
    const s = ']'.repeat(500_000) + 'x';
    let ok = true;
    expect(elapsed(() => { ok = parseCidr(s).ok; })).toBeLessThan(LIMIT_MS);
    expect(ok).toBe(false);
  });
});

describe('ACME の証明書の名前の末尾の .', () => {
  it('末尾の . の並びを除き、小文字にする（rproxy の normalize_name）', () => {
    expect(normalizeAcmeName(' WWW.Example.Test... ')).toBe('www.example.test');
    expect(normalizeAcmeName('a.b')).toBe('a.b');
    const tls = normalizeTls({ mode: 'terminate', certificates: [{ acme: 'alpn', domains: ['WWW.example.test..', 'www.example.test', '.a.'] }] });
    expect(tls.certificates).toEqual([{ acme: 'alpn', domains: ['www.example.test', '.a'] }]);
  });

  it('. の長い並びの後に別の文字が来てもすぐ終わる（API の本文の tls.certificates[].domains）', () => {
    const name = 'a' + '.'.repeat(500_000) + 'b';
    expect(elapsed(() => {
      expect(normalizeAcmeName(name)).toBe(name);
      expect(normalizeTls({ mode: 'terminate', certificates: [{ acme: 'alpn', domains: [name] }] }).certificates).toEqual([{ acme: 'alpn', domains: [name] }]);
    })).toBeLessThan(LIMIT_MS);
  });
});

describe('splitOuterSpace（translate の前後の空白）', () => {
  const old = (s: string) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s)!;
    return [m[1], m[2], m[3]];
  };
  // \s に入る文字（ECMAScript の WhiteSpace と LineTerminator）を混ぜる
  const spaces = [' ', '\t', '\n', '\r', '\v', '\f', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', '﻿'];

  it.each(['', ' ', '  \n', 'あ', ' あ ', '\n\tあ い　', ' x﻿', 'a  b', '  a   b  '])('%j を正規表現と同じに分ける', (s) => {
    expect(splitOuterSpace(s)).toEqual(old(s));
  });

  it('いろいろな空白を混ぜた入力で正規表現と同じに分ける', () => {
    const r = rng(1);
    const chars = [...spaces, 'a', 'あ', '​', '-'];
    for (let n = 0; n < 2000; n += 1) {
      const len = Math.floor(r() * 12);
      let s = '';
      for (let i = 0; i < len; i += 1) s += chars[Math.floor(r() * chars.length)];
      expect(splitOuterSpace(s)).toEqual(old(s));
    }
  });

  it('中ほどの空白の長い並びでもすぐ終わる', () => {
    const s = 'あ' + ' '.repeat(1_000_000) + 'x';
    expect(elapsed(() => expect(translate(s, 'en')).toBe(s))).toBeLessThan(LIMIT_MS);
  });
});

describe('matchTemplate（値を差し込んだ文言の照らし合わせ）', () => {
  // 辞書の {番号} を含むキーから、前の実装と同じ正規表現と、固定の文字の並びを作る
  const templates = Object.keys(en)
    .map(normalize)
    .filter((k) => /\{\d+\}/.test(k))
    .map((k) => {
      const parts = k.split(/(\{\d+\})/);
      const src = parts.map((p) => (/^\{\d+\}$/.test(p) ? '([\\s\\S]+?)' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
      return { key: k, re: new RegExp(`^${src}$`), literals: parts.filter((_, i) => i % 2 === 0) };
    });
  const old = (re: RegExp, s: string) => {
    const m = re.exec(s);
    return m ? m.slice(1) : null;
  };

  it('辞書に値を 2 つ以上差し込む文言がある（試験の前提）', () => {
    expect(templates.filter((t) => t.literals.length >= 3).length).toBeGreaterThan(10);
  });

  it('辞書のどの型でも、値に固定の文字のかけらを混ぜた入力で正規表現と同じ値を返す', () => {
    const r = rng(2);
    for (const t of templates) {
      // 値に使う部品：型の固定の文字・その一部・ほかの文字
      const pieces = [...t.literals.filter((l) => l !== ''), ...t.literals.filter((l) => l.length > 1).map((l) => l.slice(0, 1 + Math.floor(l.length / 2))), 'x', 'あ', ' ', '（', '」'];
      const value = () => {
        let v = '';
        const n = Math.floor(r() * 4);
        for (let i = 0; i < n; i += 1) v += pieces[Math.floor(r() * pieces.length)];
        return v;
      };
      for (let n = 0; n < 40; n += 1) {
        // 型どおりの入力（値は空のこともある）と、先頭・末尾を崩した入力
        let s = t.literals[0];
        for (let i = 1; i < t.literals.length; i += 1) s += value() + t.literals[i];
        const variants = [s, s + value(), value() + s, s.slice(0, Math.max(0, s.length - 1 - Math.floor(r() * 3)))];
        for (const v of variants) expect(matchTemplate(t.literals, v), `${t.key} / ${JSON.stringify(v)}`).toEqual(old(t.re, v));
      }
    }
  });

  it.each([
    [['', 'と', ''], 'aとbとc', ['a', 'bとc']],
    [['', '', ''], 'abc', ['a', 'bc']],
    [['', ''], '', null],
    [['「', '」'], '「」', null],
    [['「', '」'], '「」」', ['」']],
  ])('%j と %j → %j', (literals, s, want) => {
    expect(matchTemplate(literals, s)).toEqual(want);
  });

  it('固定の文字をくり返した入力でもすぐ終わる（前は値が 4 つの型で 300 回のくり返しに数十秒）', () => {
    const inputs = templates.filter((t) => t.literals.length >= 3).map((t) => {
      // 先頭の固定の文字の後に、途中の固定の文字をそれぞれ長くくり返し、最後の固定の文字では終えない
      let s = t.literals[0];
      for (let i = 1; i < t.literals.length - 1; i += 1) s += (t.literals[i] || 'a').repeat(2000);
      return s + 'あ'.repeat(2000) + '\u0000';
    });
    expect(elapsed(() => {
      for (const s of inputs) translate(s, 'en');
    })).toBeLessThan(LIMIT_MS * 2);
  });
});
