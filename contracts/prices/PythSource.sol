// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {IPriceSource} from "./IPriceSource.sol";
import {Price8} from "./Price8.sol";

/// @dev The part of Pyth's IPyth used here.
interface IPythPrices {
    struct Price {
        int64 price;
        uint64 conf;
        int32 expo;
        uint256 publishTime;
    }

    function getPriceUnsafe(bytes32 id) external view returns (Price memory price);
}

/// @title One Pyth price as a price source
/// @dev Pyth stores only prices that someone has sent to it, so a fresh one must be delivered with
/// `updatePriceFeeds` before reading. Does not check how old the price is: QuietCover does.
/// The confidence interval is not used.
contract PythSource is IPriceSource {
    IPythPrices public immutable pyth;
    bytes32 public immutable priceId;

    constructor(IPythPrices pyth_, bytes32 priceId_) {
        pyth = pyth_;
        priceId = priceId_;
    }

    /// @inheritdoc IPriceSource
    function read() external view returns (uint256 price8, uint256 updatedAt) {
        IPythPrices.Price memory latest = pyth.getPriceUnsafe(priceId);
        // The price is `latest.price * 10^expo`.
        if (latest.expo > 0 || latest.expo < -int256(Price8.MAX_DECIMALS)) revert Price8.UnsupportedDecimals();
        price8 = Price8.from(latest.price, uint256(-int256(latest.expo)));
        updatedAt = latest.publishTime;
    }

    /// @inheritdoc IPriceSource
    function isDemo() external pure returns (bool) {
        return false;
    }
}
