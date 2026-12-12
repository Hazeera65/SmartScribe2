// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Clock {
    uint256 public deadline;
    function open() external view returns (bool) {
        return block.timestamp >= deadline;
    }
}
