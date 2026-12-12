// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Proxy {
    address public immutable implementation;
    address public owner;
    constructor(address impl) { implementation = impl; owner = msg.sender; }
    function execute(bytes calldata data) external {
        require(msg.sender == owner, "not owner");
        (bool ok, ) = implementation.delegatecall(data);
        require(ok);
    }
}
