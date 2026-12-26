// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {QuietCover} from "../QuietCover.sol";

/// @notice Tests only: lets the deployer read the encrypted totals, which QuietCover never does.
contract QuietCoverHarness is QuietCover {
    constructor(IERC7984 token_) QuietCover(token_) {}

    /// @dev Capital, cover asked, premiums, buyers, investors.
    function getTotals(uint256 id) public view returns (euint64[5] memory) {
        Round storage round = _rounds[id];
        return [round.capital, round.coverAsked, round.premiums, round.buyers, round.investors];
    }

    function revealTotals(uint256 id) external onlyOwner {
        euint64[5] memory totals = getTotals(id);
        for (uint256 i = 0; i < totals.length; i++) FHE.allow(totals[i], msg.sender);
    }
}
