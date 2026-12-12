// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Deliberately vulnerable: unprotected withdrawal (SWC-105). Any
/// caller — not just the owner — can drain the contract's full balance.
contract UnprotectedTreasury {
    address public owner;

    constructor() {
        owner = msg.sender;
    }

    function deposit() external payable {}

    function withdrawAll() external {
        payable(msg.sender).transfer(address(this).balance);
    }
}
