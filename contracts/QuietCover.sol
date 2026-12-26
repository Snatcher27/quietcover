// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEbool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IPriceSource} from "./prices/IPriceSource.sol";

/// @title Fixed-term cover against a stablecoin depeg, with sides and amounts encrypted
contract QuietCover is ZamaMultiChainConfig, Ownable, ReentrancyGuardTransient {
    enum Phase {
        Joining,
        Closing,
        Active,
        Triggered,
        Cancelled,
        Settled
    }

    /// @notice The public terms of a round. They never change once the round exists.
    /// @dev `maxAges[i]` is how old, in seconds, the price of `sources[i]` may be.
    struct Terms {
        string coin;
        uint64 triggerPrice8;
        uint16 rateBps;
        uint64 minAmount;
        uint64 maxAmount;
        uint16 maxParticipants;
        uint40 cutoff;
        uint40 expiry;
        uint32 lowFor;
        uint32 maxGap;
        IPriceSource[] sources;
        uint32[] maxAges;
    }

    struct Round {
        Terms terms;
        Phase phase;
        uint16 participants;
        uint40 lowSince;
        uint40 lastReading;
        bool triggered;
        // Totals over paid positions. Nobody is ever allowed to decrypt them.
        euint64 capital;
        euint64 coverAsked;
        euint64 premiums;
        euint64 buyers;
        euint64 investors;
    }

    /// @dev `paid` is what the token moved. A buyer has `cover`, an investor has `deposit`.
    struct Position {
        euint64 paid;
        euint64 cover;
        euint64 deposit;
        bool joined;
        bool collected;
    }

    uint256 private constant BPS = 10_000;
    uint16 private constant MAX_RATE_BPS = 1_000;
    /// @dev Three investors and three buyers are needed for a round to go ahead.
    uint16 private constant MIN_PARTICIPANT_LIMIT = 6;
    /// @dev The largest total that EncryptedRatio can divide by.
    uint256 private constant MAX_POOL = 1 << 49;

    /// @notice The confidential token that rounds are paid in.
    IERC7984 public immutable token;

    uint256 public roundCount;
    mapping(uint256 id => Round) internal _rounds;
    mapping(uint256 id => mapping(address who => Position)) private _positions;

    event RoundCreated(uint256 indexed id);
    event Joined(uint256 indexed id, address indexed who);

    error UnknownRound(uint256 id);
    error InvalidRate();
    error InvalidAmounts();
    error TooFewParticipants();
    error PoolTooLarge();
    error InvalidSchedule();
    error InvalidSources();
    error JoiningClosed();
    error AlreadyJoined();
    error RoundFull();

    constructor(IERC7984 token_) Ownable(msg.sender) {
        token = token_;
    }

    modifier exists(uint256 id) {
        if (id >= roundCount) revert UnknownRound(id);
        _;
    }

    /// @notice Opens a new round for joining. Round ids start at 0.
    function createRound(Terms calldata t) external onlyOwner returns (uint256 id) {
        if (t.rateBps == 0 || t.rateBps > MAX_RATE_BPS) revert InvalidRate();
        if (t.minAmount == 0 || t.minAmount > t.maxAmount) revert InvalidAmounts();
        if (t.maxParticipants < MIN_PARTICIPANT_LIMIT) revert TooFewParticipants();
        if (uint256(t.maxAmount) * t.maxParticipants > MAX_POOL) revert PoolTooLarge();
        if (t.cutoff <= block.timestamp || t.expiry <= t.cutoff) revert InvalidSchedule();
        if (t.sources.length == 0 || t.sources.length != t.maxAges.length) revert InvalidSources();

        id = roundCount++;
        Round storage round = _rounds[id];
        round.terms = t;

        // Set the totals now, so that the first join does the same work as every later one.
        euint64 zero = FHE.asEuint64(0);
        FHE.allowThis(zero);
        round.capital = zero;
        round.coverAsked = zero;
        round.premiums = zero;
        round.buyers = zero;
        round.investors = zero;

        emit RoundCreated(id);
    }

    /// @notice Joins a round once, as a buyer of cover or as an investor. The caller must first
    /// have made this contract an operator of the token.
    /// @dev For a buyer `amount` is the cover wanted and the premium is charged. For an investor it
    /// is the capital to deposit. An amount out of range, or a payment the token cannot make,
    /// does not revert: the caller is counted as a participant with all values zero.
    ///
    /// Nothing observable may depend on the side or on the payment, so there is no branch on
    /// either: every value is chosen with `FHE.select`.
    function join(
        uint256 id,
        externalEbool isBuyer,
        externalEuint64 amount,
        bytes calldata proof
    ) external nonReentrant exists(id) {
        Round storage round = _rounds[id];
        Position storage position = _positions[id][msg.sender];
        if (round.phase != Phase.Joining || block.timestamp >= round.terms.cutoff) revert JoiningClosed();
        if (position.joined) revert AlreadyJoined();
        if (round.participants >= round.terms.maxParticipants) revert RoundFull();

        position.joined = true;
        ++round.participants;
        emit Joined(id, msg.sender);

        ebool buyer = FHE.fromExternal(isBuyer, proof);
        (euint64 value, ebool inRange) = _inRange(round.terms, FHE.fromExternal(amount, proof));
        // The range check comes first: an unchecked amount could wrap around in this product.
        euint64 premium = FHE.div(FHE.add(FHE.mul(value, uint64(round.terms.rateBps)), uint64(BPS - 1)), uint64(BPS));
        euint64 request = FHE.select(buyer, premium, value);

        // The token moves all of `request` or nothing, and says which.
        FHE.allowTransient(request, address(token));
        euint64 moved = token.confidentialTransferFrom(msg.sender, address(this), request);
        ebool ok = FHE.and(inRange, FHE.eq(moved, request));

        _record(round, position, buyer, ok, value, moved);
    }

    function getRound(
        uint256 id
    )
        external
        view
        exists(id)
        returns (
            Terms memory,
            Phase,
            uint16 participants,
            uint40 lowSince,
            uint40 lastReading,
            bool triggered
        )
    {
        Round storage round = _rounds[id];
        return (round.terms, round.phase, round.participants, round.lowSince, round.lastReading, round.triggered);
    }

    /// @notice The encrypted position of `who`. Only `who` can decrypt it.
    function getPosition(
        uint256 id,
        address who
    ) external view exists(id) returns (euint64 paid, euint64 cover, euint64 deposit, bool joined, bool collected) {
        Position storage position = _positions[id][who];
        return (position.paid, position.cover, position.deposit, position.joined, position.collected);
    }

    /// @dev Returns `amount` and true if it is within the round's limits, else zero and false.
    function _inRange(Terms storage terms, euint64 amount) private returns (euint64 value, ebool inRange) {
        inRange = FHE.and(FHE.ge(amount, terms.minAmount), FHE.le(amount, terms.maxAmount));
        value = FHE.select(inRange, amount, FHE.asEuint64(0));
    }

    /// @dev Stores the caller's position, lets the caller read it, and adds it to the totals.
    function _record(
        Round storage round,
        Position storage position,
        ebool buyer,
        ebool ok,
        euint64 value,
        euint64 moved
    ) private {
        ebool paidBuyer = FHE.and(ok, buyer);
        ebool paidInvestor = FHE.and(ok, FHE.not(buyer));
        euint64 zero = FHE.asEuint64(0);
        euint64 cover = FHE.select(paidBuyer, value, zero);
        euint64 deposit = FHE.select(paidInvestor, value, zero);

        position.paid = _share(moved);
        position.cover = _share(cover);
        position.deposit = _share(deposit);

        round.capital = FHE.allowThis(FHE.add(round.capital, deposit));
        round.coverAsked = FHE.allowThis(FHE.add(round.coverAsked, cover));
        round.premiums = FHE.allowThis(FHE.add(round.premiums, FHE.select(paidBuyer, moved, zero)));
        round.buyers = FHE.allowThis(FHE.add(round.buyers, FHE.asEuint64(paidBuyer)));
        round.investors = FHE.allowThis(FHE.add(round.investors, FHE.asEuint64(paidInvestor)));
    }

    /// @dev Keeps `value` for later transactions and lets the caller decrypt it.
    function _share(euint64 value) private returns (euint64) {
        return FHE.allow(FHE.allowThis(value), msg.sender);
    }
}
