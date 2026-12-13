// rproxy-api v0.5.0 の tls.dtls_engine（udp の terminate の DTLS の実装。features.dtls_engines・dtls_engine_default）を TLS タブから選び、
// 選んだときだけ書くこと（既定は書かない）、変更の画面でそのまま保存しても残ること、詳細画面に出ることを確かめる。
// features.dtls_engines を返さない rproxy（v0.4.x）では欄を出さないことは、capabilities の応答を差し替えて確かめる。
// rproxy が DTLS の終端か dtls_engines に対応していないか、openssl がなければ飛ばす
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { SAME_ORIGIN } from './global-setup';

const RULE_PORT = 19581;
const BACKEND_PORT = 19582;
// udp のルールの TLS のタブの名前は「DTLS」（tcp では「TLS / DTLS」）

// rproxy-api v0.5.3 の features（DTLS の部分）
const V053 = {
  dtls_engines: ['dtls13'], dtls_engine_default: 'dtls13', dtls_upstream_engines: ['dtls13'], dtls_upstream_engine_default: 'dtls13',
  dtls_engines_deprecated: ['webrtc'],
};

async function capabilities(page: Page): Promise<Record<string, any>> {
  const res = await page.request.get('/api/forward/capabilities');
  if (!res.ok()) return {};
  return await res.json() as Record<string, any>;
}

async function deleteRule(page: Page): Promise<void> {
  await page.request.post('/api/forward/delete', { headers: SAME_ORIGIN, data: { protocol: 'udp', srcAddr: '127.0.0.1', srcPort: RULE_PORT } });
}

async function storedRule(page: Page): Promise<Record<string, any>> {
  const res = await page.request.get(`/api/forward/rule?protocol=udp&addr=127.0.0.1&port=${RULE_PORT}`);
  expect(res.ok()).toBe(true);
  return res.json();
}

// 自己署名の証明書（DTLS の鍵は PKCS#8。openssl がなければ null）
function selfSigned(dir: string): { cert: string; key: string } | null {
  const cert = path.join(dir, 'cert.pem');
  const key = path.join(dir, 'key.pem');
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=dtls.test', '-addext', 'subjectAltName=DNS:dtls.test', '-keyout', key, '-out', cert,
    ], { stdio: 'ignore' });
    // rproxy-api v0.4 は誰でも読める鍵を断る
    fs.chmodSync(key, 0o600);
    return { cert, key };
  } catch {
    return null;
  }
}

// フォームで udp の terminate まで進める
async function udpTerminateForm(page: Page): Promise<void> {
  await page.goto('/rules/new');
  await page.locator('#rule-protocol').selectOption('udp');
  await page.locator('#rule-src-addr').selectOption('127.0.0.1');
  await page.locator('#rule-src-port').fill(String(RULE_PORT));
  await page.locator('#rule-dist-addr').fill('127.0.0.1');
  await page.locator('#rule-dist-port').fill(String(BACKEND_PORT));
  await page.getByRole('tab', { name: 'DTLS', exact: true }).click();
  await page.locator('#rule-tls-mode').selectOption('terminate');
}

