import assert from "node:assert/strict";
import {
  Wallet, ZeroAddress, formatEther, getBytes, ZeroHash, keccak256, parseEther,
  type TransactionReceipt,
} from "ethers";
import { network } from "hardhat";

// Подготовка локальной сети и участников эксперимента.
const { ethers } = await network.create("demo");
const provider = ethers.provider;
const { chainId } = await provider.getNetwork();
assert.equal(chainId, 31337n);
console.log(`Локальная сеть Hardhat · chainId ${chainId} · временное состояние`);
function step(title: string) {
  console.log("\n" + "─".repeat(72) + "\n" + title);
}
step("Подготовка · Разворачиваем MockERC20 и SmartAccount");

// Владелец подписывает операции, а ретранслятор отправляет их в executeDemo.
const [relayer, recipient] = await ethers.getSigners();
const owner = Wallet.createRandom().connect(provider);
const token = await ethers.deployContract("MockERC20", [], relayer);
const sa = await ethers.deployContract("SmartAccount", [owner.address], relayer);
const target = await token.getAddress();
const account = await sa.getAddress();

const names = new Map([
  [owner.address, "Владелец (EOA)"],
  [account, "SmartAccount"],
  [recipient.address, "Получатель"],
  [relayer.address, "Ретранслятор"],
  [target, "MockERC20"],
  [ZeroAddress, "Нулевой адрес"],
]);
const identify = (address: string) => `${names.get(address) ?? "Адрес"} ${address}`;
for (const address of names.keys()) {
  if (address !== ZeroAddress) console.log(identify(address));
}

// Данные каждой транзакции и её события запрашиваем у локального узла по хешу.
async function evidence(label: string, hash: string, status = 1) {
  const receipt = await provider.getTransactionReceipt(hash);
  assert.ok(receipt, "Узел не вернул квитанцию");
  console.log(`\n${label} · блок №${receipt.blockNumber} · статус ${receipt.status} · газ ${receipt.gasUsed}`);
  console.log("  Хеш:", receipt.hash);
  console.log("  От:", identify(receipt.from));
  console.log("  Кому:", identify(receipt.to ?? receipt.contractAddress!));
  assert.equal(receipt.status, status);
  if (!receipt.logs.length) console.log("  Событий в квитанции нет.");
  for (const log of receipt.logs) {
    const contract = log.address === target ? token : sa;
    const parsed = contract.interface.parseLog(log);
    assert.ok(parsed);
    console.log(`  Лог #${log.index} · ${names.get(log.address)}.${parsed.name}`);
    parsed.fragment.inputs.forEach((input, i) => {
      const value = parsed.args[i];
      const shown = input.type === "address" ? identify(value) : String(value);
      const units = parsed.name === "Transfer" && i === 2 ? ` (${formatEther(value)} LOC)` : "";
      console.log(`    ${input.name}: ${shown}${units}`);
    });
  }
  return receipt;
}

await evidence("Развёртывание токена", token.deploymentTransaction()!.hash);
const deployment = await evidence("Развёртывание аккаунта", sa.deploymentTransaction()!.hash);
assert.equal(event(deployment, sa, "SimpleAccountInitialized")[1], owner.address);

// Владелец получает ETH для оплаты газа и 1000 токенов. SA получит запас на оба перевода.
const funding = await relayer.sendTransaction({
  to: owner.address,
  value: parseEther("1"),
});
await evidence("Пополняем EOA для оплаты газа", funding.hash);
console.log("  Баланс EOA:", formatEther(await provider.getBalance(owner.address)), "ETH");

async function mint(to: string, value: bigint) {
  const tx = await token.mint(to, value);
  const receipt = await evidence("Выпуск токенов", tx.hash);
  assert.deepEqual([...event(receipt, token, "Transfer")], [ZeroAddress, to, value]);
}
await mint(owner.address, parseEther("1000"));

