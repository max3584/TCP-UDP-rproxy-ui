// rproxy-api v0.5.2 の tls.upstream.dtls_engine（udp の terminate で転送先へ DTLS で再暗号化するときの実装。
// features.dtls_upstream_engines・dtls_upstream_engine_default）を「転送先へ DTLS で再暗号化する」の下から選び、
// 選んだときだけ書くこと（既定は書かない）、変更の画面でそのまま保存しても残ること、詳細画面に出ることを確かめる。
// features.dtls_upstream_engines を返さない rproxy（v0.5.1 以前）では欄を出さないこと、選択肢と既定の名前が node の答えから来ることは、
// capabilities の応答を差し替えて確かめる。rproxy が DTLS の終端か dtls_upstream_engines に対応していないか、openssl がなければ飛ばす
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { SAME_ORIGIN } from './global-setup';

const RULE_PORT = 19583;
const BACKEND_PORT = 19584;
// udp のルールの TLS のタブの名前は「DTLS」（tcp では「TLS / DTLS」）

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

// 再暗号化を選ぶ（欄は再暗号化するときだけ出る）
async function reencrypt(page: Page): Promise<void> {
  await page.getByLabel('転送先へ DTLS で再暗号化する').check();
  await page.locator('#rule-upstream-name').fill('back.test');
}

// capabilities の features を差し替える（undefined の項目は消す）
async function withFeatures(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.unroute('**/api/forward/capabilities*');
  await page.route('**/api/forward/capabilities*', async (route) => {
    const res = await route.fetch();
    const body = await res.json() as Record<string, any>;
    const features: Record<string, unknown> = { ...(body.features ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete features[k];
      else features[k] = v;
    }
    await route.fulfill({ response: res, json: { ...body, features: features } });
  });
}

test.describe('DTLS implementation towards the backend (tls.upstream.dtls_engine)', () => {
  let dir = '';
  test.beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rproxy-ui-dtls-upstream-engine-'));
  });
  test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('hidden when rproxy does not list features.dtls_upstream_engines, choices and default come from the node', async ({ page }) => {
    const caps = await capabilities(page);
    test.skip(caps.dtls !== true, 'rproxy-api does not terminate DTLS');
    // v0.5.1 以前の rproxy：dtls_upstream_engines を返さない
    await withFeatures(page, { dtls_upstream_engines: undefined, dtls_upstream_engine_default: undefined });
    await udpTerminateForm(page);
    await reencrypt(page);
    await expect(page.locator('#rule-upstream-name')).toHaveValue('back.test');
    await expect(page.locator('#rule-upstream-dtls-engine')).toHaveCount(0);

    // v0.5.2 の rproxy：既定（webrtc）を名前で出す
    await withFeatures(page, { dtls_upstream_engines: ['webrtc', 'dtls13'], dtls_upstream_engine_default: 'webrtc' });
    await udpTerminateForm(page);
    // 再暗号化しなければ出ない
    await expect(page.locator('#rule-upstream-dtls-engine')).toHaveCount(0);
    await reencrypt(page);
    const select = page.locator('#rule-upstream-dtls-engine');
    await expect(select).toHaveValue('');
    await expect(select.locator('option')).toHaveText(['既定（webrtc）', 'webrtc', 'dtls13']);
    await expect(page.getByTestId('dtls-upstream-engine-group-note')).toContainText('v0.5.1 以前のノード');

    // webrtc をやめた rproxy：node が挙げるものだけ（終端の実装の選択も同じ）
    await withFeatures(page, {
      dtls_upstream_engines: ['dtls13'], dtls_upstream_engine_default: 'dtls13', dtls_engines: ['dtls13'], dtls_engine_default: 'dtls13',
    });
    await udpTerminateForm(page);
    await reencrypt(page);
    await expect(page.locator('#rule-upstream-dtls-engine option')).toHaveText(['既定（dtls13）', 'dtls13']);
    await expect(page.locator('#rule-dtls-engine option')).toHaveText(['既定（dtls13）', 'dtls13']);
  });

  test('a picked engine is written, kept on edit, and left out again at the default', async ({ page }) => {
    const caps = await capabilities(page);
    const engines: unknown = caps.features?.dtls_upstream_engines;
    test.skip(caps.dtls !== true || !Array.isArray(engines) || !engines.includes('dtls13'), 'rproxy-api does not take tls.upstream.dtls_engine yet');
    const pki = selfSigned(dir);
    test.skip(!pki, 'openssl is not available');
    await deleteRule(page);
    try {
      await udpTerminateForm(page);
      await page.getByRole('button', { name: '＋ 証明書を追加' }).click();
      await page.locator('#rule-cert-0-cert').fill(pki!.cert);
      await page.locator('#rule-cert-0-key').fill(pki!.key);
      await reencrypt(page);
      await page.locator('#rule-upstream-dtls-engine').selectOption('dtls13');
      await page.getByRole('button', { name: 'ルールを追加' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      await expect(page.getByTestId('dtls-upstream-engine-detail')).toContainText('dtls13');
      expect((await storedRule(page)).tls.upstream.dtls_engine).toBe('dtls13');

      // 変更の画面でそのまま保存しても残る
      await page.getByRole('link', { name: '編集' }).click();
      await page.getByRole('tab', { name: 'DTLS', exact: true }).click();
      await expect(page.locator('#rule-upstream-dtls-engine')).toHaveValue('dtls13');
      await page.getByRole('button', { name: '変更を保存' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      expect((await storedRule(page)).tls.upstream.dtls_engine).toBe('dtls13');

      // 既定に戻すと書かない（rproxy の既定に従う）
      await page.getByRole('link', { name: '編集' }).click();
      await page.getByRole('tab', { name: 'DTLS', exact: true }).click();
      await page.locator('#rule-upstream-dtls-engine').selectOption('');
      await page.getByRole('button', { name: '変更を保存' }).click();
      await expect(page).toHaveURL(new RegExp(`/rules/udp/127\\.0\\.0\\.1/${RULE_PORT}$`));
      await expect(page.getByTestId('dtls-upstream-engine-detail')).toContainText('既定');
      const stored = await storedRule(page);
      expect(stored.tls.upstream.tls).toBe(true);
      expect('dtls_engine' in stored.tls.upstream).toBe(false);
    } finally {
      await deleteRule(page);
    }
  });
});
