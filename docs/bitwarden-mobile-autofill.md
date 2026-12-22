# Bitwarden: мобильное автозаполнение по DAL-связям

Связи типа [`dal_android_credentials`](api.md#типы-связей) уже содержат `target` в формате
`androidapp://<package>` — это значение URI, которое понимает мобильный Bitwarden для Android.
Добавление такого URI в запись входа позволяет Bitwarden предлагать сохранённые логин и пароль
в соответствующем приложении. Исходные данные — [Digital Asset Links](https://developers.google.com/digital-asset-links).

## Сопоставление

1. Возьмите website URI из поля **Website (URI)** записи входа (например, `https://ya.ru/`).
   Используйте `hostname` этого URI, а не весь URL и не имя бренда.
2. Ищите связи `dal_android_credentials`, у которых `hostname(source)` **точно** совпадает
   с `hostname` сайта. Регистр не важен; завершающая точка отбрасывается.
   Связь с `ya.ru` не распространяется на `passport.ya.ru`, `sub.ya.ru`, `ya.ru.evil.test`
   или `yandex.ru`. Не переносите её на родительский домен или соседний поддомен.
3. Возьмите `target` подходящей связи без изменений. Набор уже отфильтрован сборщиком:
   в нём только `delegate_permission/common.get_login_creds`, опубликованный SHA-256
   сертификат и не-пререлизные пакеты.
4. Добавьте URI в ту же запись входа отдельным полем **Website (URI)**. Match detection
   оставьте по умолчанию (Base domain): для `androidapp://<package>` Bitwarden сравнивает
   полный URI с пакетом приложения. Не задавайте для него `Starts with` или регулярное
   выражение.
5. Перечитайте запись после синхронизации: URI должен присутствовать в `login.uris` с
   `match: null`; пароль, логин, коллекцию и остальные поля не меняйте.

Помощник для точного сопоставления:

```bash
node scripts/bitwarden-mobile-uris.mjs https://ya.ru/ https://hh.ru/
node scripts/bitwarden-mobile-uris.mjs --json https://ya.ru/
```

`--dataset FILE` использует сохранённый `relationships.json` или фильтр `dal-android` вместо API.
Скрипт ничего не читает и не записывает в хранилище паролей и не проверяет установленные
приложения: он только выбирает кандидатов из публичных связей.
Для сайта принимается HTTP(S) URI; URI без схемы трактуется как `https://`, в том числе с портом
(`ya.ru:8443/path`). Некорректный URL или не-HTTP схема дают пустой результат, а не подстановку
случайного hostname.

## Унаследованные URI Chrome/Google Password Manager

В импортированных хранилищах встречается URI вида `android://<hash>@<package>/` из Chrome.
Bitwarden не считает его URI для автозаполнения в приложении. Из такой строки можно взять
пакет после `@` (без завершающего `/`) и добавить отдельный `androidapp://<package>`.
Функции `legacyAndroidPackage` и `legacyAndroidAppUri` делают это в том же модуле;
старый URI можно оставить — он не участвует в android-app совпадении.

## Чего не делать

- Не использовать `androidapp://<package>` без связи с сайтом записи: совпадение пакета не
  доказывает, что приложение относится к этому аккаунту.
- Не преобразовывать `appleapp://TEAMID.bundle` из `apple_webcredentials` в `iosapp://`
  автоматически: это другой формат и другая область доказательств. В этой заметке рассматривается
  только Android. Для iOS Bitwarden использует website URI и associated domains приложения.
- Не выдавать совпадение имени пакета за безопасность приложения. Android не гарантирует
  уникальность имён пакетов; устанавливайте приложения из доверенных магазинов (предупреждение
  Bitwarden в [документации по URI](https://bitwarden.com/help/uri-match-detection/#find-uris-for-mobile-apps)).

## Проверка 22.12.2026

На рабочем хранилище Bitwarden/Vaultwarden по этому правилу обновлено **120 записей** и добавлено
**182 URI**; данные сверены повторной синхронизацией. Из них:

- **109** — записи из экспорта Google Password Manager с унаследованным `android://...@<package>/`;
  для каждой добавлен соответствующий `androidapp://<package>`;
- **71** — 9 записей, у которых hostname сайта точно совпал с `source` в `dal-android` v2.0.10
  (37 уникальных `target`); записи с техническими токенами не изменялись;
- **2** — записи LinkedIn, по одной на аккаунт: официальный
  [assetlinks.json](https://www.linkedin.com/.well-known/assetlinks.json) публикует
  `com.linkedin.android` с `delegate_permission/common.get_login_creds` и SHA-256 сертификата.
  LinkedIn не входит в российский срез `dal_android_credentials`, поэтому это отдельная проверка;
  в набор данных она не добавлена.

Персональные данные хранилища (логины, пароли, идентификаторы записей) в репозиторий не попали.
