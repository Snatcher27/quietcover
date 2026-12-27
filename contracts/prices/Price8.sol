// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// @title Turns a feed's price into the 8 decimals of IPriceSource
library Price8 {
    /// @dev The most decimals a feed's price may have.
    uint256 internal constant MAX_DECIMALS = 18;

    error UnsupportedDecimals();

    /// @notice `raw`, which has `decimals` decimals, with 8 decimals. Zero if `raw` is not positive.
    /// @dev Rounds up when digits are dropped, so the result is at or below a trigger with
    /// 8 decimals only if the exact price is too.
    function from(int256 raw, uint256 decimals) internal pure returns (uint256) {
        if (decimals > MAX_DECIMALS) revert UnsupportedDecimals();
        if (raw <= 0) return 0;
        if (decimals <= 8) return uint256(raw) * 10 ** (8 - decimals);
        // Ceiling division, written so that it cannot overflow.
        return (uint256(raw) - 1) / 10 ** (decimals - 8) + 1;
    }
}
