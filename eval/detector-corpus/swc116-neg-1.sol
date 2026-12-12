// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Window {
    uint256 public end;
    function open() external view returns (bool) {
        return block.timestamp < end;
    }
}
