# FlashDeck

Минималистичный кроссплатформенный (Linux / Windows) комбайн для **MediaTek (mtkclient)**, **Fastboot** и **ADB** на **Electron + React + TypeScript + Python (FastAPI + WebSocket)**.

## Возможности
- **Операции** — автодетект подключённых устройств (`ADB`, `Fastboot`, `MTK BROM / Preloader`), карточка свойств, выбор профиля бренда (`Generic`, `Xiaomi/Redmi/POCO`, `Tecno/Infinix/Itel`, `Realme/Oppo/OnePlus`, `Vivo/iQOO`, `Samsung`), Unlock/Lock Bootloader (`seccfg` / `flashing unlock` / `oem unlock`), авто-бэкап критичных разделов, отключение `vbmeta`, умный дамп preloader (`UFS lu0` / `eMMC boot1` / `dumppreloader`), `gettargetconfig`, перезагрузки, авто-перезагрузка после MTK-операций, помощник установки root (`init_boot` / `boot`).
- **Разделы** — чтение GPT (`mtkclient printgpt`) и разделов `fastboot`, парсер `.txt`/`.xml` scatter, кеш последней GPT-таблицы (`~/.flashdeck/last_gpt.json`), автоопределение `UFS`/`eMMC`, экспорт в `JSON`/`TXT`, drag-and-drop образов на строку раздела и scatter на таблицу, оценка времени чтения больших разделов (`>= 500 MB`).
- **Бэкапы** — инспектор `~/FlashDeckBackups/`: подсветка пустых (`0 байт`) и неполных дампов, сверка с последней GPT и критичными разделами, расчёт `SHA256`, удаление битых файлов и дослив недостающих разделов.
- **Пакеты (ADB)** — просмотр сторонних/системных/всех пакетов, поиск, массовое отключение, включение, удаление для `user 0` и восстановление (`install-existing`).
- **Команды** — готовый список полезных команд `ADB` / `Fastboot` / `MTK` с фильтрами по режиму и бренду, параметрами, ручным запуском произвольной команды и сохранением своих пресетов (`~/.flashdeck/custom_commands.json`).
- **Настройки и проверки** — самопроверка `adb`, `fastboot`, `mtkclient`, Linux `udev` / групп (`plugdev`/`dialout`) и Windows `UsbDk`. При старте, если чего-то не хватает, открывается установщик:
  - скачивает официальный `platform-tools` (`adb`/`fastboot`) в `~/.flashdeck/platform-tools/`;
  - скачивает и настраивает `mtkclient` с отдельным `venv` в `~/.flashdeck/mtkclient/`;
  - на Linux предлагает скопировать готовое `udev`-правило с `ID_MM_DEVICE_IGNORE="1"`, на Windows открывает страницу релиза `UsbDk`.
- **Безопасность и логи** — модальные окна подтверждения с описанием последствий перед опасными действиями, детекция скрытых ошибок (`Failed to format all partitions`, `USBError(5)`, подстановка чужого preloader), автобаннер ожидания USB при MTK-операциях, сворачиваемая и растягиваемая консоль с прогрессом и кнопкой `Стоп`.

## Запуск из исходников

### Linux
```bash
chmod +x start.sh
./start.sh
```

### Windows
Запусти `start.bat` (нужны Python 3.11+ с `Add python.exe to PATH` и Node.js LTS 20/22).

## Сборка пакетов
- **Linux `.deb`:**
  ```bash
  npm run dist:deb
  ```
  Артефакт: `release/flashdeck_0.1.0_amd64.deb`
- **Windows `.exe` (NSIS + Portable):**
  ```powershell
  npm run dist:win
  ```
  Артефакты: `release/FlashDeck-0.1.0-x64-setup.exe` и `release/FlashDeck-0.1.0-x64-portable.exe`
- **GitHub Actions:** [.github/workflows/build.yml](.github/workflows/build.yml) собирает оба пакета по ручному запуску или тегу `v*`.

## Хранение данных
Все настройки, пользовательские команды, кеш GPT, рабочий каталог `mtkclient` и автоустановленные `platform-tools`/`mtkclient` лежат в `~/.flashdeck/`. Бэкапы по умолчанию сохраняются в `~/FlashDeckBackups/`.
