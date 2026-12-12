// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Deliberately vulnerable: delegatecall to an untrusted,
/// caller-supplied address (SWC-112). The target's code runs in this
/// contract's storage context, so it can overwrite `owner` or any other slot.
contract UntrustedDelegatecall {
    address public owner;

    constructor() {
        owner = msg.sender;
    }

    function execute(address target, bytes calldata data) external returns (bool ok) {
        (ok, ) = target.delegatecall(data);
    }
}
