// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Sum {
    uint256[] public values;
    function total() external view returns (uint256 t) {
        for (uint256 i = 0; i < values.length; i++) {
            t += values[i];
        }
    }
}