// Во всех сценариях используем один и тот же ABI-вызов transfer на 100 токенов.
const amount = parseEther("100");
const data = token.interface.encodeFunctionData("transfer", [
  recipient.address,
  amount,
]);

// Порядок ожидаемых балансов во всех проверках совпадает с порядком адресов.
const addresses = [owner.address, account, recipient.address, relayer.address];
let previous: bigint[] | undefined;

async function balances(label: string, ...expected: number[]) {
  const blockTag = await provider.getBlockNumber();
  const actual: bigint[] = await Promise.all(
    addresses.map((a) => token.balanceOf(a, { blockTag })),
  );

  // У MockERC20 18 знаков после запятой, поэтому подходит parseEther.
  assert.deepEqual(
    actual,
    expected.map((x) => parseEther(String(x))),
  );
  console.log(`\n✓ ${label} · balanceOf на блоке №${blockTag} (LOC)`);
  console.table(addresses.map((address, i) => ({
    Участник: names.get(address),
    Было: previous ? formatEther(previous[i]) : "—",
    Стало: formatEther(actual[i]),
    Изменение: previous ? formatEther(actual[i] - previous[i]) : "—",
  })));
  previous = actual;
}

// В одной транзакции события могут выпускать несколько контрактов.
// Проверяем и адрес контракта, и сигнатуру события.
function event(receipt: any, contract: any, name: string) {
  const topic = contract.interface.getEvent(name).topicHash;
  const logs = receipt.logs.filter(
    (log: any) => log.address === contract.target && log.topics[0] === topic,
  );

  assert.equal(logs.length, 1, name);
  return contract.interface.parseLog(logs[0]).args;
}

// Сопоставляем контекст вызова внутри ERC-20 с фактическим списанием токенов.
function verify(receipt: TransactionReceipt, sender: string, origin: string) {
  assert.equal(receipt.status, 1);
  assert.equal(receipt.from, origin);

  const context = event(receipt, token, "ContextObserved");
  assert.deepEqual([...context], [sender, origin]);
  assert.deepEqual([...event(receipt, token, "Transfer")], [
    sender,
    recipient.address,
    amount,
  ]);
  console.log(`  ✓ msg.sender = Transfer.from = ${identify(context.sender)}`);
  console.log(`  ✓ tx.origin = отправитель транзакции = ${identify(context.origin)}`);

  // Только executeDemo выпускает событие с адресами подписанта и ретранслятора.
  if (sender === account && origin === relayer.address) {
    assert.deepEqual([...event(receipt, sa, "Authorized")], [
      owner.address,
      relayer.address,
    ]);
  }
}

// После отката события исчезают. Проверяем входные байты CALL по стеку и памяти EVM.
async function checkTokenCall(hash: string, payload: string) {
  const trace = await provider.send("debug_traceTransaction", [hash, {
    disableStorage: true,
    disableMemory: false,
  }]);
  const calls = trace.structLogs.filter((log: any) =>
    log.op === "CALL" && log.stack.at(-2).slice(-40).toLowerCase() === target.slice(2).toLowerCase(),
  );
  assert.equal(calls.length, 1);
  const { stack, memory } = calls[0];
  const word = (n: number) => Number.parseInt(stack.at(-n), 16);
  const start = word(4) * 2;
  const end = start + word(5) * 2;
  const bytes = memory.map((part: string) => part.replace(/^0x/, "")).join("");
  assert.equal("0x" + bytes.slice(start, end), payload);
  console.log("  ✓ Трассировка EVM: CALL →", target, "· совпали все байты:", word(5));
}

