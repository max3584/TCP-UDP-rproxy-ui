// すべての試験で共通：名前解決（利用者の転送先の確認、components/usertargets.ts）を DNS に聞かずに決める。
// localhost は 127.0.0.1、*.invalid は解決できない、ほかの名前は文書用のアドレス 192.0.2.10
import { vi } from 'vitest';

vi.mock('node:dns/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async (host: string) => {
    const h = host.toLowerCase();
    if (h === 'localhost') return [{ address: '127.0.0.1', family: 4 }];
    if (h.endsWith('.invalid')) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    return [{ address: '192.0.2.10', family: 4 }];
  };
  return { ...real, default: { ...real, lookup }, lookup };
});

// すべての試験で共通：グローバルの fetch でネットワークに出ない。モックしていない制御 API への要求（利用者のルールの確かめの
// GET /interfaces など）は、RPROXY_API_URL がなければ既定の http://127.0.0.1:8080 に向かう。CI ではそこで何も待ち受けていない
// ので「つながらない」としてすぐ断られていたが、開発機では 8080 番のほかのサーバ（code-server など）が答え、負荷の高いときは
// 答えが遅れて試験が 5 秒の時間切れになり、時間切れの試験の続きが次の試験のモックを呼んで、次の試験まで落ちていた。
// ここでつながらないときと同じ形（TypeError: fetch failed、cause は ECONNREFUSED）ですぐ断り、どの機械でも同じ結果にする。
// fetch の動きを確かめる試験は vi.stubGlobal('fetch', …) で差し替える（vi.unstubAllGlobals はこの関数に戻す）。
// 本物の rproxy を相手にする E2E（RUN_E2E・RUN_E2E_NODES）は本物の fetch を使う
if (process.env.RUN_E2E !== '1' && process.env.RUN_E2E_NODES !== '1') {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    const cause = Object.assign(new Error(`connect ECONNREFUSED（試験ではネットワークに出ない: ${url}）`), { code: 'ECONNREFUSED' });
    throw new TypeError('fetch failed', { cause: cause });
  }) as typeof fetch;
}
