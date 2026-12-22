// SPDX-License-Identifier: ISC
pragma solidity ^0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockERC20 is ERC20("Local Token", "LOC") {
    event ContextObserved(address sender, address origin);

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        emit ContextObserved(msg.sender, tx.origin);
        return super.transfer(to, amount);
    }
}
