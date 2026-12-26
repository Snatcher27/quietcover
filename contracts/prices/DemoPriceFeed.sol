// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPriceSource} from "./IPriceSource.sol";

/// @title A simulated price, set by its owner, for demonstrations only
contract DemoPriceFeed is IPriceSource, Ownable {
    string public label;

    uint256 private _price8;
    uint256 private _updatedAt;

    constructor(string memory label_) Ownable(msg.sender) {
        label = label_;
    }

    function setPrice(uint256 price8) external onlyOwner {
        _price8 = price8;
        _updatedAt = block.timestamp;
    }

    /// @inheritdoc IPriceSource
    function read() external view returns (uint256 price8, uint256 updatedAt) {
        return (_price8, _updatedAt);
    }

    /// @inheritdoc IPriceSource
    function isDemo() external pure returns (bool) {
        return true;
    }
}
