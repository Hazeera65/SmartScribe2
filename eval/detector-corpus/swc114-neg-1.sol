// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Check {
    bytes32 public answer;
    function isRight(string calldata guess) external view returns (bool) {
        return keccak256(abi.encodePacked(guess)) == answer;
    }
}
