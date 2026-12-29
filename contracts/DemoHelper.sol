// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {QuietCover} from "./QuietCover.sol";
import {PublicDemoFeed} from "./prices/PublicDemoFeed.sol";

/// @notice Test money that anyone can mint, as the token under cUSDCMock is.
interface IFreeToken is IERC20 {
    function mint(address to, uint256 amount) external;
}

/// @title Joins several steps of a demo round in one transaction
/// @notice For demonstrations only. Anyone can take each step without it. It has no owner, keeps no
/// money, and never needs an allowance or operator right from anyone.
/// @dev No guard against reentrancy: it calls only the contracts fixed below, none of which calls
/// the caller back, and it has no state that a call in between could find half changed.
contract DemoHelper {
    QuietCover public immutable quietCover;
    PublicDemoFeed public immutable feed;
    IERC7984ERC20Wrapper public immutable token;
    IFreeToken public immutable underlying;

    error NoCode(address where);
    error NotADemoRound(uint256 id);
    error NothingToDo(QuietCover.Phase phase);

    constructor(QuietCover quietCover_, PublicDemoFeed feed_, IERC7984ERC20Wrapper token_) {
        _checkCode(address(quietCover_));
        _checkCode(address(feed_));
        _checkCode(address(token_));
        address underlying_ = token_.underlying();
        _checkCode(underlying_);
        quietCover = quietCover_;
        feed = feed_;
        token = token_;
        underlying = IFreeToken(underlying_);
    }

    /// @notice Gives the caller `amount` of private test money, in its smallest units. The money
    /// under cUSDCMock refuses to mint more than 1,000,000 tokens at a time.
    /// @dev Both tokens have 6 decimals, so wrapping takes exactly what was minted and approved.
    /// Money that someone sent here is not counted, and stays here for good.
    function testMoney(uint64 amount) external {
        underlying.mint(address(this), amount);
        underlying.approve(address(token), amount);
        token.wrap(msg.sender, amount);
    }

    /// @notice Takes every step from finishing closing to settling that a round can take now. `cleartexts` and
    /// `proof` are those of `QuietCover.finishClosing`, and are ignored once closing has finished, as
    /// someone else may have been faster. With `dropPrice` the demo price is lowered if it is up.
    /// @dev Only for rounds whose one source is the public demo feed. If the feed refuses the drop,
    /// all is undone, so that nobody pays for a reading that starts no timer.
    function advance(uint256 id, bool dropPrice, bytes calldata cleartexts, bytes calldata proof) external {
        (QuietCover.Terms memory terms, QuietCover.Phase phase, , , , ) = quietCover.getRound(id);
        if (terms.sources.length != 1 || address(terms.sources[0]) != address(feed)) revert NotADemoRound(id);

        if (phase == QuietCover.Phase.Closing) {
            quietCover.finishClosing(id, cleartexts, proof);
            phase = _phase(id);
            if (phase == QuietCover.Phase.Cancelled) return;
        }
        if (phase == QuietCover.Phase.Active && block.timestamp < terms.expiry) {
            if (dropPrice) _drop(terms.triggerPrice8);
            quietCover.observe(id);
            if (_phase(id) == QuietCover.Phase.Triggered) quietCover.settle(id);
        } else if (phase == QuietCover.Phase.Active || phase == QuietCover.Phase.Triggered) {
            quietCover.settle(id);
        } else {
            revert NothingToDo(phase);
        }
    }

    /// @dev Someone else's drop serves as well, and the feed refuses a second one.
    function _drop(uint256 triggerPrice8) private {
        (uint256 price8, ) = feed.read();
        if (price8 > triggerPrice8) feed.drop();
    }

    function _phase(uint256 id) private view returns (QuietCover.Phase phase) {
        (, phase, , , , ) = quietCover.getRound(id);
    }

    function _checkCode(address where) private view {
        if (where.code.length == 0) revert NoCode(where);
    }
}
