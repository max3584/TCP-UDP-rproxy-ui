// 画面の言語（日本語 / 英語）。文言は日本語のままソースに書き、表示するときに辞書（i18n/en.ts）で訳す。
// - JSX の文字列（子のテキストと title・placeholder・aria-label などの属性）は、jsx-runtime.ts が自動で訳す
// - JSX を通らない文字列（window.confirm など）は t() で訳す
// - キーは日本語の文言そのもの（空白はまとめる）。値を差し込んだ文言は、辞書の {0} {1}… の形と照らし合わせて訳す
// - 訳がなければ日本語のまま出す
import { en } from './en';

export type Locale = 'ja' | 'en';
export const LOCALES: Locale[] = ['ja', 'en'];
export const LOCALE_COOKIE = 'rproxy_ui_lang';

const JA = /[぀-ヿ㐀-鿿！-｠]/;

let current: Locale = 'ja';
// サーバ側（API route）はリクエストごとに言語が違うので、AsyncLocalStorage で決める（i18n/server.ts が登録する）
let resolver: (() => Locale | undefined) | null = null;

export function setLocale(locale: Locale): void {
  current = locale;
}

export function getLocale(): Locale {
  return resolver?.() ?? current;
}

export function setLocaleResolver(f: (() => Locale | undefined) | null): void {
  resolver = f;
}

export function isLocale(value: unknown): value is Locale {
  return value === 'ja' || value === 'en';
}

// Accept-Language（サーバ）か navigator.languages（ブラウザ）から決める。一番目に来る言語が日本語なら ja、ほかの言語なら en。
// 何もなければ ja
export function detectLocale(languages: string | readonly string[] | undefined | null): Locale {
  const list = typeof languages === 'string'
    ? languages.split(',').map((s) => s.split(';')[0].trim())
    : [...(languages ?? [])];
  const first = list.find((s) => s && s !== '*');
  if (!first) return 'ja';
  return first.toLowerCase().startsWith('ja') ? 'ja' : 'en';
}

// cookie の文字列から言語を読む
export function localeFromCookie(cookie: string | undefined | null): Locale | undefined {
  const m = /(?:^|;\s*)rproxy_ui_lang=([^;]+)/.exec(cookie ?? '');
  const v = m ? decodeURIComponent(m[1]) : undefined;
  return isLocale(v) ? v : undefined;
}

// 日付・数の書式に使う BCP 47 の言語タグ
export function localeTag(locale: Locale = getLocale()): string {
  return locale === 'en' ? 'en-US' : 'ja-JP';
}

