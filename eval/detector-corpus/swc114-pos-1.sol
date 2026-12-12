// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Puzzle {
    bytes32 public answer;
    uint256 public reward;
    function claim(string calldata guess) external {
        require(keccak256(abi.encodePacked(guess)) == answer, "wrong");
        payable(msg.sender).transfer(reward);
    }
    receive() external payable {}
}
