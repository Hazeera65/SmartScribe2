// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Treasury {
    function withdrawAll() external {
        payable(msg.sender).transfer(address(this).balance);
    }
    receive() external payable {}
}
