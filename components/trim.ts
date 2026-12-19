// 文字列の端から同じ文字の並びを除く。s.replace(/\.+$/, '') などと同じ結果を、正規表現の後戻りなしで（長さに比例する時間で）返す。
// /\.+$/ は . の長い並びの後に別の文字が来ると、並びの各位置から末尾まで読み直して長さの 2 乗の時間がかかる
// （CodeQL の js/polynomial-redos）。画面と API route の両方から使う（Node に依存しない）。

// 末尾の ch の並びを除く（/<ch>+$/ と同じ）
export function trimEndChar(s: string, ch: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === ch) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

// 先頭の ch の並びを除く（/^<ch>+/ と同じ）
export function trimStartChar(s: string, ch: string): string {
  let start = 0;
  while (start < s.length && s[start] === ch) start += 1;
  return start === 0 ? s : s.slice(start);
}