export function normalize(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

interface Template {
  // {番号} の間の固定の文字（値が n 個なら n + 1 個。先頭・末尾は空のこともある）
  literals: string[];
  // 捕まえた順の {番号}
  order: number[];
  en: string;
  literal: number;
}

// 値を差し込んだ文言を型と照らし合わせて、差し込まれた値を前から順に返す（合わなければ null）。
// 正規表現 ^L0([\s\S]+?)L1([\s\S]+?)…Ln$ と同じ結果を、後戻りなしで返す。値が n 個の正規表現は、
// 固定の文字をくり返した入力で長さの n + 1 乗の時間がかかっていた（値が 4 個の文言で 1,000 文字ほどで数十秒）。
// 同じになる理由：「位置 p から後ろが残りの型に合うか」は、残りが 1 文字以上の値で始まるので、p が前ほど合いやすい
// （前に増えた分は最初の値が引き受ける）。最短を取る +? は、次の固定の文字が 1 文字目より後ろで最初に現れる所で値を切るのと
// 同じになり、そこで合わなければ、より後ろで切っても合わない
export function matchTemplate(literals: string[], s: string): string[] | null {
  const head = literals[0];
  const tail = literals[literals.length - 1];
  if (!s.startsWith(head)) return null;
  const values: string[] = [];
  let pos = head.length;
  for (let i = 1; i < literals.length - 1; i += 1) {
    const at = s.indexOf(literals[i], pos + 1);
    if (at < 0) return null;
    values.push(s.slice(pos, at));
    pos = at + literals[i].length;
  }
  const end = s.length - tail.length;
  if (end < pos + 1 || !s.endsWith(tail)) return null;
  values.push(s.slice(pos, end));
  return values;
}

const exact = new Map<string, string>();
const templates: Template[] = [];
for (const [key, value] of Object.entries(en)) {
  const k = normalize(key);
  if (/\{\d+\}/.test(k)) {
    const parts = k.split(/(\{\d+\})/);
    // split の結果は固定の文字と {番号} が交互（偶数番目が固定の文字）
    const literals = parts.filter((_, i) => i % 2 === 0);
    // 差し込む値の順番は、日本語と英語で違ってよい（{1} が先に来るなど）。捕まえた順を {番号} に戻す
    const order = parts.filter((_, i) => i % 2 === 1).map((p) => Number(p.slice(1, -1)));
    templates.push({ literals, order, en: value, literal: k.replace(/\{\d+\}/g, '').length });
  } else {
    exact.set(k, value);
  }
}
// 固定の文字が多い（具体的な）ものから試す
templates.sort((a, b) => b.literal - a.literal);

const cache = new Map<string, string>();

function translateCore(s: string, depth: number): string | undefined {
  const hit = exact.get(s);
  if (hit !== undefined) return hit;
  if (depth > 3) return undefined;
  for (const t of templates) {
    const m = matchTemplate(t.literals, s);
    if (!m) continue;
    const values: Record<number, string> = {};
    t.order.forEach((n, i) => {
      const v = m[i];
      // 差し込まれた値が、それ自体訳せる文言（状態の名前など）なら訳す
      values[n] = JA.test(v) ? translateCore(normalize(v), depth + 1) ?? v : v;
    });
    return t.en.replace(/\{(\d+)\}/g, (_, n) => values[Number(n)] ?? '');
  }
  return undefined;
}

// 前の空白・中身・後ろの空白に分ける。/^(\s*)([\s\S]*?)(\s*)$/ と同じ結果（すべて空白なら前の空白だけ）。
// その正規表現は中ほどの空白の長い並びで長さの 2 乗の時間がかかる（CodeQL の js/polynomial-redos）ので、
// trimStart・trimEnd（除く文字は \s と同じ WhiteSpace と LineTerminator）で分ける
export function splitOuterSpace(s: string): [string, string, string] {
  const rest = s.trimStart();
  const body = rest.trimEnd();
  return [s.slice(0, s.length - rest.length), body, rest.slice(body.length)];
}

// 文字列を言語に合わせて訳す（日本語・訳のないものはそのまま）。前後の空白は保つ
export function translate(s: string, locale: Locale = getLocale()): string {
  if (locale === 'ja' || !JA.test(s)) return s;
  const cached = cache.get(s);
  if (cached !== undefined) return cached;
  const [lead, body, trail] = splitOuterSpace(s);
  const core = translateCore(normalize(body), 0);
  const out = core === undefined ? s : `${lead}${core}${trail}`;
  if (cache.size > 5000) cache.clear();
  cache.set(s, out);
  return out;
}

// JSX を通らない文字列を訳す。{名前} は params で置き換える（置き換えは訳した後）
export function t(text: string, params?: Record<string, string | number>): string {
  let out = translate(text);
  if (params) out = out.replace(/\{(\w+)\}/g, (all, k) => (k in params ? String(params[k]) : all));
  return out;
}

// 同じ日本語でも場面で訳が違う語（「有効」は証明書なら Valid、機能のオン・オフやルールの状態なら Enabled）。
// 辞書のキーは「文言|場面」（場面は英字。extract.mjs が tc('文言', '場面') から取り出す）。場面の訳がなければ文言だけで引く
export function tc(text: string, context: string, locale: Locale = getLocale()): string {
  if (locale === 'ja') return text;
  return exact.get(`${normalize(text)}|${context}`) ?? translate(text, locale);
}

// 語句を並べる。それぞれを訳し、日本語は「、」（sep で変えられる）、英語は ", " でつなぐ
export function joinList(parts: readonly string[], sep = '、', locale: Locale = getLocale()): string {
  return parts.map((p) => translate(p, locale)).join(locale === 'en' ? ', ' : sep);
}

// 文を並べる。それぞれを訳し、日本語はそのまま、英語は文と文の間に空白を入れてつなぐ
export function joinSentences(parts: readonly string[], locale: Locale = getLocale()): string {
  return parts.map((p) => translate(p, locale)).join(locale === 'en' ? ' ' : '');
}
