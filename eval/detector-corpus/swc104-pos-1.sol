// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Payout {
    mapping(address => bool) public paid;
    function pay(address payable to, uint256 amount) external {
        to.send(amount);
        paid[to] = true;
    }
}
