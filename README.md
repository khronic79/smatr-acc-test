# Два вызова ERC-20 через SmartAccount

Может ли SmartAccount списать 100 LOC с адреса владельца (EOA), если передать
в ERC-20 подписанную владельцем транзакцию целиком? В этом эксперименте
обычный вызов `transfer` списывает токены со SmartAccount, а вызов с байтами
транзакции откатывается. Баланс владельца в обоих случаях остаётся прежним.

## Запуск

Установите зависимости командой `npm ci`. Запустите `npm test` или `npm run demo`.
Hardhat создаёт временную сеть demo с chainId 31337. Для сохранения отчёта в
PowerShell выполните `npm.cmd test | Tee-Object -FilePath demo.log`.

### Запуск в GitHub Codespaces

1. Войдите в GitHub и [откройте репозиторий в Codespaces](https://codespaces.new/khronic79/smatr-acc-test).
2. Выберите ветку `main`, нажмите **Create codespace** и дождитесь открытия редактора.
   Если окружение уже создано, откройте его на [странице Codespaces](https://github.com/codespaces).
3. Откройте **Terminal → New Terminal**. В корне репозитория выполните команды

   ```bash
   nvm install 24
   nvm use 24
   npm ci --include=optional
   npm test
   ```

Hardhat запустит временную сеть внутри Codespace. Отдельный узел, кошелёк
и ключи не нужны. Во втором сценарии ожидается откат со статусом `0`.
Успешный прогон заканчивается строкой `✓ Оба сценария проверены`.

### Ошибка HHE27 в Codespaces

Если Hardhat сообщает `Missing platform package: @nomicfoundation/edr-linux-x64-gnu`,
сначала выполните команды из шага 3 выше, если ещё не запускали их в этом
терминале. Они включают Node.js 24 и переустанавливают зависимости вместе
с платформенными пакетами. Удалять `package-lock.json` не нужно.

Если ошибка осталась, установите недостающий пакет для Linux x64 вручную.
Команда берёт версию EDR из файла фиксации зависимостей проекта.

```bash
EDR_VERSION=$(node -p "require('./package-lock.json').packages['node_modules/@nomicfoundation/edr'].version")
npm install --no-save "@nomicfoundation/edr-linux-x64-gnu@$EDR_VERSION"
npm test
```

## Сравнение двух сценариев

В [скрипте](scripts/demo.ts) владелец подписывает две операции `PackedUserOperation`
v0.8. Ретранслятор отправляет их в [SmartAccount](contracts/SmartAccount.sol).
В обоих случаях `userOp.callData` содержит ABI-кодированный вызов
`execute(token, 0, payload)`. Адрес токена, получатель и сумма перевода одинаковы.
Меняется содержимое `payload`, которое ERC-20 получает как `msg.data`.

```text
Сценарий 1 · Вызов transfer             Сценарий 2 · Транзакция EIP-1559

executeCalldata                         executeCalldata
├── selector execute (0xb61d27f6)       ├── selector execute (0xb61d27f6)
├── target = MockERC20                  ├── target = MockERC20
├── value = 0 ETH                       ├── value = 0 ETH
├── offset = 0x60                       ├── offset = 0x60
├── length = 68 байт                    ├── length = длина транзакции в байтах
├── data (payload)                      ├── data (payload)
│   ├── selector transfer (0xa9059cbb)  │   └── Подписанная транзакция
│   ├── recipient                       │       ├── type = 0x02
│   └── amount = 100 LOC                │       ├── chainId = 31337
└── padding                             │       ├── nonce владельца
                                        │       ├── параметры газа
                                        │       ├── to = MockERC20
                                        │       ├── value = 0 ETH
                                        │       ├── data = тот же transfer
                                        │       ├── accessList
                                        │       └── подпись EOA (yParity, r, s)
                                        └── padding
```

Подпись самой операции хранится отдельно в `userOp.signature` в обоих сценариях.
Во втором сценарии внутри `payload` есть ещё одна подпись. Она относится к
транзакции EIP-1559, которую скрипт подписывает офлайн и отдельно в сеть не отправляет.

## Результаты и проверка

Сценарии выполняются последовательно. Все балансы в таблице указаны в LOC.

| Этап | Владелец (EOA) | SmartAccount | Получатель | Статус транзакции |
|---|---:|---:|---:|---|
| До переводов | 1000 | 200 | 0 | — |
| 1. Вызов transfer | 1000 | 100 | 100 | 1 · успех |
| 2. Подписанная транзакция в payload | 1000 | 100 | 100 | 0 · откат |

1. **Вызов transfer.** Событие `Authorized` показывает владельца и ретранслятора.
   В `ContextObserved` адрес SmartAccount записан как `msg.sender`, а адрес
   ретранслятора — как `tx.origin`. Поле `Transfer.from` подтверждает списание
   со SmartAccount.
2. **Подписанная транзакция.** MockERC20 воспринимает первые четыре байта
   транзакции как селектор. Соответствующей функции в контракте нет, поэтому
   вызов откатывается. В квитанции нет событий. На момент вызова у SmartAccount
   оставалось достаточно токенов для перевода.

В обоих случаях скрипт сверяет квитанции и балансы. По трассировке
`debug_traceTransaction` он находит `CALL` к MockERC20 и побайтово сравнивает
переданные данные с `payload`. Так можно проверить, что даже при откате
вызов дошёл до токена. Состояние сети удаляется после запуска.

## Границы эксперимента

Аккаунт наследует SimpleAccount из @account-abstraction/contracts 0.8.0.
EntryPoint и прокси не разворачиваются. executeDemo проверяет локальную
подпись EIP-191 методом _validateSignature и разбирает аргументы execute.
Вызов токена выполняет Exec.call. Поля газа операции нулевые, газ оплачивает
ретранслятор. Эти подписи не предназначены для реального EntryPoint.
Используйте только тестовые ключи. Полные подписанные байты видны в консоли.

