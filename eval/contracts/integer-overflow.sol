// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Deliberately vulnerable: integer underflow (SWC-101). Solidity
/// 0.8+ checks arithmetic by default, but this contract opts back out with
/// an `unchecked` block around the balance debit, reintroducing the classic
/// wrap-around bug when `amount > balances[msg.sender]`.
contract UncheckedMathToken {
    mapping(address => uint256) public balances;

    function mint(uint256 amount) external {
        balances[msg.sender] += amount;
    }

    function transfer(address to, uint256 amount) external {
        unchecked {
            balances[msg.sender] -= amount;
            balances[to] += amount;
        }
    }
}