// Внешний callData задаёт вызов аккаунта. Внутренний payload получает токен.
async function submit(payload: string, expectedStatus: 0 | 1) {
  const callData = sa.interface.encodeFunctionData("execute", [target, 0n, payload]);

  // Формат PackedUserOperation v0.8. Без EntryPoint газ оплачивает ретранслятор.
  const op = {
    sender: account,
    nonce: await sa.nonce(),
    initCode: "0x",
    callData,
    accountGasLimits: ZeroHash,
    preVerificationGas: 0n,
    gasFees: ZeroHash,
    paymasterAndData: "0x",
    signature: "0x",
  };
  const digest = await sa.operationHash(op);
  op.signature = await owner.signMessage(getBytes(digest));
  // Сокращаем только вывод. В контракт передаём исходный объект с полными байтами.
  console.log("Подписанная UserOperation (PackedUserOperation v0.8):", {
    ...op,
    callData: `${op.callData.slice(0, 10)}… (execute, ${getBytes(op.callData).length} байт)`,
  });
  console.log("Вложенные байты для ERC-20:", payload);
  console.log("Локальный хеш операции:", digest);

  // Передаём явный лимит газа, чтобы и откат попал в локальный блок.
  const tx = await sa.executeDemo(op, { gasLimit: 500_000n });
  const receipt = await evidence("Ретранслятор → SmartAccount.executeDemo", tx.hash, expectedStatus);
  assert.equal(receipt.from, relayer.address);
  assert.equal(receipt.to, account);

  // Получаем транзакцию из блока и проверяем оба уровня кодирования.
  const mined = await provider.getTransaction(tx.hash);
  assert.ok(mined);
  const [submitted] = sa.interface.decodeFunctionData("executeDemo", mined.data);
  assert.equal(submitted.callData, callData);
  assert.equal(submitted.signature, op.signature);
  const decoded = sa.interface.decodeFunctionData("execute", submitted.callData);
  assert.deepEqual([...decoded], [target, 0n, payload]);
  await checkTokenCall(tx.hash, payload);
  console.log("  ✓ В блоке подтверждены подпись и аргументы execute, включая все байты payload.");

  const after = await sa.nonce();
  assert.equal(after, op.nonce + BigInt(expectedStatus));
  console.log("  nonce SA до и после:", String(op.nonce), "→", String(after));
  return receipt;
}

// У аккаунта останется достаточно средств для второго перевода.
await mint(account, 2n * amount);
await balances("Начальные балансы", 1000, 200, 0, 0);
const ownerNonce = await provider.getTransactionCount(owner.address);

step("1. UserOperation с ABI-вызовом transfer(address,uint256)");
console.log("Селектор:", data.slice(0, 10));
console.log("Получатель:", recipient.address, "· сумма:", formatEther(amount), "LOC");
const success = await submit(data, 1);
verify(success, account, relayer.address);
await balances("Токены списаны со SmartAccount", 1000, 100, 100, 0);

step("2. UserOperation с подписанной транзакцией EIP-1559 вместо ABI-вызова");
// Подписываем тот же перевод офлайн. Отдельно в сеть транзакцию не отправляем.
const raw = await owner.signTransaction({
  type: 2,
  chainId,
  nonce: ownerNonce,
  to: target,
  data,
  value: 0n,
  gasLimit: 120_000n,
  maxFeePerGas: 10_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
});
console.log("Хеш вложенной транзакции:", keccak256(raw));
console.log("Первые 4 байта:", raw.slice(0, 10), "· селектор transfer:", data.slice(0, 10));
assert.equal(token.interface.getFunction(raw.slice(0, 10)), null);
console.log("В ABI MockERC20 нет функции с таким селектором.");

const reverted = await submit(raw, 0);
assert.equal(reverted.logs.length, 0);
assert.equal(await provider.getTransactionCount(owner.address), ownerNonce);
assert.equal(await provider.getTransaction(keccak256(raw)), null);
await balances("Откат без перевода токенов", 1000, 100, 100, 0);

step("✓ Оба сценария проверены");
console.log("1. Селектор и параметры transfer привели к списанию 100 LOC со SmartAccount.");
console.log("2. Передача всей транзакции вызвала откат. Балансы и nonce EOA не изменились.");
