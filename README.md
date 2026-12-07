<div align="center">

# Rezka2TapeOp

Минималистичное дополнение для **HDrezka Improvement**, встраивающее плеер **TapeOp**, рейтинги **IMDb / Rotten Tomatoes** и расширенное управление просмотром.

[![Версия](https://img.shields.io/github/v/release/TheUserIsNotFound/Rezka2TapeOp?style=flat-square&label=Версия&labelColor=1f2328&color=2ea043)](https://github.com/TheUserIsNotFound/Rezka2TapeOp/releases/latest)
[![Скачиваний](https://img.shields.io/github/downloads/TheUserIsNotFound/Rezka2TapeOp/total?style=flat-square&label=Установок&labelColor=1f2328&color=3b82f6)](https://github.com/TheUserIsNotFound/Rezka2TapeOp/releases)
[![Issues](https://img.shields.io/github/issues/TheUserIsNotFound/Rezka2TapeOp?style=flat-square&label=Issues&labelColor=1f2328&color=6e7681)](https://github.com/TheUserIsNotFound/Rezka2TapeOp/issues)

<br>

[Возможности](#возможности) · [Установка](#установка) · [Использование](#использование) · [Обновление](#обновление) · [FAQ](#решение-проблем)

</div>

---

## Возможности

- **Плеер TapeOp в списке озвучек** — встраивается первым пунктом в стиле *HDrezka Improvement*, синхронизирует озвучку, сезон и серию со списком `/continue/` и блокирует фоновые горячие клавиши штатного плеера.
- **Рейтинги и каталог** — оценки IMDb и Rotten Tomatoes, отдельный столбец и сортировка по IMDb на странице «Досмотреть», скрытие или затемнение просмотренного в подборках и «Лучшем».
- **Контроль просмотра** — кнопка «Посмотреть позже», переключатель «История просмотра» (отключение автосохранения в плеерах Rezka и TapeOp) и защита статуса «Просмотрено» от сброса.
- **Единые настройки** — 33 опции, сгруппированные по категориям в разделе **«Свои функции»** внутри меню **HDrezka Improvement**.

---

## Установка

> [!IMPORTANT]
> Соблюдайте порядок установки: сначала базовый скрипт **HDrezka Improvement**, затем **Rezka2TapeOp**.

### 1. Менеджер юзерскриптов

Установите **[Tampermonkey](https://www.tampermonkey.net/)** для вашего браузера *(для Opera рекомендуется **[Violentmonkey](https://violentmonkey.github.io/)**).*

<details>
<summary>Важная настройка для Chrome / Edge / Brave / Vivaldi (Manifest V3)</summary>

1. Откройте `chrome://extensions` и включите **«Режим разработчика»** (справа сверху).
2. В браузерах на базе **Chromium 138+** также откройте **«Сведения»** у Tampermonkey и включите **«Разрешить пользовательские скрипты»**.

</details>

<details>
<summary>Настройка для Opera</summary>

В настройках **Violentmonkey** включите пункт **«Разрешить доступ к результатам на странице поиска»**, иначе скрипты могут не запускаться.

</details>

### 2. Базовый скрипт — HDrezka Improvement

1. Перейдите на страницу **[HDrezka Improvement (Greasy Fork)](https://greasyfork.org/ru/scripts/425494-hdrezka-improvement)**.
2. Нажмите **«Установить этот скрипт»** и подтвердите установку в Tampermonkey.

### 3. Скрипт — Rezka2TapeOp

Нажмите на кнопку ниже — Tampermonkey автоматически откроет окно установки:

<p>
  <a href="https://github.com/TheUserIsNotFound/Rezka2TapeOp/releases/latest/download/Rezka2TapeOp.user.js">
    <img src="https://img.shields.io/badge/Установить_Rezka2TapeOp-2ea043?style=for-the-badge&logo=tampermonkey&logoColor=white" alt="Установить Rezka2TapeOp">
  </a>
</p>

<sub>Или скачайте нужную версию вручную на странице <a href="https://github.com/TheUserIsNotFound/Rezka2TapeOp/releases">Releases</a>.</sub>

---

## Использование

1. Откройте **HDrezka** (или ваше рабочее зеркало).
2. Кликните по иконке **Tampermonkey** и убедитесь, что активны оба скрипта: `HDrezka Improvement` и `Rezka2TapeOp`.
3. **Настройки:** откройте меню **HDrezka Improvement** в шапке сайта — внутри появится раздел **«Свои функции»** с категориями переключателей.
4. **Плеер TapeOp:** на странице фильма или сериала выберите пункт **TapeOp** в начале списка озвучек. При переключении на озвучки Rezka неактивный плеер автоматически ставится на паузу.

---

## Обновление

Обновления приходят **автоматически** через GitHub Releases — при выходе новой версии Tampermonkey сам предложит обновиться.

Для ручной проверки: **иконка Tampermonkey ➔ «Проверить обновления скриптов»**.

---

## Решение проблем

<details>
<summary>Скрипт или раздел «Свои функции» не отображаются</summary>

1. Проверьте, включены ли **«Режим разработчика»** и **«Разрешить пользовательские скрипты»** (для Chromium 138+).
2. Убедитесь, что **HDrezka Improvement** установлен и включён.
3. Перезагрузите страницу с очисткой кэша (`Ctrl + F5` / `Cmd + Shift + R`).

</details>

<details>
<summary>Ошибка или конфликт после обновления</summary>

1. Обновите оба скрипта до последних версий.
2. Откройте консоль браузера (`F12` ➔ **Console**) и посмотрите текст ошибки.
3. Создайте обращение в разделе [Issues](https://github.com/TheUserIsNotFound/Rezka2TapeOp/issues), указав браузер, версию скрипта и скриншот проблемы.

</details>
