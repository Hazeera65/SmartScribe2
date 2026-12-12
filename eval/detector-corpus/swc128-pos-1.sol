// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Members {
    address[] public members;
    mapping(address => uint256) public payouts;
    function distribute() external {
        for (uint256 i = 0; i < members.length; i++) {
            payouts[members[i]] += 1;
        }
    }
}
