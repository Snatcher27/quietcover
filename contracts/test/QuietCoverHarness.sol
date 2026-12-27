// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {QuietCover} from "../QuietCover.sol";

/// @notice Tests only: lets the deployer read the encrypted totals and fill, which QuietCover
/// never does, and set the phase.
contract QuietCoverHarness is QuietCover {
    constructor(IERC7984 token_) QuietCover(token_) {}

    /// @dev Capital, cover asked, premiums, buyers, investors.
    function getTotals(uint256 id) public view returns (euint64[5] memory) {
        Round storage round = _rounds[id];
        return [round.capital, round.coverAsked, round.premiums, round.buyers, round.investors];
    }

    /// @dev Fill, cover filled, premiums kept. Zero until QuietCover computes them.
    function getClosing(uint256 id) public view returns (euint64[3] memory) {
        Round storage round = _rounds[id];
        return [round.fill, round.coverFilled, round.premiumsKept];
    }

    /// @dev Zero until the round is settled.
    function getPayRate(uint256 id) external view returns (euint64) {
        return _rounds[id].payRate;
    }

    /// @dev Reaches any phase directly, without the steps that lead to it.
    function setPhase(uint256 id, Phase phase) external onlyOwner {
        _rounds[id].phase = phase;
    }

    /// @dev Lets the owner read how many tokens the contract really holds.
    function revealBalance() external onlyOwner {
        FHE.allow(token.confidentialBalanceOf(address(this)), msg.sender);
    }

    /// @dev Lets the owner check what settle worked out.
    function revealPayRate(uint256 id) external onlyOwner {
        FHE.allow(_rounds[id].payRate, msg.sender);
    }

    function revealTotals(uint256 id) external onlyOwner {
        euint64[5] memory totals = getTotals(id);
        for (uint256 i = 0; i < totals.length; i++) FHE.allow(totals[i], msg.sender);
        euint64[3] memory closing = getClosing(id);
        for (uint256 i = 0; i < closing.length; i++) {
            if (FHE.isInitialized(closing[i])) FHE.allow(closing[i], msg.sender);
        }
    }
}
