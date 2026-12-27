// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEbool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EncryptedRatio} from "./EncryptedRatio.sol";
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
    /// @dev `maxAges[i]` is how old, in seconds, the price of `sources[i]` may be. A round triggers
    /// when readings stay at or below `triggerPrice8` for `lowFor` seconds, with no more than
    /// `maxGap` seconds between one reading and the next. Nobody can join while any source is at or
    /// below `joinPrice8`. With `closeWhenFull`, joining may be closed before the cutoff once every
    /// place is taken, and cover then starts earlier and lasts longer for the same premium.
    struct Terms {
        string coin;
        uint64 triggerPrice8;
        uint64 joinPrice8;
        uint16 rateBps;
        uint64 minAmount;
        uint64 maxAmount;
        uint16 maxParticipants;
        uint40 cutoff;
        uint40 expiry;
        uint32 lowFor;
        uint32 maxGap;
        bool closeWhenFull;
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
        // Set by closeJoining: whether there are enough of both sides, and the share of the cover
        // asked that each buyer gets, scaled by 2^14.
        ebool enough;
        euint64 fill;
        // Set by finishClosing for a round that goes ahead. Settling needs both.
        euint64 coverFilled;
        euint64 premiumsKept;
        // Set by settle. Triggered: what each unit of capital becomes, scaled by 2^14. Otherwise what
        // each unit gains, scaled by 2^(14 + _gainShift).
        euint64 payRate;
    }

    /// @dev `paid` is what the token moved. A buyer has `cover`, an investor has `deposit`.
    /// `filledCover` is set only when its owner calls `revealMyCover`, and `payout` when they collect.
    struct Position {
        euint64 paid;
        euint64 cover;
        euint64 deposit;
        euint64 filledCover;
        euint64 payout;
        bool joined;
        bool collected;
    }

    uint256 private constant BPS = 10_000;
    uint16 private constant MAX_RATE_BPS = 1_000;
    /// @notice The time a new round must leave, on top of `lowFor`, between cutoff and expiry, to
    /// close joining and finish closing.
    uint256 public constant CLOSING_TIME = 5 minutes;
    /// @dev This many paid investors, and as many paid buyers, are needed for a round to go ahead.
    uint16 private constant MIN_PER_SIDE = 3;
    /// @dev The largest total that EncryptedRatio can divide by.
    uint256 private constant MAX_POOL = 1 << 49;
    /// @dev The fill of a round whose capital covers everything asked.
    uint64 private constant FULL_FILL = uint64(1) << EncryptedRatio.BITS;
    /// @dev How long after expiry a round that has not finished closing can be cancelled.
    uint256 private constant STUCK_AFTER = 7 days;
    uint256 private constant MAX_SOURCES = 3;
    /// @dev How far ahead of the block a price's time may be, as publishers' clocks differ.
    uint256 private constant MAX_AHEAD = 60;

    /// @notice The confidential token that rounds are paid in.
    IERC7984 public immutable token;

    uint256 public roundCount;
    mapping(uint256 id => Round) internal _rounds;
    mapping(uint256 id => mapping(address who => Position)) private _positions;

    event RoundCreated(uint256 indexed id);
    event Joined(uint256 indexed id, address indexed who);
    event PhaseChanged(uint256 indexed id, Phase phase);
    event Reading(uint256 indexed id, bool low, uint40 lowSince);
    event Collected(uint256 indexed id, address indexed who);

    error UnknownRound(uint256 id);
    error InvalidRate();
    error InvalidAmounts();
    error TooFewParticipants();
    error PoolTooLarge();
    error InvalidSchedule();
    error TimerTooLong();
    error GapTooLong();
    error InvalidSources();
    error SourceHasNoCode(IPriceSource source);
    error InvalidTrigger();
    error InvalidJoinPrice();
    error InvalidPrice(IPriceSource source);
    error StalePrice(IPriceSource source);
    error RoundExpired();
    error JoiningClosed();
    error PriceTooLow();
    error AlreadyJoined();
    error RoundFull();
    error WrongPhase();
    error TooEarly();
    error NotJoined();
    error AlreadyCollected();

    constructor(IERC7984 token_) Ownable(msg.sender) {
        token = token_;
    }

    modifier exists(uint256 id) {
        if (id >= roundCount) revert UnknownRound(id);
        _;
    }

    /// @notice Opens a new round for joining. Round ids start at 0.
    /// @dev The smallest cover must have a premium of at least one unit before rounding up, so that
    /// rounding cannot make a premium a large part of its cover.
    function createRound(Terms calldata t) external onlyOwner returns (uint256 id) {
        if (t.rateBps == 0 || t.rateBps > MAX_RATE_BPS) revert InvalidRate();
        if (t.minAmount == 0 || t.minAmount > t.maxAmount) revert InvalidAmounts();
        if (uint256(t.minAmount) * t.rateBps < BPS) revert InvalidAmounts();
        if (t.maxParticipants < 2 * MIN_PER_SIDE) revert TooFewParticipants();
        if (uint256(t.maxAmount) * t.maxParticipants > MAX_POOL) revert PoolTooLarge();
        if (t.cutoff <= block.timestamp || t.expiry <= t.cutoff) revert InvalidSchedule();
        if (t.lowFor == 0 || t.maxGap == 0) revert InvalidSchedule();
        // Readings are taken before expiry, and only once closing has finished.
        if (t.lowFor + CLOSING_TIME > t.expiry - t.cutoff) revert TimerTooLong();
        if (t.triggerPrice8 == 0) revert InvalidTrigger();
        if (t.joinPrice8 < t.triggerPrice8) revert InvalidJoinPrice();
        // A longer gap would let a recovery pass unseen between the two readings that trigger.
        if (t.maxGap >= t.lowFor) revert GapTooLong();
        _checkSources(t.sources, t.maxAges);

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
    /// Reverts for everyone if any source is at or below `joinPrice8`, or has no valid and fresh
    /// price. Otherwise a buyer could wait for a depeg to begin and then buy at the fixed rate, at
    /// the cost of investors who cannot leave. One low source is enough, although a trigger needs
    /// all of them: refusing a join costs nobody money, and a late buyer would.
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
        (uint256 lowest, ) = _readPrices(round.terms);
        if (lowest <= round.terms.joinPrice8) revert PriceTooLow();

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

    /// @notice Ends joining, from the cutoff onward, or as soon as a round with `closeWhenFull` is
    /// full. Anyone may call it. It asks for the yes/no "are there enough of both sides" to be made
    /// public, and works out how much of the cover asked can be filled. The expiry does not move.
    /// @dev Not during a join: that has taken its place but is not in the totals until the token has
    /// been paid.
    function closeJoining(uint256 id) external nonReentrant exists(id) {
        Round storage round = _rounds[id];
        if (round.phase != Phase.Joining) revert WrongPhase();
        bool early = round.terms.closeWhenFull && round.participants == round.terms.maxParticipants;
        if (block.timestamp < round.terms.cutoff && !early) revert TooEarly();

        ebool enough = FHE.and(FHE.ge(round.buyers, MIN_PER_SIDE), FHE.ge(round.investors, MIN_PER_SIDE));
        round.enough = FHE.makePubliclyDecryptable(FHE.allowThis(enough));

        // ratio() is only valid for capital < 2 * coverAsked. With more capital than that, or with
        // no cover asked, its result is meaningless, and the select discards it.
        euint64 share = EncryptedRatio.ratio(round.capital, round.coverAsked);
        ebool short = FHE.gt(round.coverAsked, round.capital);
        round.fill = FHE.allowThis(FHE.select(short, share, FHE.asEuint64(FULL_FILL)));

        _setPhase(id, round, Phase.Closing);
    }

    /// @notice Makes a closing round active, or cancels it, from the public decryption of
    /// `enoughHandle`. Anyone holding that decryption and its proof may call it. With `lowFor` or
    /// less left before expiry the round is cancelled whatever the answer: it could no longer
    /// trigger.
    function finishClosing(uint256 id, bytes calldata cleartexts, bytes calldata proof) external exists(id) {
        Round storage round = _rounds[id];
        if (round.phase != Phase.Closing) revert WrongPhase();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(round.enough);
        FHE.checkSignatures(handles, cleartexts, proof);

        // The timer must still fit before expiry.
        bool inTime = block.timestamp + round.terms.lowFor < round.terms.expiry;
        if (abi.decode(cleartexts, (bool)) && inTime) {
            round.coverFilled = FHE.allowThis(_scale(round.coverAsked, round.fill));
            round.premiumsKept = FHE.allowThis(_scale(round.premiums, round.fill));
            _setPhase(id, round, Phase.Active);
        } else {
            _setPhase(id, round, Phase.Cancelled);
        }
    }

    /// @notice Cancels a round that is still joining or closing 7 days after expiry, for example
    /// because the decryption never arrived. Anyone may call it.
    function cancelStuck(uint256 id) external exists(id) {
        Round storage round = _rounds[id];
        if (round.phase != Phase.Joining && round.phase != Phase.Closing) revert WrongPhase();
        if (block.timestamp < round.terms.expiry + STUCK_AFTER) revert TooEarly();

        _setPhase(id, round, Phase.Cancelled);
    }

    /// @notice Reads the price of an active round before expiry. Anyone may call it. The reading is
    /// low only if every source is at or below the trigger. Low readings start a timer, and the
    /// round triggers once it has run for `lowFor`. A reading above the trigger clears the timer,
    /// and a gap longer than `maxGap` since the last reading restarts it.
    /// @dev Reverts, changing nothing, if any source has no valid and fresh price.
    function observe(uint256 id) external exists(id) {
        Round storage round = _rounds[id];
        if (round.phase != Phase.Active) revert WrongPhase();
        if (block.timestamp >= round.terms.expiry) revert RoundExpired();

        (, uint256 highest) = _readPrices(round.terms);
        bool low = highest <= round.terms.triggerPrice8;
        uint40 time = uint40(block.timestamp);
        bool trigger;
        if (!low) {
            round.lowSince = 0;
        } else if (round.lowSince == 0 || time - round.lastReading > round.terms.maxGap) {
            round.lowSince = time;
        } else {
            trigger = time - round.lowSince >= round.terms.lowFor;
        }
        round.lastReading = time;
        emit Reading(id, low, round.lowSince);

        if (trigger) {
            round.triggered = true;
            _setPhase(id, round, Phase.Triggered);
        }
    }

    /// @notice Works out how much cover the caller got, and lets only the caller decrypt it. An
    /// investor gets zero. Read the result with `filledCover`.
    function revealMyCover(uint256 id) external exists(id) {
        Round storage round = _rounds[id];
        Position storage position = _positions[id][msg.sender];
        Phase phase = round.phase;
        if (phase != Phase.Active && phase != Phase.Triggered && phase != Phase.Settled) revert WrongPhase();
        if (!position.joined) revert NotJoined();

        position.filledCover = _share(_scale(position.cover, round.fill));
    }

    /// @notice Works out what the capital of a round becomes, from the trigger onward or else from
    /// expiry. Anyone may call it. Nothing is made readable.
    function settle(uint256 id) external exists(id) {
        Round storage round = _rounds[id];
        if (round.phase == Phase.Active) {
            if (block.timestamp < round.terms.expiry) revert TooEarly();
        } else if (round.phase != Phase.Triggered) {
            revert WrongPhase();
        }

        // ratio(n, capital) needs n < 2 * capital, and the capital of a round that went ahead is not
        // zero. A premium is its cover x rateBps / 10,000, at least 1 before rounding up, so rounding
        // at most doubles it, never quite. The cover filled is at most the capital. So premiumsKept
        // is below capital x rateBps / 5,000, which is at most a fifth of the capital.
        euint64 n;
        if (round.triggered) {
            // Investors share the capital and the premiums kept, less the cover filled. This never
            // goes below zero, and is below 2 * capital as premiumsKept is below the capital.
            n = FHE.sub(FHE.add(round.capital, round.premiumsKept), round.coverFilled);
        } else {
            // Investors keep their capital, so only the gain is divided, shifted up to keep more of
            // it. n < 2 * capital, at most 2^50, because rateBps x 2^shift <= 10,000.
            n = FHE.shl(round.premiumsKept, _gainShift(round.terms.rateBps));
        }
        round.payRate = FHE.allowThis(EncryptedRatio.ratio(n, round.capital));

        _setPhase(id, round, Phase.Settled);
    }

    /// @notice Pays the caller what a settled or cancelled round owes them, once. Everyone with a
    /// position gets exactly one token transfer, which may be of zero. Only the caller can decrypt
    /// the amount, read with `lastPayout`.
    /// @dev The branches are on the phase and the trigger, which are public, never on the side or
    /// on whether the payment succeeded.
    function collect(uint256 id) external nonReentrant exists(id) {
        Round storage round = _rounds[id];
        Position storage position = _positions[id][msg.sender];
        Phase phase = round.phase;
        if (phase != Phase.Settled && phase != Phase.Cancelled) revert WrongPhase();
        if (!position.joined) revert NotJoined();
        if (position.collected) revert AlreadyCollected();

        position.collected = true;
        emit Collected(id, msg.sender);

        euint64 owed = phase == Phase.Cancelled ? position.paid : _settledPayout(round, position);
        FHE.allowTransient(owed, address(token));
        // The token moves zero instead of reverting if it cannot pay, so record what it moved.
        position.payout = _share(token.confidentialTransfer(msg.sender, owed));
    }

    /// @notice What the token moved to `who` when they collected. Zero until then, and only they
    /// can decrypt it.
    function lastPayout(uint256 id, address who) external view exists(id) returns (euint64) {
        return _positions[id][who].payout;
    }

    /// @notice The handle to decrypt publicly for `finishClosing`. Zero until joining is closed.
    function enoughHandle(uint256 id) external view exists(id) returns (bytes32) {
        return FHE.toBytes32(_rounds[id].enough);
    }

    /// @notice The cover `who` got. Zero until they call `revealMyCover`, and only they can decrypt it.
    function filledCover(uint256 id, address who) external view exists(id) returns (euint64) {
        return _positions[id][who].filledCover;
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

    /// @dev One to MAX_SOURCES different contracts, each with an age limit.
    function _checkSources(IPriceSource[] calldata sources, uint32[] calldata maxAges) private view {
        uint256 count = sources.length;
        if (count == 0 || count > MAX_SOURCES || count != maxAges.length) revert InvalidSources();
        for (uint256 i = 0; i < count; i++) {
            if (address(sources[i]) == address(0) || maxAges[i] == 0) revert InvalidSources();
            if (address(sources[i]).code.length == 0) revert SourceHasNoCode(sources[i]);
            for (uint256 j = 0; j < i; j++) {
                if (sources[j] == sources[i]) revert InvalidSources();
            }
        }
    }

    /// @dev The lowest and the highest price of the sources. Reverts if any of them has no valid and
    /// fresh price, so that one source never hides another that is broken.
    function _readPrices(Terms storage terms) private view returns (uint256 lowest, uint256 highest) {
        lowest = type(uint256).max;
        for (uint256 i = 0; i < terms.sources.length; i++) {
            IPriceSource source = terms.sources[i];
            (uint256 price8, uint256 updatedAt) = source.read();
            if (price8 == 0 || updatedAt == 0 || updatedAt > block.timestamp + MAX_AHEAD) revert InvalidPrice(source);
            if (block.timestamp > updatedAt && block.timestamp - updatedAt > terms.maxAges[i]) revert StalePrice(source);
            if (price8 < lowest) lowest = price8;
            if (price8 > highest) highest = price8;
        }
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

    function _setPhase(uint256 id, Round storage round, Phase phase) private {
        round.phase = phase;
        emit PhaseChanged(id, phase);
    }

    /// @dev The largest shift with rateBps x 2^shift <= 10,000: how far settle shifts the premiums
    /// of an untriggered round up before dividing. From 3 to 13.
    function _gainShift(uint16 rateBps) private pure returns (uint8 shift) {
        while (uint256(rateBps) << (shift + 1) <= BPS) ++shift;
    }

    /// @dev What a settled round owes a position: for a deposit, its part at the pay rate if
    /// triggered, else the deposit and its part of the gain; the premium on the part of the cover
    /// not filled; and if triggered the part that was. Every part is computed for every position,
    /// and each is rounded down, so that all payouts together never exceed what was paid in.
    function _settledPayout(Round storage round, Position storage position) private returns (euint64 owed) {
        // An investor's deposit is all they paid and a buyer has none, so the rest is the premium.
        euint64 premium = FHE.sub(position.paid, position.deposit);
        euint64 unfilled = _scale(premium, FHE.sub(FULL_FILL, round.fill));
        if (round.triggered) {
            owed = FHE.add(_scale(position.deposit, round.payRate), unfilled);
            owed = FHE.add(owed, _scale(position.cover, round.fill));
        } else {
            // Cannot overflow: a deposit is below 2^47 and the gain below 2^15.
            uint8 bits = EncryptedRatio.BITS + _gainShift(round.terms.rateBps);
            euint64 earned = FHE.shr(FHE.mul(position.deposit, round.payRate), bits);
            owed = FHE.add(FHE.add(position.deposit, earned), unfilled);
        }
    }

    /// @dev `value * factor / 2^14`, rounded down, so that the round never owes more than it holds.
    /// Cannot overflow: a fill is at most 2^14 with `value` at most 2^49, and a pay rate is below
    /// 2^15 with `value` a single amount, below 2^47.
    function _scale(euint64 value, euint64 factor) private returns (euint64) {
        return FHE.shr(FHE.mul(value, factor), EncryptedRatio.BITS);
    }

    /// @dev Keeps `value` for later transactions and lets the caller decrypt it.
    function _share(euint64 value) private returns (euint64) {
        return FHE.allow(FHE.allowThis(value), msg.sender);
    }
}
