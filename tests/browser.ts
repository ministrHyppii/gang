import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { sqlite } from '../database/sqlite.ts';
import { digest } from '../backend/src/auth.ts';
import { bootstrap } from '../backend/src/service.ts';

const directory = await mkdtemp(join(tmpdir(), 'slay-browser-'));
const database = join(directory, 'test.sqlite');
const owner = '100000000000000001';
const voter = '100000000000000002';
const port = '3011';
const origin = `http://localhost:${port}`;
const store = sqlite(database);
await bootstrap(store);
await store.run(async tx => {
  for (const id of [owner, voter]) {
    await tx.put('users', { id, scope: '', name: id === owner ? 'Владелец теста' : 'Участник теста', avatar: '', createdAt: Date.now() });
    await tx.put('sessions', { id: digest(id), scope: 'session', userId: id, csrf: 'test-csrf', expires: Date.now() + 300_000 });
  }
});
const server = spawn(process.execPath, ['backend/src/local.ts'], {
  env: { ...process.env, APP_ORIGIN: origin, PORT: port, SQLITE_PATH: database, OWNER_DISCORD_ID: owner, YDB_CONNECTION_STRING: '', DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '', TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' },
  stdio: 'inherit',
});
try {
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (server.exitCode !== null) throw new Error('Стенд завершился до запуска');
    try { if ((await fetch(origin + '/api/site')).ok) { ready = true; break; } } catch { /* ждём запуска */ }
    await new Promise(resolve => setTimeout(resolve, 125));
  }
  assert.ok(ready, 'Стенд должен ответить');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const pageErrors: string[] = [];
    mobile.on('pageerror', error => pageErrors.push(error.message));
    await mobile.goto(origin);
    await expect(mobile.getByRole('heading', { name: 'GANG AWARD' })).toBeVisible();
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
    await mobile.getByRole('button', { name: 'Меню' }).click();
    await mobile.getByRole('link', { name: 'Правила', exact: true }).click();
    await expect(mobile.getByRole('heading', { name: 'Правила премии' })).toBeVisible();
    await mobile.goto(origin + '/admin');
    await expect(mobile.getByText('Войдите через Discord для доступа к панели.')).toBeVisible();
    await mobile.close();

    const administrator = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await administrator.addCookies([{ name: 'slay_session', value: owner, url: origin, httpOnly: true }]);
    const panel = await administrator.newPage();
    panel.on('pageerror', error => pageErrors.push(error.message));
    panel.on('dialog', dialog => dialog.accept());
    await panel.goto(origin + '/admin');
    await expect(panel.getByRole('heading', { name: 'Управление премией' })).toBeVisible();
    await expect(panel.getByText('Пользователи', { exact: true }).last()).toBeVisible();
    await panel.getByRole('button', { name: 'Участники', exact: true }).click();
    await panel.getByRole('button', { name: 'Создать' }).click();
    await panel.getByLabel('Название').fill('Участник браузерного теста');
    await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(panel.getByRole('status')).toHaveText('Сохранено');
    await panel.getByRole('button', { name: 'Состав номинаций' }).click();
    await panel.getByRole('button', { name: 'Создать' }).click();
    await panel.getByLabel('Номинация', { exact: true }).selectOption('best-gang');
    await panel.getByLabel('Загрузить: Фото для этой номинации').setInputFiles('frontend/public/assets/games.webp');
    await expect(panel.getByRole('img', { name: 'Предпросмотр: Фото для этой номинации' })).toBeVisible();
    await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(panel.locator('.status-message')).toHaveText('Сохранено');
    await panel.getByRole('button', { name: 'Оформление и тексты' }).click();
    await panel.getByLabel('Надпись на кнопке голосования').fill('Отдать голос');
    await panel.getByRole('button', { name: 'Опубликовать' }).click();
    await expect(panel.locator('.status-message')).toHaveText('Сохранено');
    await panel.getByRole('button', { name: 'Страницы', exact: true }).click();
    await panel.getByRole('button', { name: 'Добавить блок' }).click();
    await panel.getByLabel('Заголовок или подпись').fill('Новый блок главной');
    await panel.getByRole('button', { name: 'Предпросмотр' }).click();
    await expect(panel.getByRole('heading', { name: 'Новый блок главной' })).toBeVisible();
    await panel.getByRole('button', { name: 'Опубликовать' }).click();
    await expect(panel.getByRole('status')).toHaveText('Сохранено');
    const period = await administrator.request.put(origin + '/api/admin/period', {
      headers: { origin, 'x-csrf-token': 'test-csrf' },
      data: { id: 'main', startsAt: new Date(Date.now() - 10_000).toISOString(), endsAt: new Date(Date.now() + 3600_000).toISOString(), status: 'scheduled', publication: 'auto' },
    });
    assert.equal(period.status(), 200);
    const participant = await browser.newContext();
    await participant.addCookies([{ name: 'slay_session', value: voter, url: origin, httpOnly: true }]);
    const ballot = await participant.newPage();
    ballot.on('pageerror', error => pageErrors.push(error.message));
    await ballot.goto(origin);
    await expect(ballot.getByRole('heading', { name: 'Новый блок главной' })).toBeVisible();
    await ballot.getByRole('link', { name: 'Номинации', exact: true }).click();
    await ballot.getByRole('link', { name: 'Лучшая банда' }).click();
    const photo = ballot.getByRole('img', { name: 'Участник браузерного теста' });
    await expect(photo).toHaveAttribute('src', /^\/api\/media\//);
    await expect.poll(() => photo.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await ballot.getByRole('checkbox', { name: 'Выбрать' }).check();
    await ballot.getByRole('button', { name: 'Отдать голос' }).click();
    await expect(ballot.getByText('Выбор сохранён.')).toBeVisible();
    await ballot.reload();
    await expect(ballot.getByText('Ваш голос')).toBeVisible();
    await ballot.getByRole('link', { name: 'Итоги', exact: true }).click();
    await expect(ballot.getByText('Итоги станут доступны после завершения голосования.')).toBeVisible();
    assert.deepEqual(pageErrors, []);
    console.log('Playwright: мобильная навигация, защита панели, CMS и голосование прошли.');
  } finally { await browser.close(); }
} finally {
  if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  await rm(directory, { recursive: true, force: true });
}
