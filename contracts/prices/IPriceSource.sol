// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// @title One price of the insured coin, whatever it comes from
interface IPriceSource {
    /// @notice The latest price with 8 decimals, and the time it was published.
    function read() external view returns (uint256 price8, uint256 updatedAt);

    /// @notice True if the price is set by hand for demonstrations.
    function isDemo() external view returns (bool);
}
