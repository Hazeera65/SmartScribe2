// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Batch {
    uint256 public total;
    function add(uint256[] calldata xs) external {
        for (uint256 i = 0; i < xs.length; i++) {
            total += xs[i];
        }
    }
}
