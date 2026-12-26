import {expect, test} from '@playwright/test';

test('phone switches terminals and clears the previous conversation and draft', async ({page}) => {
  await page.setViewportSize({width: 375, height: 812});
  const terminals = ['办公室', '笔记本'].map((device, index) => ({
    device, terminalId: String(index), online: true, ready: true, expiresAt: '2030-01-01',
    projects: [{id: 'same', name: 'Bridge'}],
  }));
  await page.route('**/api/v1/remote/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/status')) return route.fulfill({json: {state: 'EXPIRED'}});
    if (url.pathname.endsWith('/workspace')) return route.fulfill({json: {...terminals[0], terminals}});
    const target = url.searchParams.get('terminalId');
    const data = route.request().postDataJSON().kind === 'threads'
      ? [{id: 'thread', title: '会话 ' + target}] : {running: false, messages: [{role: 'assistant', id: '1', text: '上次回复'}]};
    return route.fulfill({json: {data}});
  });
  await page.goto('/remote');
  await page.getByRole('button', {name: 'Bridge', exact: true}).click();
  await page.getByText('会话 0').click();
  await expect(page.getByText('上次回复')).toBeVisible();
  await page.getByLabel('消息', {exact: true}).fill('未发送');
  await page.getByLabel('切换终端').selectOption('1');
  await expect(page.getByText('上次回复')).toHaveCount(0);
  await page.getByRole('button', {name: 'Bridge', exact: true}).click();
  await page.getByText('会话 1').click();
  await expect(page.getByLabel('消息', {exact: true})).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
