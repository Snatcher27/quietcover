// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title Long division of two encrypted numbers, as a fixed-point ratio
library EncryptedRatio {
    /// @notice Number of fraction bits in the ratio: the scale is 2^14.
    uint8 internal constant BITS = 14;

    /// @notice Returns floor(n * 2^14 / d).
    /// @dev Valid only for n < 2d, so that the quotient fits in BITS + 1 bits. The shifts must not
    /// overflow 64 bits, which holds for d <= 2^49. Inputs outside this range give a wrong result
    /// without reverting. The caller must have ACL access to `n` and `d`.
    function ratio(euint64 n, euint64 d) internal returns (euint64 q) {
        euint64 rem = FHE.shl(n, BITS);
        q = FHE.asEuint64(0);
        for (uint8 i = BITS + 1; i > 0; i--) {
            uint8 k = i - 1;
            euint64 part = FHE.shl(d, k);
            ebool fits = FHE.ge(rem, part);
            rem = FHE.select(fits, FHE.sub(rem, part), rem);
            q = FHE.or(q, FHE.select(fits, FHE.asEuint64(uint64(1) << k), FHE.asEuint64(0)));
        }
    }
}