test.describe('DTLS implementation (tls.dtls_engine)', () => {
  let dir = '';
  test.beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rproxy-ui-dtls-engine-'));
  });
  test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('hidden when rproxy does not list features.dtls_engines (v0.4.x), labelled with the default when it does', async ({ page }) => {
    const caps = await capabilities(page);
    test.skip(caps.dtls !== true, 'rproxy-api does not terminate DTLS');
    // v0.4.x の rproxy：dtls_engines を返さない
    await page.route('**/api/forward/capabilities*', async (route) => {
      const res = await route.fetch();
      const body = await res.json() as Record<string, any>;
      const features = { ...(body.features ?? {}) };
      delete features.dtls_engines;
      delete features.dtls_engine_default;
      // v0.5.3 からの値。CI の rproxy-api（master）が v0.5.3 以上だと本物の応答に入っているので消す
      delete features.dtls_engines_deprecated;
      await route.fulfill({ response: res, json: { ...body, features: features } });
    });
    await udpTerminateForm(page);
    await expect(page.locator('#rule-tls-mode')).toHaveValue('terminate');
    await expect(page.locator('#rule-dtls-engine')).toHaveCount(0);

    // v0.5.0 の rproxy：既定（dtls13）を名前で出す（webrtc はまだ非推奨でない：dtls_engines_deprecated は v0.5.3 から）
    await page.unroute('**/api/forward/capabilities*');
    await page.route('**/api/forward/capabilities*', async (route) => {
      const res = await route.fetch();
      const body = await res.json() as Record<string, any>;
      const features = { ...(body.features ?? {}), dtls_engines: ['webrtc', 'dtls13'], dtls_engine_default: 'dtls13' };
      delete features.dtls_engines_deprecated;
      await route.fulfill({ response: res, json: { ...body, features: features } });
    });
    await udpTerminateForm(page);
    const select = page.locator('#rule-dtls-engine');
    await expect(select).toHaveValue('');
    await expect(select.locator('option')).toHaveText(['既定（dtls13）', 'webrtc', 'dtls13']);
    // 版の混ざったグループの注意
    await expect(page.getByTestId('dtls-engine-group-note')).toContainText('v0.4.x のノードは webrtc');
    // webrtc を挙げるノード（v0.5.0〜v0.5.2）では webrtc-rs の説明を出し、非推奨とは言わない
    await expect(page.locator('#rule-dtls-engine-help')).toContainText('webrtc は webrtc-rs の DTLS 1.2 です。');
    await select.selectOption('webrtc');
    await expect(page.getByTestId('dtls-engine-deprecated')).toHaveCount(0);
    // tcp にすると出ない（タブの名前は udp では「DTLS」、tcp では「TLS / DTLS」）
    await page.getByRole('tab', { name: '基本' }).click();
    await page.locator('#rule-protocol').selectOption('tcp');
    await page.getByRole('tab', { name: 'TLS / DTLS' }).click();
    await expect(page.locator('#rule-dtls-engine')).toHaveCount(0);
  });

  test('a picked engine is written, kept on edit, and left out again at the default', async ({ page }) => {
    const caps = await capabilities(page);
    // dtls13 は v0.5.0 から v0.5.3（webrtc を非推奨にした版）まで選べる
    test.skip(caps.dtls !== true || !Array.isArray(caps.features?.dtls_engines) || !caps.features.dtls_engines.includes('dtls13'),
      'rproxy-api does not take tls.dtls_engine yet');
    const pki = selfSigned(dir);
    test.skip(!pki, 'openssl is not available');
    await deleteRule(page);
    try {
      await udpTerminateForm(page);
      await page.getByRole('button', { name: '＋ 証明書を追加' }).click();
      await page.locator('#rule-cert-0-cert').fill(pki!.cert);
      await page.locator('#rule-cert-0-key').fill(pki!.key);
      await page.locator('#rule-dtls-engine').selectOption('dtls13');
      await page.getByRole('button', { name: 'ルールを追加' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      await expect(page.getByTestId('dtls-engine-detail')).toContainText('dtls13');
      expect((await storedRule(page)).tls.dtls_engine).toBe('dtls13');

      // 変更の画面でそのまま保存しても残る
      await page.getByRole('link', { name: '編集' }).click();
      await page.getByRole('tab', { name: 'DTLS', exact: true }).click();
      await expect(page.locator('#rule-dtls-engine')).toHaveValue('dtls13');
      await page.getByRole('button', { name: '変更を保存' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      expect((await storedRule(page)).tls.dtls_engine).toBe('dtls13');

      // 既定に戻すと書かない（rproxy の既定に従う）
      await page.getByRole('link', { name: '編集' }).click();
      await page.getByRole('tab', { name: 'DTLS', exact: true }).click();
      await page.locator('#rule-dtls-engine').selectOption('');
      await page.getByRole('button', { name: '変更を保存' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      await expect(page.getByTestId('dtls-engine-detail')).toContainText('既定');
      const stored = await storedRule(page);
      expect(stored.tls.mode).toBe('terminate');
      expect('dtls_engine' in stored.tls).toBe(false);
    } finally {
      await deleteRule(page);
    }
  });

  // rproxy-api v0.5.3 の形（webrtc を外し、dtls_engines_deprecated: ["webrtc"]）。CI の rproxy-api（master）の版に関わらず、
  // capabilities の features を差し替えて確かめる（v0.5.2 の形は上の試験）
  test('v0.5.3: webrtc is not offered for a new rule and the help does not describe webrtc-rs', async ({ page }) => {
    const caps = await capabilities(page);
    test.skip(caps.dtls !== true, 'rproxy-api does not terminate DTLS');
    await page.route('**/api/forward/capabilities*', async (route) => {
      const res = await route.fetch();
      const body = await res.json() as Record<string, any>;
      await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), ...V053 } } });
    });
    await udpTerminateForm(page);
    await expect(page.locator('#rule-dtls-engine option')).toHaveText(['既定（dtls13）', 'dtls13']);
    const help = page.locator('#rule-dtls-engine-help');
    await expect(help).toContainText('webrtc は非推奨の値で、新しくは選べません');
    await expect(help).not.toContainText('webrtc-rs');
    await expect(page.getByTestId('dtls-engine-deprecated')).toHaveCount(0);
  });

  test('v0.5.3: a stored webrtc stays selectable as deprecated, is noted, and is kept on save', async ({ page }) => {
    const caps = await capabilities(page);
    const engines: unknown = caps.features?.dtls_engines;
    const deprecated: unknown = caps.features?.dtls_engines_deprecated;
    // 本物の rproxy に webrtc を書いたルールを作れるか（v0.5.0〜v0.5.2 は選べる値、v0.5.3 からは非推奨の値として読む）
    const takesWebrtc = (Array.isArray(engines) && engines.includes('webrtc')) || (Array.isArray(deprecated) && deprecated.includes('webrtc'));
    test.skip(caps.dtls !== true || !takesWebrtc, 'rproxy-api does not take tls.dtls_engine webrtc');
    const pki = selfSigned(dir);
    test.skip(!pki, 'openssl is not available');
    await deleteRule(page);
    try {
      // webrtc と書いたルールを API で作る（v0.5.3 の形のフォームでは新しく選べないため）
      const res = await page.request.post('/api/forward/add', {
        headers: SAME_ORIGIN,
        data: {
          protocol: 'udp', srcAddr: '127.0.0.1', srcPort: RULE_PORT, distAddr: '127.0.0.1', distPort: BACKEND_PORT, sourceIp: 'proxy',
          tls: { mode: 'terminate', certificates: [{ cert_file: pki!.cert, key_file: pki!.key }], dtls_engine: 'webrtc' },
        },
      });
      expect(res.ok(), await res.text()).toBe(true);

      await page.route('**/api/forward/capabilities*', async (route) => {
        const r = await route.fetch();
        const body = await r.json() as Record<string, any>;
        await route.fulfill({ response: r, json: { ...body, features: { ...(body.features ?? {}), ...V053 } } });
      });
      // 詳細画面：非推奨の印
      await page.goto(`/rules/udp/127.0.0.1/${RULE_PORT}`);
      await expect(page.getByTestId('dtls-engine-detail')).toContainText('webrtc');
      await expect(page.getByTestId('dtls-engine-deprecated-detail')).toHaveText('非推奨（dtls13 で動きます）');

      await page.getByRole('link', { name: '編集' }).click();
      await page.getByRole('tab', { name: 'DTLS', exact: true }).click();
      const select = page.locator('#rule-dtls-engine');
      await expect(select).toHaveValue('webrtc');
      await expect(select.locator('option')).toHaveText(['既定（dtls13）', 'dtls13', 'webrtc（非推奨）']);
      await expect(page.getByTestId('dtls-engine-deprecated')).toContainText('webrtc は非推奨（dtls13 で動きます）');
      // ほかを選ぶと注意は消え、webrtc に戻すこともできる
      await select.selectOption('dtls13');
      await expect(page.getByTestId('dtls-engine-deprecated')).toHaveCount(0);
      await expect(select.locator('option')).toHaveText(['既定（dtls13）', 'dtls13', 'webrtc（非推奨）']);
      await select.selectOption('webrtc');
      await page.getByRole('button', { name: '変更を保存' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      // 詳細画面が capabilities を聞き終えるまで待つ（差し替えの途中で終わらないように）
      await expect(page.getByTestId('dtls-engine-deprecated-detail')).toHaveText('非推奨（dtls13 で動きます）');
      expect((await storedRule(page)).tls.dtls_engine).toBe('webrtc');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await deleteRule(page);
    }
  });
});
