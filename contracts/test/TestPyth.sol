// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// @notice Tests only: the one function of the Pyth contract that PythSource calls.
contract TestPyth {
    struct Price {
        int64 price;
        uint64 conf;
        int32 expo;
        uint256 publishTime;
    }

    mapping(bytes32 id => Price) private _prices;

    error PriceFeedNotFound();

    function set(bytes32 id, int64 price, int32 expo, uint256 publishTime) external {
        _prices[id] = Price(price, 1, expo, publishTime);
    }

    function getPriceUnsafe(bytes32 id) external view returns (Price memory price) {
        price = _prices[id];
        if (price.publishTime == 0 && price.price == 0) revert PriceFeedNotFound();
    }
}
