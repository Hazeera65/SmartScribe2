// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Control contract: checks-effects-interactions, access control,
/// and checked external calls are all followed. No SWC issues are expected
/// here — used to measure each engine's false-positive rate.
contract SafeVault {
    address public immutable owner;
    mapping(address => uint256) public balances;

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient balance");
        balances[msg.sender] -= amount; // effects before interaction
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
    }

    function sweepDust() external onlyOwner {
        payable(owner).transfer(address(this).balance);
    }
}
