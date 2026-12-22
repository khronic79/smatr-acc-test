// SPDX-License-Identifier: ISC
pragma solidity ^0.8.39;

import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {UserOperationLib} from "@account-abstraction/contracts/core/UserOperationLib.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {SimpleAccount} from "@account-abstraction/contracts/accounts/SimpleAccount.sol";
import {Exec} from "@account-abstraction/contracts/utils/Exec.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";

// Local experiment only. No EntryPoint or production wallet safeguards.
contract SmartAccount is SimpleAccount {
    uint256 public nonce;
    event Authorized(address signer, address caller);

    // Standalone deployment for the local demo. No proxy or EntryPoint.
    constructor(address owner_) SimpleAccount(IEntryPoint(address(0))) {
        require(owner_ != address(0), "Zero owner");
        _initialize(owner_);
    }

    // Локальный хеш для демонстрации без EntryPoint. Поле signature в него не входит.
    function operationHash(PackedUserOperation calldata op) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), UserOperationLib.hash(op, bytes32(0))));
    }

    // В обоих сценариях ретранслятор передаёт подписанную операцию одного формата.
    function executeDemo(PackedUserOperation calldata op) external {
        // Принимаем только операции этого аккаунта.
        require(op.sender == address(this), "Wrong sender");
        // При откате счётчик вернётся к прежнему значению.
        require(op.nonce == nonce++, "Wrong nonce");
        // Учитываем префикс EIP-191, который добавляет signMessage.
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(operationHash(op));
        // Проверяем подпись операции штатным методом SimpleAccount.
        require(_validateSignature(op, digest) == 0, "Wrong owner");
        // Записываем владельца и отправителя внешней транзакции.
        emit Authorized(owner, msg.sender);

        // Разрешаем только вызов execute(address,uint256,bytes).
        require(bytes4(op.callData[:4]) == this.execute.selector, "Expected execute");
        // Разбираем аргументы execute. Вложенные байты для ERC-20 оставляем без изменений.
        (address target, uint256 value, bytes memory payload) =
            abi.decode(op.callData[4:], (address, uint256, bytes));
        // Как в BaseAccount.execute, вызываем цель от адреса смарт-аккаунта.
        bool ok = Exec.call(target, value, payload, gasleft());
        // При ошибке передаём исходные данные отката.
        if (!ok) {
            Exec.revertWithReturnData();
        }
    }
}
