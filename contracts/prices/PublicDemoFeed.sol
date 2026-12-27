// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {IPriceSource} from "./IPriceSource.sol";

/// @title A simulated price that anyone can lower for a short time, for demonstrations only
/// @notice The price is $1.00, except for DROP_SECONDS after anyone calls `drop`, when it is $0.90.
/// It has no owner and no other price.
contract PublicDemoFeed is IPriceSource {
    string public constant label = "Demo USDT/USD, anyone can lower it";

    uint256 public constant PRICE = 100_000_000;
    uint256 public constant DROPPED_PRICE = 90_000_000;
    /// @notice How long a drop lasts: room for a demo round, which needs 120 seconds of low readings
    /// at most 100 seconds apart, to be read by hand, and to start again after a missed reading.
    uint256 public constant DROP_SECONDS = 10 minutes;
    /// @notice How long after a drop ends before the next one may start. It is longer than a demo
    /// round's largest gap between readings, so a timer cannot run on from one drop into the next.
    uint256 public constant REST_SECONDS = 2 minutes;

    /// @notice When the latest drop ends or ended. Zero before the first.
    uint256 public droppedUntil;

    event Dropped(address indexed by, uint256 until);

    error DropRefused(uint256 nextDropAt);

    /// @notice Lowers the price for DROP_SECONDS.
    /// @dev Refused during a drop and the rest after it, so that no caller can move the end of a
    /// drop or hold the price low for good.
    function drop() external {
        uint256 nextDropAt = droppedUntil + REST_SECONDS;
        if (block.timestamp < nextDropAt) revert DropRefused(nextDropAt);
        droppedUntil = block.timestamp + DROP_SECONDS;
        emit Dropped(msg.sender, droppedUntil);
    }

    /// @inheritdoc IPriceSource
    /// @dev The price is worked out at the moment of reading, so it was published now.
    function read() external view returns (uint256 price8, uint256 updatedAt) {
        price8 = block.timestamp < droppedUntil ? DROPPED_PRICE : PRICE;
        updatedAt = block.timestamp;
    }

    /// @inheritdoc IPriceSource
    function isDemo() external pure returns (bool) {
        return true;
    }
}
