// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// @notice Tests only: the two functions of a Chainlink feed that ChainlinkSource calls.
contract TestChainlinkFeed {
    uint8 public decimals;
    int256 private _answer;
    uint256 private _updatedAt;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function set(int256 answer, uint256 updatedAt) external {
        _answer = answer;
        _updatedAt = updatedAt;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        // startedAt differs from updatedAt, so that reading the wrong one is noticed.
        return (1, _answer, 1, _updatedAt, 1);
    }
}
