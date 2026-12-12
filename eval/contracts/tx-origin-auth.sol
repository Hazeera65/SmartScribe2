// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Deliberately vulnerable: tx.origin authorization (SWC-115). A
/// phishing contract can trick the owner into a transaction that passes
/// this check even though msg.sender is the malicious intermediate contract.
contract TxOriginWallet {
    address public owner;

    constructor() {
        owner = msg.sender;
    }

    function withdraw(uint256 amount) external {
        require(tx.origin == owner, "not owner");
        payable(msg.sender).transfer(amount);
    }

    receive() external payable {}
}
