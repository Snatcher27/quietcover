// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {IPriceSource} from "../prices/IPriceSource.sol";

/// @notice Tests only: a source that reports any price and time it is given.
contract TestPriceSource is IPriceSource {
    uint256 private _price8;
    uint256 private _updatedAt;

    function set(uint256 price8, uint256 updatedAt) external {
        _price8 = price8;
        _updatedAt = updatedAt;
    }

    function read() external view returns (uint256 price8, uint256 updatedAt) {
        return (_price8, _updatedAt);
    }

    function isDemo() external pure returns (bool) {
        return true;
    }
}
