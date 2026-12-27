// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {IPriceSource} from "./IPriceSource.sol";
import {Price8} from "./Price8.sol";

/// @dev The part of Chainlink's AggregatorV3Interface used here.
interface IChainlinkFeed {
    function decimals() external view returns (uint8);

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title A Chainlink price feed as a price source
/// @dev Does not check how old the price is: QuietCover does.
contract ChainlinkSource is IPriceSource {
    IChainlinkFeed public immutable feed;

    constructor(IChainlinkFeed feed_) {
        feed = feed_;
    }

    /// @inheritdoc IPriceSource
    function read() external view returns (uint256 price8, uint256 updatedAt) {
        int256 answer;
        (, answer, , updatedAt, ) = feed.latestRoundData();
        price8 = Price8.from(answer, feed.decimals());
    }

    /// @inheritdoc IPriceSource
    function isDemo() external pure returns (bool) {
        return false;
    }
}
