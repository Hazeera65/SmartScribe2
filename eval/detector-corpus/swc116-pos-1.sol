// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Game {
    function playable() external view returns (bool) {
        return block.timestamp % 15 == 0;
    }
}
