// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Kill {
    address public owner;
    constructor() { owner = msg.sender; }
    function destroy() external {
        require(msg.sender == owner, "not owner");
        selfdestruct(payable(owner));
    }
}
