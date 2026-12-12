// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Deliberately vulnerable: unchecked low-level call return value
/// (SWC-104). A failed payout silently succeeds from the caller's
/// perspective, corrupting the "paid" bookkeeping.
contract UncheckedPayout {
    mapping(address => bool) public paid;

    function payout(address payable to, uint256 amount) external {
        to.call{value: amount}("");
        paid[to] = true;
    }

    receive() external payable {}
}
