# Развёртывание в Cloudflare

Используются Workers Free, Workers Static Assets, SQLite Durable Objects и Turnstile Free. Все API и страницы работают с одного HTTPS-origin. Конфигурация находится в `wrangler.jsonc`. При первом развёртывании Wrangler создаёт привязку SQLite Durable Object. Таблицы создаются при первом обращении.

## Подготовка

1. Выберите аккаунт на Workers Free. Создайте управляемый виджет Turnstile Free и разрешите хост сайта. Для начала можно пользоваться адресом `slay-award.<ваш-поддомен>.workers.dev`.
2. В Discord Developer Portal добавьте redirect URI `https://<хост>/api/auth/callback`. Укажите точный URI и для локального сервера, если будете проверять реальный вход с локального домена разработки.
3. Для GitHub Actions создайте окружение `production` и настройте его переменные и секреты. Ограничьте API-токен выбранным аккаунтом и правом редактирования Workers Scripts. Для установки маршрута собственного домена могут потребоваться дополнительные права на его зону.
4. Запустите workflow «Развёртывание в Cloudflare» вручную. Для новой базы с импортом включите `maintenance` перед первым развёртыванием. Для ручного запуска экспортируйте те же переменные в защищённую среду и выполните `bash infrastructure/deploy.sh`.

| Где | Значения |
| --- | --- |
| Variables | `CLOUDFLARE_ACCOUNT_ID`, `APP_ORIGIN`, `DISCORD_CLIENT_ID`, `TURNSTILE_SITE_KEY` |
| Secrets | `CLOUDFLARE_API_TOKEN`, `OWNER_DISCORD_ID`, `DISCORD_CLIENT_SECRET`, `TURNSTILE_SECRET_KEY` |
| На время переноса | `MAINTENANCE_TOKEN`, случайный секрет от 32 символов |

`APP_ORIGIN` содержит схему и хост без завершающего слеша. Чтобы позже переключиться на свой домен, привяжите его через **Workers & Pages → Settings → Domains & Routes**, обновите `APP_ORIGIN`, redirect URI Discord и список хостов Turnstile. При необходимости отключите запасной адрес `workers.dev` в конфигурации Wrangler.

[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/) · [Turnstile](https://developers.cloudflare.com/turnstile/get-started/) · [Discord Developer Portal](https://discord.com/developers/applications)

## Перенос из SQLite или YDB

1. При наличии действующего сайта поставьте исходный сайт на паузу и сделайте экспорт `npm run db:backup -- export /закрытый/путь/award.json`. Для YDB передайте `YDB_CONNECTION_STRING` и краткоживущий `YDB_IAM_TOKEN`. Для локальной SQLite укажите `SQLITE_PATH`. Голоса, пользователи, роли, CMS, аудит и изображения включаются. Сессии и счётчики ограничения запросов исключаются.
2. Разверните Cloudflare с `PUBLIC_DISABLED=true` и временным `MAINTENANCE_TOKEN`. При первом переносе оставьте новый Durable Object пустым. Для повторной репетиции используйте отдельное имя Worker.
3. Передайте локальной команде адрес Cloudflare в `APP_ORIGIN` и тот же `MAINTENANCE_TOKEN`. Запустите `npm run db:cloudflare -- restore /закрытый/путь/award.json`. Прерванный импорт можно повторить с тем же файлом. Импорт в заполненную базу отклоняется.
4. Снимите резервную копию уже из Cloudflare командой `npm run db:cloudflare -- export /закрытый/путь/verified.json`. Сверьте содержимое. После развёртывания с `PUBLIC_DISABLED=false` проверьте публичные страницы, вход владельца, состав и итоги. Пользователи заново входят через Discord.
5. Удалите временный секрет переноса через настройки Worker или `npx wrangler secret delete MAINTENANCE_TOKEN`, а также из GitHub Secrets и локальной среды. До окончания проверки сохраняйте исходную базу и копию.

Для последующих резервных копий повторно включите режим паузы и задайте временный ключ. Копии содержат Discord ID и историю голосов. Храните их в закрытом месте.

## Бюджет и аварийная пауза

На Workers Free квоты аккаунта действуют без платного перерасхода. Динамические запросы, исчерпавшие квоту, возвращают ошибки до её восстановления. Cloudflare документирует для Free 100 000 запросов Worker в сутки, 100 000 запросов Durable Objects, 5 млн чтений и 100 000 записей строк SQLite в сутки. Сверьте актуальные ограничения в своём аккаунте. Статика обслуживается без вызова Worker, если маршрут не относится к API. Публичный сайт не ведёт постоянного опроса результатов.

Пороги Яндекс Биллинга в рублях к Cloudflare не переносятся. Основной способ удержать бюджет в 0 ₽ — оставаться на Free и не подключать платные дополнения. Для аварийной паузы разверните через workflow с `maintenance` или запустите скрипт развёртывания с `PUBLIC_DISABLED=true`. Эта конфигурация направляет новые запросы страниц и API через Worker и возвращает HTTP 503. Ключ переноса открывает только служебные маршруты. База сохраняется. Переключение одной переменной через панель Cloudflare останавливает API, а правила прямой выдачи статики остаются действующими до следующего развёртывания. Расход и квоты после смены тарифного плана требуют отдельного контроля.

[Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) · [Квоты SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)
